import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies, payments, plots } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  assertPlotScope,
  assertTenantScope,
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { requireLedgerAdmin } from "@/lib/payment-route-guard";
import { staffCan } from "@/lib/staff";
import { sanitizeMultilineText } from "@/lib/sanitize";
import {
  STAGES,
  advancePaymentStage,
  rejectPaymentSubmission,
  approvalTrail,
  receiptWatermarks,
  stageDefinition,
  stageOf,
  type ApprovalStage,
} from "@/lib/receipt-stages";
import { formatKES } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * GET /api/payments/[id]/stage — the receipt's current stage, watermarks and
 * approval trail (used by the A4 receipt, the portals and the admin table).
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const [row] = await db
      .select({ payment: payments, plot: plots, agencyName: agencies.name })
      .from(payments)
      .leftJoin(plots, eq(payments.plotId, plots.id))
      .leftJoin(agencies, eq(payments.agencyId, agencies.id))
      .where(and(eq(payments.id, id), eq(payments.agencyId, actor.agencyId)))
      .limit(1);

    if (!row) {
      return Response.json({ error: "Payment not found" }, { status: 404 });
    }
    if (row.plot) {
      const scopeErr = assertPlotScope(actor, row.plot, "view this receipt");
      if (scopeErr) return scopeErr;
    }
    const tenantErr = assertTenantScope(actor, row.payment.tenantId, "view this receipt");
    if (tenantErr) return tenantErr;

    const stage = stageOf(row.payment.approvalStage);
    return Response.json(
      {
        paymentId: row.payment.id,
        stage,
        stageLabel: stageDefinition(stage, row.agencyName).label,
        stageIndex: STAGES[stage].index,
        watermark: STAGES[stage].watermark,
        watermarks: receiptWatermarks({
          stage,
          creditApplied: Number(row.payment.creditApplied) || 0,
        }),
        verificationCode: row.payment.verificationCode,
        amount: Number(row.payment.amount) || 0,
        creditApplied: Number(row.payment.creditApplied) || 0,
        mismatch: false,
        trail: approvalTrail(row.payment),
        plotHasCaretaker: Boolean(row.plot?.hasCaretaker),
        nextStages: (
          Object.values(STAGES) as (typeof STAGES)[ApprovalStage][]
        )
          .filter((definition) => definition.index > STAGES[stage].index)
          .map((definition) => definition.stage),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

const advanceSchema = z.object({
  stage: z.enum(["under_review", "agency_reviewed", "final_approved", "voided"]),
  note: z.string().trim().max(400).optional().default(""),
  notify: z.boolean().optional().default(true),
  /** Caretaker submission this receipt came from — part of the dedupe key. */
  submissionId: z.string().trim().max(80).optional().default(""),
  /** Reject instead of advance: sends the rejection notice exactly once. */
  reject: z.boolean().optional().default(false),
  /** `voided` removes the money; `under_review` sends it back for correction. */
  outcome: z.enum(["voided", "under_review"]).optional(),
});

/**
 * POST /api/payments/[id]/stage — advance (or void) a payment's receipt stage.
 *
 * Caretaker links move to UNDER REVIEW, the agency moves to AGENCY REVIEWED and
 * the landlord to FINAL APPROVED. Each transition stamps the receipt, issues a
 * stable verification code and sends the stage WhatsApp update once.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(
      actor,
      ["admin", "landlord", "caretaker"],
      "advance a receipt stage"
    );
    if (denied) return denied;
    if (actor.role === "admin" && !staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot advance or void receipt stages.");
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = advanceSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid stage payload" },
        { status: 400 }
      );
    }
    parsed.data.note = sanitizeMultilineText(parsed.data.note, 400);

    const [row] = await db
      .select({ payment: payments, plot: plots, agencyName: agencies.name })
      .from(payments)
      .leftJoin(plots, eq(payments.plotId, plots.id))
      .leftJoin(agencies, eq(payments.agencyId, agencies.id))
      .where(and(eq(payments.id, id), eq(payments.agencyId, actor.agencyId)))
      .limit(1);

    if (!row) return Response.json({ error: "Payment not found" }, { status: 404 });
    if (row.plot) {
      const scopeErr = assertPlotScope(actor, row.plot, "stamp this receipt");
      if (scopeErr) return scopeErr;
    }

    // Only agency admins may take money off the ledger, and always with a reason.
    const outcome = parsed.data.outcome ?? (actor.role === "admin" ? "voided" : "under_review");
    if (parsed.data.reject ? outcome === "voided" : parsed.data.stage === "voided") {
      const voidDenied = await requireLedgerAdmin(actor, "void payments");
      if (voidDenied) return voidDenied;
      if (parsed.data.note.trim().length < 5) {
        return Response.json(
          { error: "Give a reason for voiding this payment.", code: "REASON_REQUIRED" },
          { status: 400 }
        );
      }
    }

    // Rejection path: one notice, one stage event, no extra ledger change.
    if (parsed.data.reject) {
      const rejected = await rejectPaymentSubmission({
        agencyId: actor.agencyId,
        paymentId: id,
        submissionId: parsed.data.submissionId,
        reason: parsed.data.note,
        actorRole:
          actor.role === "landlord" ? "landlord" : actor.role === "caretaker" ? "caretaker" : "admin",
        actorName: actor.actorName || actor.role,
        outcome,
        notify: parsed.data.notify,
      });
      if (!rejected.ok) {
        return Response.json({ error: rejected.error, code: "REJECTION_FAILED" }, { status: 400 });
      }
      return Response.json({
        ok: true,
        rejected: true,
        duplicate: Boolean(rejected.duplicate),
        outcome: rejected.outcome,
        message: rejected.duplicate
          ? "This submission was already rejected — no notice was sent again."
          : "Rejection recorded and the tenant has been notified.",
      });
    }

    const result = await advancePaymentStage({
      paymentId: id,
      agencyId: actor.agencyId,
      toStage: parsed.data.stage,
      submissionId: parsed.data.submissionId,
      actorRole: actor.role === "landlord" ? "landlord" : actor.role === "caretaker" ? "caretaker" : "admin",
      actorName: actor.actorName || actor.role,
      actorScope: actor.sessionId ? `session:${actor.sessionId}` : "",
      note: parsed.data.note,
      notify: parsed.data.notify,
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    if (!result.ok) {
      const status = result.code === "NOT_FOUND" ? 404 : result.code === "FORBIDDEN" ? 403 : 409;
      return Response.json(
        { error: result.error, code: result.code, stage: result.stage },
        { status }
      );
    }

    return Response.json({
      ok: true,
      stage: result.stage,
      previousStage: result.previousStage,
      stageLabel: stageDefinition(result.stage, row.agencyName).label,
      verificationCode: result.verificationCode,
      watermarks: receiptWatermarks({
        stage: result.stage,
        creditApplied: Number(row.payment.creditApplied) || 0,
      }),
      whatsappOutcome: result.whatsappOutcome,
      duplicate: Boolean(result.duplicate),
      amountLabel: formatKES(Number(row.payment.amount) || 0),
      trail: approvalTrail({
        ...row.payment,
        stage1By: row.payment.stage1By || (result.stage === "under_review" ? actor.actorName : ""),
      }),
    });
  });
}
