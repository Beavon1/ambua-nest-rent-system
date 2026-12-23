import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  agencies,
  agreements,
  plots,
  systemNotifications,
  tenants,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { getTodayISO } from "@/lib/format";
import { buildTenancyAgreementDraft } from "@/lib/agreement-template";
import { inArray } from "drizzle-orm";
import {
  assertSameAgency,
  isPlotAccessibleByActor,
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";
import { payToLabel } from "@/lib/pay-to";
import { ordinal, resolvePlotTerms } from "@/lib/plot-terms";
import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const createAgreementSchema = z.object({
  tenantId: z.string().trim().min(1, "Tenant is required"),
  agreementDate: z.string().trim().optional().default(""),
  startDate: z.string().trim().optional().default(""),
  endDate: z.string().trim().optional().default(""),
  monthlyRent: z.coerce.number().min(0),
  depositAmount: z.coerce.number().min(0).optional().default(0),
  rentDueDay: z.coerce.number().int().min(1).max(31).optional(),
  rentDueTime: z.string().trim().max(30).optional().default("5:00 PM"),
  lockoutPenalty: z.coerce.number().min(0).optional().default(1000),
  agreementFee: z.coerce.number().min(0).optional().default(1000),
  noticePeriodDays: z.coerce.number().int().min(1).max(365).optional().default(30),
  status: z.enum(["active", "expired", "terminated"]).optional().default("active"),
  terms: z.string().trim().max(12000).optional().default(""),
  signedAt: z.string().trim().optional().default(""),
  startWorkflow: z.boolean().optional().default(true),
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
      const allowedPlotIds = agencyPlots
        .filter((p) => isPlotAccessibleByActor(actor, p))
        .map((p) => p.id);
      if (allowedPlotIds.length === 0) return [];

      const list = await db
        .select()
        .from(agreements)
        .where(inArray(agreements.plotId, allowedPlotIds))
        .orderBy(desc(agreements.startDate), desc(agreements.createdAt));

      if (actor.role === "tenant" && actor.tenantId) {
        return list.filter((a) => a.tenantId === actor.tenantId);
      }
      return list;
    });
    return Response.json({ agreements: rows });
  } catch (error) {
    console.error("[GET /api/agreements] Error:", error);
    return Response.json(
      { error: "Failed to list agreements" },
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
      ["admin"],
      "create new tenancy agreements"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = createAgreementSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid agreement payload",
        },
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
        return { error: "Selected tenant does not exist", status: 404 as const };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, tenant.plotId))
        .limit(1);

      if (!plot) {
        return { error: "Plot not found", status: 404 as const };
      }

      const agErr = assertSameAgency(actor, plot.agencyId, "plot");
      if (agErr) return { response: agErr };

      const [agency] = plot
        ? await db
            .select()
            .from(agencies)
            .where(eq(agencies.id, plot.agencyId))
            .limit(1)
        : await db.select().from(agencies).limit(1);

      const rentDueDay = parsed.data.rentDueDay ?? resolvePlotTerms(plot, agency).rentDueDay;
      const hasCaretaker = Boolean(plot?.caretakerName?.trim());
      const startDate = parsed.data.startDate || getTodayISO();
      const agreementDate = parsed.data.agreementDate || getTodayISO();
      const now = new Date();
      const id = `agr-${crypto.randomUUID().slice(0, 12)}`;
      const signToken = `agr-${crypto.randomBytes(24).toString("base64url")}`;

      const workflowStage = parsed.data.startWorkflow
        ? hasCaretaker
          ? "pending_caretaker"
          : "pending_agent"
        : "executed";

      const isLocked = workflowStage === "executed";

      const resolvedTerms =
        parsed.data.terms.trim() ||
        buildTenancyAgreementDraft({
          agencyName: agency?.name || "",
          agencyDisplayName: agency?.displayName || agency?.name || "",
          agencyPhone: agency?.phone || "",
          agencyAddress: agency?.address || "",
          paybillNumber: agency?.paybillNumber || "",
          accountPrefix: agency?.accountPrefix || "",
          currency: agency?.currency || "KES",
          plotName: plot?.name || "Managed Plot",
          plotLocation: plot?.location || "",
          unitNumber: tenant.unitNumber,
          landlordName: plot?.landlordName || "Benedict Nyatangi",
          caretakerName: plot?.caretakerName || "",
          tenantName: tenant.fullName,
          tenantPhone: tenant.phone,
          tenantIdNumber: tenant.idNumber,
          agreementDate,
          startDate,
          endDate: parsed.data.endDate,
          monthlyRent: parsed.data.monthlyRent,
          depositAmount: parsed.data.depositAmount,
          rentDueDay,
          payTo: agency ? payToLabel(agency, plot) : "",
          rentDueTime: parsed.data.rentDueTime,
          lockoutPenalty: parsed.data.lockoutPenalty,
          agreementFee: parsed.data.agreementFee,
          noticePeriodDays: parsed.data.noticePeriodDays,
        });

      const initialHistory = [
        {
          version: 1,
          updatedAt: now.toISOString(),
          updatedBy: "System / Agent",
          note: hasCaretaker
            ? "Agreement drafted — awaiting Caretaker approval first."
            : "Agreement drafted — awaiting Agent official stamp.",
          monthlyRent: parsed.data.monthlyRent,
          depositAmount: parsed.data.depositAmount,
          workflowStage,
        },
      ];

      const [created] = await db
        .insert(agreements)
        .values({
          id,
          agencyId: plot.agencyId,
          plotId: tenant.plotId,
          tenantId: tenant.id,
          agreementDate,
          startDate,
          endDate: parsed.data.endDate,
          monthlyRent: parsed.data.monthlyRent,
          depositAmount: parsed.data.depositAmount,
          rentDueDay,
          rentDueTime: parsed.data.rentDueTime,
          lockoutPenalty: parsed.data.lockoutPenalty,
          agreementFee: parsed.data.agreementFee,
          noticePeriodDays: parsed.data.noticePeriodDays,
          status: parsed.data.status,
          terms: resolvedTerms,
          signedAt: parsed.data.signedAt || "",
          signToken,
          workflowStage,
          requiresCaretakerApproval: hasCaretaker,
          isLocked,
          lockedAt: isLocked ? now.toISOString() : "",
          lockedReason: isLocked ? "Executed on Creation" : "",
          version: 1,
          versionHistoryJson: JSON.stringify(initialHistory),
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      if (plot) {
        await db.insert(systemNotifications).values({
          id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
          agencyId: plot.agencyId,
          recipientRole: hasCaretaker ? "caretaker" : "agent",
          category: "agreement",
          title: `New Tenancy Agreement — ${plot.name} (${tenant.unitNumber})`,
          message: hasCaretaker
            ? `Agreement drafted for ${tenant.fullName} (due on the ${ordinal(rentDueDay)}, ${parsed.data.rentDueTime}, KES ${parsed.data.agreementFee} fee). Caretaker approval required first.`
            : `Agreement drafted for ${tenant.fullName}. Ready for Agent official stamp.`,
          relatedId: created.id,
        });
      }

      return { agreement: created, status: 201 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ agreement: result.agreement }, { status: 201 });
  } catch (error) {
    console.error("[POST /api/agreements] Error:", error);
    return Response.json(
      { error: "Failed to create agreement" },
      { status: 500 }
    );
  }
}
