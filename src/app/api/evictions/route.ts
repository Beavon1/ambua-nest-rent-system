import { NextRequest } from "next/server";
import { db } from "@/db";
import { evictionNotices, plots, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, desc, eq, inArray } from "drizzle-orm";
import crypto from "crypto";
import { z } from "zod";
import {
  assertPlotScope,
  isPlotAccessibleByActor,
  requireRoles,
  requireActorScope,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { writeAuditLog } from "@/lib/audit";
import { withNetWater } from "@/lib/water-balance";
import { getTodayISO } from "@/lib/format";
import {
  BREACH_CATEGORIES,
  buildEvictionNoticeBody,
  computeVacateDate,
  getBreachCategory,
  isEvictionStatus,
  isShortResidentialNotice,
  statusLabel,
} from "@/lib/evictions";
import {
  allocateNoticeRef,
  computeRentArrears,
  deliverEvictionNotice,
  isUniqueViolation,
  loadAgencyLetterhead,
  loadTenantAndPlot,
} from "@/lib/evictions-server";

export const dynamic = "force-dynamic";

const BREACH_IDS = BREACH_CATEGORIES.map((category) => category.id) as [
  string,
  ...string[],
];

const createSchema = z.object({
  tenantId: z.string().trim().min(1, "Tenant is required").max(120),
  breachCategory: z.enum(BREACH_IDS).optional().default("non_payment"),
  breachDetails: z.string().trim().max(4000).optional().default(""),
  noticeDays: z.coerce.number().int().min(1).max(365).optional(),
  issueDate: z.string().trim().optional().default(""),
  deliveryChannel: z
    .enum(["whatsapp", "copied", "printed"])
    .optional()
    .default("whatsapp"),
  sendWhatsApp: z.boolean().optional().default(false),
  /** Notice text the agent edited in the live preview. */
  noticeBody: z.string().trim().max(14000).optional().default(""),
});

/** GET /api/evictions — notice register, scoped to the actor. */
export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const scopeErr = requireActorScope(actor);
    if (scopeErr) return scopeErr;

    const statusFilter = (request.nextUrl.searchParams.get("status") ?? "").trim();
    const tenantFilter = (request.nextUrl.searchParams.get("tenantId") ?? "").trim();

    const items = await withDatabaseReady(async () => {
      const agencyPlots = await db
        .select()
        .from(plots)
        .where(eq(plots.agencyId, actor.agencyId));

      const accessiblePlots = new Map(
        agencyPlots
          .filter((plot) => isPlotAccessibleByActor(actor, plot))
          .map((plot) => [plot.id, plot])
      );
      if (accessiblePlots.size === 0) return [];

      let rows = await db
        .select()
        .from(evictionNotices)
        .where(
          and(
            eq(evictionNotices.agencyId, actor.agencyId),
            inArray(evictionNotices.plotId, Array.from(accessiblePlots.keys()))
          )
        )
        .orderBy(desc(evictionNotices.createdAt));

      // A tenant only ever sees notices served on themselves.
      if (actor.role === "tenant") {
        rows = rows.filter(
          (row) => Boolean(actor.tenantId) && row.tenantId === actor.tenantId
        );
      }
      if (statusFilter && isEvictionStatus(statusFilter)) {
        rows = rows.filter((row) => row.status === statusFilter);
      }
      if (tenantFilter && actor.role !== "tenant") {
        rows = rows.filter((row) => row.tenantId === tenantFilter);
      }

      const tenantIds = Array.from(new Set(rows.map((row) => row.tenantId)));
      const tenantRows = tenantIds.length
        ? await db
            .select({
              id: tenants.id,
              fullName: tenants.fullName,
              phone: tenants.phone,
              unitNumber: tenants.unitNumber,
              status: tenants.status,
              waterArrears: tenants.waterArrears,
            })
            .from(tenants)
            .where(inArray(tenants.id, tenantIds))
        : [];
      const tenantMap = new Map(tenantRows.map((tenant) => [tenant.id, tenant]));

      return rows.map((row) => {
        const tenant = tenantMap.get(row.tenantId);
        const plot = accessiblePlots.get(row.plotId);
        return {
          ...row,
          tenantName: tenant?.fullName ?? "Unknown tenant",
          tenantPhone: tenant?.phone ?? "",
          tenantStatus: tenant?.status ?? "",
          unitNumber: row.unitNumber || tenant?.unitNumber || "",
          plotName: plot?.name ?? "Unknown plot",
          statusLabel: statusLabel(row.status),
        };
      });
    });

    return Response.json({ notices: items, count: items.length });
  } catch (error) {
    console.error("[GET /api/evictions] Error:", error);
    return Response.json(
      { error: "Failed to load eviction notices" },
      { status: 500 }
    );
  }
}

/** POST /api/evictions — draft, copy, print or WhatsApp a notice to vacate. */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body as Record<string, unknown>)
    );

    // Serving a notice is a landlord decision: admins and landlords only.
    // Caretakers may deliver the printed copy, not create the notice.
    const denied = requireRoles(
      actor,
      ["admin", "landlord"],
      "issue an eviction / notice to vacate"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = createSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid notice payload" },
        { status: 400 }
      );
    }
    const input = parsed.data;

    const result = await withDatabaseReady(async () => {
      const bundle = await loadTenantAndPlot(input.tenantId, actor.agencyId);
      if (!bundle) {
        return { error: "Selected tenant not found in this workspace", status: 404 as const };
      }
      const { tenant, plot } = bundle;

      const scopeErr = assertPlotScope(
        actor,
        plot,
        "issue a notice to vacate for this plot"
      );
      if (scopeErr) return { response: scopeErr };

      if (tenant.status === "vacated" || tenant.status === "vacant") {
        return {
          error: `Tenant ${tenant.fullName} is already marked ${tenant.status}; there is no tenancy to terminate.`,
          status: 409 as const,
        };
      }

      const category = getBreachCategory(input.breachCategory);
      const noticeDays = input.noticeDays ?? category.defaultNoticeDays;
      const issueDate = /^\d{4}-\d{2}-\d{2}$/.test(input.issueDate)
        ? input.issueDate
        : getTodayISO();
      const vacateDate = computeVacateDate(issueDate, noticeDays);

      const [rentArrears, letterhead] = await Promise.all([
        computeRentArrears(tenant),
        loadAgencyLetterhead(actor.agencyId),
      ]);
      const waterArrears = (await withNetWater(actor.agencyId, [tenant]))[0].waterArrears;

      const noticeBodyInput = input.noticeBody.trim();

      // 5 attempts: the unique (agency, notice_ref) index is the real guard, so
      // a simultaneous creation simply retries with the next number.
      let created: typeof evictionNotices.$inferSelect | null = null;
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 5 && !created; attempt += 1) {
        const noticeRef = await allocateNoticeRef(actor.agencyId, issueDate);
        const bodyText =
          noticeBodyInput ||
          buildEvictionNoticeBody({
            noticeRef,
            tenantName: tenant.fullName,
            unitNumber: tenant.unitNumber,
            plotName: plot.name,
            breachCategory: category.id,
            breachDetails: input.breachDetails || category.clause,
            noticeDays,
            issueDate,
            vacateDate,
            rentArrears,
            waterArrears,
            agencyName: letterhead.agencyName,
            agentPhone: letterhead.agentPhone,
          });

        try {
          const [row] = await db
            .insert(evictionNotices)
            .values({
              id: `evn-${crypto.randomUUID().slice(0, 12)}`,
              agencyId: actor.agencyId,
              noticeRef,
              tenantId: tenant.id,
              plotId: plot.id,
              unitNumber: tenant.unitNumber,
              breachCategory: category.id,
              breachDetails: input.breachDetails || "",
              noticeDays,
              issueDate,
              vacateDate,
              arrearsSnapshot: rentArrears,
              waterArrearsSnapshot: waterArrears,
              deliveryChannel: input.deliveryChannel,
              status: "draft",
              noticeBody: bodyText,
              createdBy: actor.actorName || actor.role,
              createdAt: new Date(),
              updatedAt: new Date(),
            })
            .returning();
          created = row;
        } catch (error) {
          lastError = error;
          if (!isUniqueViolation(error)) throw error;
        }
      }

      if (!created) {
        console.error("[POST /api/evictions] Could not allocate notice ref:", lastError);
        return {
          error: "Could not allocate a notice reference; please retry.",
          status: 409 as const,
        };
      }

      const warning = isShortResidentialNotice(noticeDays)
        ? `Notice period of ${noticeDays} day(s) is below the ${30}-day residential standard — acceptable only for a breach-cure notice or where the tenancy agreement provides for it.`
        : "";

      if (!input.sendWhatsApp) {
        // Copied / printed delivery: the register still needs the dispatch row.
        const [updated] = await db
          .update(evictionNotices)
          .set({
            status: "sent",
            sentAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(evictionNotices.id, created.id))
          .returning();

        await writeAuditLog({
          agencyId: actor.agencyId,
          actor,
          action: "eviction_notice_issued",
          entityType: "eviction_notice",
          entityId: created.id,
          summary: `Issued notice ${created.noticeRef} to ${tenant.fullName} (Unit ${tenant.unitNumber}) via ${input.deliveryChannel}`,
          after: {
            noticeRef: created.noticeRef,
            breachCategory: category.id,
            noticeDays,
            issueDate,
            vacateDate,
            arrearsSnapshot: rentArrears,
            waterArrearsSnapshot: waterArrears,
            deliveryChannel: input.deliveryChannel,
          },
          metadata: {
            tenantId: tenant.id,
            plotId: plot.id,
            tenantPhone: tenant.phone,
            warning: warning || undefined,
          },
        });

        return {
          notice: updated ?? created,
          whatsapp: null,
          warning,
          deliveryChannel: input.deliveryChannel,
        };
      }

      if (!tenant.phone) {
        await writeAuditLog({
          agencyId: actor.agencyId,
          actor,
          action: "eviction_notice_issued",
          entityType: "eviction_notice",
          entityId: created.id,
          summary: `Issued notice ${created.noticeRef} to ${tenant.fullName} (Unit ${tenant.unitNumber}); no phone on file so WhatsApp was skipped`,
          after: { noticeRef: created.noticeRef, deliveryChannel: "copied" },
          metadata: { tenantId: tenant.id, plotId: plot.id },
        });
        return {
          notice: created,
          whatsapp: null,
          warning:
            "Notice saved, but the tenant has no phone number on file — print or hand-deliver it.",
          deliveryChannel: input.deliveryChannel,
        };
      }

      const outcome = await deliverEvictionNotice({
        notice: created,
        tenant,
        plot,
        actor,
      });

      return {
        notice: outcome.notice,
        whatsapp: {
          ok: outcome.delivery.ok,
          status: outcome.delivery.status,
          channel: outcome.delivery.channel,
          fallbackReason: outcome.delivery.fallbackReason,
          templateName: outcome.delivery.templateName,
          waLinkTo: outcome.delivery.waLinkTo,
          error: outcome.delivery.error,
        },
        warning: warning || (outcome.delivery.ok ? "" : outcome.delivery.error),
        deliveryChannel: "whatsapp",
      };
    });

    if ("response" in result) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json(result, { status: 201 });
  } catch (error) {
    console.error("[POST /api/evictions] Error:", error);
    return Response.json(
      { error: "Failed to issue the eviction notice" },
      { status: 500 }
    );
  }
}
