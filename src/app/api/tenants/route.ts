import { NextRequest } from "next/server";
import { db } from "@/db";
import { agencies, agreements, plots, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { getTodayISO } from "@/lib/format";
import { phoneForStorage } from "@/lib/phone";
import { buildTenancyAgreementDraft } from "@/lib/agreement-template";
import {
  assertPlotScope,
  assertSameAgency,
  isPlotAccessibleByActor,
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";
import { payToLabel } from "@/lib/pay-to";
import { resolvePlotTerms } from "@/lib/plot-terms";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { appBaseUrl } from "@/lib/app-url";
import { writeAuditLog } from "@/lib/audit";
import { issueAndDeliverTenantLink } from "@/lib/portal-link-delivery";
import { isLiveUnitStatus } from "@/lib/unit-key";
import {
  UnitConflictError,
  assertUnitFree,
  claimVacantUnit,
  isUnitIndexViolation,
  lockPlotUnits,
  unitConflictResponse,
} from "@/lib/unit-registry";
import { isFieldAgent } from "@/lib/staff";
import { stageApproval, stagedResponse } from "@/lib/approvals";
import { formatKES as formatMoneyKES } from "@/lib/format";

export const dynamic = "force-dynamic";

const createTenantSchema = z.object({
  plotId: z.string().trim().min(1, "Plot is required"),
  unitNumber: z.string().trim().min(1, "Unit number is required").max(40),
  fullName: z.string().trim().max(160).optional().default(""),
  phone: z.string().trim().max(40).optional().default(""),
  idNumber: z.string().trim().max(40).optional().default(""),
  monthlyRent: z.coerce.number().min(0, "Monthly rent must be 0 or greater"),
  depositAmount: z.coerce.number().min(0).optional(),
  arrearsBroughtForward: z.coerce.number().optional().default(0),
  status: z
    .enum(["active", "notice", "vacated", "vacant"])
    .optional()
    .default("active"),
  lockoutActive: z.boolean().optional().default(false),
  lockoutPenaltyDue: z.coerce.number().min(0).optional().default(0),
  agreementFeePaid: z.boolean().optional().default(false),
  moveInDate: z.string().trim().max(30).optional().default(""),
  notes: z.string().trim().max(1000).optional().default(""),
  createAgreement: z.boolean().optional().default(true),
  /** Existing vacant unit on the plot to occupy instead of adding a new one. */
  vacantUnitId: z.string().trim().max(80).optional().default(""),
});

/** Statuses that make a vacant-unit choice meaningful. */
const OCCUPYING_STATUSES = new Set(["active", "notice"]);

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const rows = await withDatabaseReady(async () => {
      const agencyPlots = await db
        .select()
        .from(plots)
        .where(eq(plots.agencyId, actor.agencyId));
      const allowedPlotIds = agencyPlots
        .filter((p) => isPlotAccessibleByActor(actor, p))
        .map((p) => p.id);

      if (allowedPlotIds.length === 0) return [];

      const list = await db
        .select()
        .from(tenants)
        .where(inArray(tenants.plotId, allowedPlotIds))
        .orderBy(asc(tenants.unitNumber), asc(tenants.fullName));

      if (actor.role === "tenant" && actor.tenantId) {
        return list.filter((t) => t.id === actor.tenantId);
      }
      return list;
    });
    return Response.json({ tenants: rows });
  } catch (error) {
    console.error("[GET /api/tenants] Error:", error);
    return Response.json({ error: "Failed to list tenants" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );

    const denied = requireRoles(
      actor,
      ["admin"],
      "create tenants or add units"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = createTenantSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid tenant payload" },
        { status: 400 }
      );
    }

    if (parsed.data.vacantUnitId && !OCCUPYING_STATUSES.has(parsed.data.status)) {
      return Response.json(
        { error: "Choose status Active when moving a tenant into a vacant unit." },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, parsed.data.plotId))
        .limit(1);

      if (!plot) {
        return { error: "Selected plot does not exist", status: 404 as const };
      }

      const agErr = assertSameAgency(actor, plot.agencyId, "plot");
      if (agErr) return { response: agErr };

      // A plot the CEO restricted to specific agents is off-limits to everyone
      // else — a field agent cannot even draft work against it.
      const plotScopeErr = assertPlotScope(actor, plot, "add a tenant to this plot");
      if (plotScopeErr) return { response: plotScopeErr };

      /**
       * Maker-Checker: a field agent's tenant / unit addition waits for the CEO.
       * Nothing is written here — no tenancy, no auto-drafted agreement.
       */
      if (isFieldAgent(actor)) {
        const staged = await stageApproval({
          actor,
          kind: "tenant",
          source: "/api/tenants",
          payload: { ...parsed.data },
          summary: `${
            parsed.data.status === "vacant" ? "Vacant unit" : "New tenant"
          } ${parsed.data.fullName || "(no name)"} — ${plot.name} Unit ${
            parsed.data.unitNumber
          }${parsed.data.monthlyRent ? ` · ${formatMoneyKES(parsed.data.monthlyRent)}/month` : ""}.`,
          plotId: plot.id,
        });
        return { staged };
      }

      const id = `ten-${crypto.randomUUID().slice(0, 12)}`;
      const now = new Date();
      const moveInDate = parsed.data.moveInDate || getTodayISO();

      const resolvedName =
        parsed.data.fullName.trim() ||
        (parsed.data.status === "vacant"
          ? `Vacant Unit (${parsed.data.unitNumber})`
          : "Tenant");

      const values = {
        plotId: parsed.data.plotId,
        unitNumber: parsed.data.unitNumber,
        fullName: resolvedName,
        phone: phoneForStorage(parsed.data.phone),
        idNumber: parsed.data.idNumber,
        monthlyRent: parsed.data.monthlyRent,
        depositAmount:
          parsed.data.status === "vacant"
            ? 0
            : (parsed.data.depositAmount ?? parsed.data.monthlyRent),
        arrearsBroughtForward: parsed.data.arrearsBroughtForward,
        status: parsed.data.status,
        lockoutActive: parsed.data.lockoutActive,
        lockoutPenaltyDue: parsed.data.lockoutActive
          ? parsed.data.lockoutPenaltyDue || 1000
          : 0,
        agreementFeePaid: parsed.data.agreementFeePaid,
        moveInDate: parsed.data.status === "vacant" ? "" : moveInDate,
        notes: parsed.data.notes,
        // Direct entry by an owner/office manager: maker and checker are the
        // same person, recorded on the tenant record and the audit trail.
        createdByUserId: actor.userId || "",
        createdByName: actor.actorName || "Agency Admin",
        approvedByUserId: actor.userId || "",
        approvedByName: actor.actorName || "Agency Admin",
        approvalStatus: "approved",
        updatedAt: now,
      };

      const { tenant, previousUnit } = await db.transaction(async (tx) => {
        await lockPlotUnits(tx, plot.id);

        if (parsed.data.vacantUnitId) {
          const { unit, reuse } = await claimVacantUnit(tx, {
            plotId: plot.id,
            vacantUnitId: parsed.data.vacantUnitId,
          });
          // The unit keeps its own label; only the tenant and rent change.
          const occupant = { ...values, unitNumber: unit.unitNumber };
          const [row] = reuse
            ? await tx
                .update(tenants)
                .set(occupant)
                .where(eq(tenants.id, unit.id))
                .returning()
            : await tx
                .insert(tenants)
                .values({
                  ...occupant,
                  id,
                  agencyId: plot.agencyId,
                  waterAccountNo: unit.waterAccountNo,
                  createdAt: now,
                })
                .returning();
          return { tenant: row, previousUnit: unit };
        }

        if (isLiveUnitStatus(parsed.data.status)) {
          await assertUnitFree(tx, {
            plotId: plot.id,
            unitNumber: parsed.data.unitNumber,
          });
        }
        const [row] = await tx
          .insert(tenants)
          .values({ ...values, id, agencyId: plot.agencyId, createdAt: now })
          .returning();
        return { tenant: row, previousUnit: null };
      });

      if (previousUnit) {
        await writeAuditLog({
          agencyId: plot.agencyId,
          actor,
          action: "vacant_unit_occupied",
          entityType: "tenant",
          entityId: tenant.id,
          summary: `${tenant.fullName} moved into vacant ${plot.name} Unit ${tenant.unitNumber}; rent ${formatMoneyKES(Number(previousUnit.monthlyRent) || 0)} → ${formatMoneyKES(Number(tenant.monthlyRent) || 0)}.`,
          before: {
            unitId: previousUnit.id,
            fullName: previousUnit.fullName,
            monthlyRent: previousUnit.monthlyRent,
          },
          after: { fullName: tenant.fullName, monthlyRent: tenant.monthlyRent },
        });
      }

      if (parsed.data.createAgreement && parsed.data.status !== "vacant") {
        const [agency] = await db
          .select()
          .from(agencies)
          .where(eq(agencies.id, plot.agencyId))
          .limit(1);
        const { rentDueDay } = resolvePlotTerms(plot, agency);
        const hasCaretaker = Boolean(plot.caretakerName?.trim());
        const workflowStage = hasCaretaker
          ? "pending_caretaker"
          : "pending_agent";
        const draftTerms = buildTenancyAgreementDraft({
          agencyName: agency?.name || "",
          agencyDisplayName: agency?.displayName || agency?.name || "",
          agencyPhone: agency?.phone || "",
          agencyAddress: agency?.address || "",
          paybillNumber: agency?.paybillNumber || "",
          accountPrefix: agency?.accountPrefix || "",
          currency: agency?.currency || "KES",
          plotName: plot.name,
          plotLocation: plot.location,
          unitNumber: tenant.unitNumber,
          landlordName: plot.landlordName,
          caretakerName: plot.caretakerName,
          tenantName: tenant.fullName,
          tenantPhone: tenant.phone,
          tenantIdNumber: tenant.idNumber,
          agreementDate: getTodayISO(),
          startDate: moveInDate,
          monthlyRent: tenant.monthlyRent,
          depositAmount: tenant.depositAmount,
          rentDueDay,
          payTo: agency ? payToLabel(agency, plot) : "",
          rentDueTime: "5:00 PM",
          lockoutPenalty: 1000,
          agreementFee: 1000,
          noticePeriodDays: 30,
        });

        await db.insert(agreements).values({
          id: `agr-${crypto.randomUUID().slice(0, 12)}`,
          agencyId: plot.agencyId,
          plotId: parsed.data.plotId,
          tenantId: tenant.id,
          startDate: moveInDate,
          endDate: "",
          agreementDate: getTodayISO(),
          monthlyRent: tenant.monthlyRent,
          depositAmount: tenant.depositAmount,
          rentDueDay,
          rentDueTime: "5:00 PM",
          lockoutPenalty: 1000,
          agreementFee: 1000,
          noticePeriodDays: 30,
          status: tenant.status === "vacated" ? "terminated" : "active",
          terms: draftTerms,
          signedAt: "",
          signToken: `agr-${crypto.randomBytes(24).toString("base64url")}`,
          workflowStage,
          requiresCaretakerApproval: hasCaretaker,
          isLocked: false,
          version: 1,
          versionHistoryJson: JSON.stringify([
            {
              version: 1,
              updatedAt: now.toISOString(),
              updatedBy: "System Auto-Draft",
              note: "Auto-drafted standard tenancy agreement upon tenant onboarding.",
              monthlyRent: tenant.monthlyRent,
              depositAmount: tenant.depositAmount,
              workflowStage,
            },
          ]),
          createdAt: now,
          updatedAt: now,
        });
      }

      return { tenant, plotAgencyId: plot.agencyId, status: 201 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    if ("staged" in result && result.staged) {
      return stagedResponse(result.staged);
    }

    // Welcome message with the private portal link. A failed send never undoes
    // the onboarding: the outcome is stored and "Resend Link" retries it.
    const portalLink =
      result.tenant?.status === "active" && result.plotAgencyId
        ? await issueAndDeliverTenantLink({
            tenant: { ...result.tenant, agencyId: result.plotAgencyId },
            baseUrl: appBaseUrl(request),
            actor,
          })
        : null;

    return Response.json({ tenant: result.tenant, portalLink }, { status: 201 });
  } catch (error) {
    if (error instanceof UnitConflictError) return unitConflictResponse(error);
    if (isUnitIndexViolation(error)) {
      return unitConflictResponse(
        new UnitConflictError("That unit already exists on this plot.", null)
      );
    }
    console.error("[POST /api/tenants] Error:", error);
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to create tenant",
      },
      { status: 500 }
    );
  }
}
