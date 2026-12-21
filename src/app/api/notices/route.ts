import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  agencies,
  plots,
  systemNotifications,
  tenants,
  vacateNotices,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { addDaysToISO, formatKES, getTodayISO } from "@/lib/format";
import {
  assertPlotScope,
  forbiddenResponse,
  isPlotAccessibleByActor,
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";
import { isFieldAgent } from "@/lib/staff";
import { stageApproval, stagedResponse } from "@/lib/approvals";

export const dynamic = "force-dynamic";

const createNoticeSchema = z.object({
  tenantId: z.string().trim().min(1, "Tenant is required"),
  noticeDate: z.string().trim().optional().default(""),
  vacateDate: z.string().trim().optional().default(""),
  reason: z.string().trim().max(500).optional().default(""),
  depositNotes: z.string().trim().max(1000).optional().default(""),
  arrearsSnapshot: z.coerce.number().optional().default(0),
  noticeBody: z.string().trim().max(5000).optional().default(""),
  initiatedBy: z
    .enum(["tenant", "caretaker", "admin"])
    .optional()
    .default("tenant"),
  dispatchImmediately: z.boolean().optional().default(false),
  caretakerName: z.string().trim().max(160).optional().default(""),
});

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
      const allowedPlotIds = new Set(
        agencyPlots
          .filter((p) => isPlotAccessibleByActor(actor, p))
          .map((p) => p.id)
      );
      const list = await db
        .select()
        .from(vacateNotices)
        .where(eq(vacateNotices.agencyId, actor.agencyId))
        .orderBy(desc(vacateNotices.createdAt));

      return list.filter((n) => {
        if (!allowedPlotIds.has(n.plotId)) return false;
        if (actor.role === "tenant" && actor.tenantId) {
          return n.tenantId === actor.tenantId;
        }
        return true;
      });
    });
    return Response.json({ notices: rows });
  } catch (error) {
    console.error("[GET /api/notices] Error:", error);
    return Response.json(
      { error: "Failed to list vacate notices" },
      { status: 500 }
    );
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
      ["admin", "caretaker", "tenant"],
      "create or dispatch 30-day vacate notices"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = createNoticeSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid notice payload" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, parsed.data.tenantId))
        .limit(1);

      if (!tenant) {
        return { error: "Selected tenant not found", status: 404 as const };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, tenant.plotId))
        .limit(1);

      if (!plot) {
        return { error: "Plot not found", status: 404 as const };
      }

      const scopeErr = assertPlotScope(
        actor,
        plot,
        "create a 30-day vacate notice for this plot"
      );
      if (scopeErr) return { response: scopeErr };
      if (
        actor.role === "tenant" &&
        actor.tenantId &&
        actor.tenantId !== tenant.id
      ) {
        return {
          response: forbiddenResponse(
            "Forbidden: Tenants can only submit vacate notices for their own unit."
          ),
        };
      }

      const [agency] = await db
        .select()
        .from(agencies)
        .where(eq(agencies.id, plot.agencyId))
        .limit(1);

      const noticeDate = /^\d{4}-\d{2}-\d{2}$/.test(parsed.data.noticeDate)
        ? parsed.data.noticeDate
        : getTodayISO();
      const vacateDate = /^\d{4}-\d{2}-\d{2}$/.test(parsed.data.vacateDate)
        ? parsed.data.vacateDate
        : addDaysToISO(noticeDate, 30);

      const agencyTitle = agency?.displayName
        ? `${agency.name} (${agency.displayName})`
        : agency?.name || "";

      const arrears = Math.max(0, Number(parsed.data.arrearsSnapshot) || 0);
      const depositHeld = Number(tenant.depositAmount) || Number(tenant.monthlyRent) || 0;
      const defaultDepositNotes =
        parsed.data.depositNotes ||
        `Security deposit on file: ${formatKES(depositHeld)}. Final refund subject to joint unit handover inspection, utility clearance, and deduction of any unpaid rent arrears (${formatKES(arrears)}).`;

      const defaultNoticeBody =
        parsed.data.noticeBody ||
        `THIRTY (30) DAYS NOTICE TO VACATE PREMISES

Date of Notice: ${noticeDate}
Effective Vacate / Handover Date: ${vacateDate}

To: The Managing Agent — ${agencyTitle}
On behalf of Landlord: ${plot.landlordName}
Property & Unit: ${plot.name} — Unit ${tenant.unitNumber}
From Tenant: ${tenant.fullName} (Tel: ${tenant.phone || "On File"})

Dear Sir/Madam,

I, ${tenant.fullName}, being the lawful tenant occupying Unit ${tenant.unitNumber} at ${plot.name}, hereby give formal THIRTY (30) DAYS written notice of my intention to vacate and surrender vacant possession of the demised premises on or before ${vacateDate}.
${parsed.data.reason ? `\nReason for Vacating: ${parsed.data.reason}\n` : ""}
I undertake to:
1. Settle all outstanding monthly rent and utility charges up to the effective vacate date (${vacateDate}).
2. Leave the premises in clean, tenantable condition, fair wear and tear excepted.
3. Hand over all keys to the Caretaker (${plot.caretakerName || "Assigned Caretaker"}) / Managing Agent for joint exit inspection.

Deposit & Arrears Notes:
${defaultDepositNotes}

Agency Terms:
This notice is issued pursuant to the residential tenancy terms managed by ${agencyTitle}. Copies of this signed notice shall be retained by the Tenant, Caretaker, Managing Agent, and Landlord.`;

      /**
       * Maker-Checker: a field agent's eviction / vacate notice waits for the
       * CEO. No notice row, notification or dispatch happens before approval.
       */
      if (isFieldAgent(actor)) {
        const staged = await stageApproval({
          actor,
          kind: "eviction",
          source: "/api/notices",
          payload: { ...parsed.data },
          summary: `${parsed.data.initiatedBy === "tenant" ? "Tenant vacate notice" : "Eviction / vacate notice"} — ${tenant.fullName}, ${plot.name} Unit ${tenant.unitNumber}, vacate ${vacateDate}.`,
          plotId: plot.id,
          tenantId: tenant.id,
        });
        return { staged };
      }

      const id = `not-${crypto.randomUUID().slice(0, 12)}`;
      const signToken = `ntc-${crypto.randomBytes(24).toString("base64url")}`;
      const now = new Date();

      const status = parsed.data.dispatchImmediately
        ? "dispatched"
        : parsed.data.initiatedBy === "tenant"
        ? "requested"
        : "dispatched";

      const caretakerName =
        parsed.data.caretakerName || plot.caretakerName || "Assigned Caretaker";

      const [created] = await db
        .insert(vacateNotices)
        .values({
          id,
          agencyId: plot.agencyId,
          plotId: plot.id,
          tenantId: tenant.id,
          signToken,
          noticeDate,
          vacateDate,
          reason: parsed.data.reason,
          depositNotes: defaultDepositNotes,
          arrearsSnapshot: arrears,
          noticeBody: defaultNoticeBody,
          initiatedBy: parsed.data.initiatedBy,
          status,
          caretakerDispatchedAt: status === "dispatched" ? noticeDate : "",
          caretakerName,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      // Notify Caretaker and Agent
      await db.insert(systemNotifications).values([
        {
          id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
          agencyId: plot.agencyId,
          recipientRole: "caretaker",
          category: "notice",
          title: `30-Day Vacate Notice — ${plot.name} (${tenant.unitNumber})`,
          message:
            status === "requested"
              ? `${tenant.fullName} requested a 30-day vacate notice (vacate by ${vacateDate}). Please dispatch the signing link.`
              : `30-day vacate notice dispatched for ${tenant.fullName} (vacate by ${vacateDate}). Awaiting tenant signature.`,
          relatedId: created.id,
        },
        {
          id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
          agencyId: plot.agencyId,
          recipientRole: "agent",
          category: "notice",
          title: `30-Day Vacate Notice — ${plot.name} (${tenant.unitNumber})`,
          message: `Notice created (${status}) for ${tenant.fullName}. Effective vacate date: ${vacateDate}.`,
          relatedId: created.id,
        },
      ]);

      return { notice: created, status: 201 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    if ("staged" in result && result.staged) {
      return stagedResponse(result.staged);
    }

    return Response.json({ notice: result.notice }, { status: 201 });
  } catch (error) {
    console.error("[POST /api/notices] Error:", error);
    return Response.json(
      { error: "Failed to create 30-day vacate notice" },
      { status: 500 }
    );
  }
}
