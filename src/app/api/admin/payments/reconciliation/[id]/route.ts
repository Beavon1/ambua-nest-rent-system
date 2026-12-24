import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext } from "@/lib/rbac";
import { requirePlatformOwner } from "@/lib/tenant-guard";
import { applyBillingRateLimit } from "@/lib/platform-billing-rate-limit";
import { clientIpFromRequest } from "@/lib/rate-limit";
import { maskPii } from "@/lib/platform-billing-security";
import {
  PlatformBillingError,
  ignoreTransaction,
  manualMatchTransaction,
  unmatchTransaction,
} from "@/lib/platform-billing";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/payments/reconciliation/:transactionId
 *   { action: "match", invoiceId, reconciliationNote } — settle the invoice
 *     (requires non-empty note; matched_by = session actor, matched_at = server
 *     clock; writes an immutable reconciliation_audit_log entry).
 *   { action: "ignore", reconciliationNote } — park as not platform income.
 *   { action: "unmatch", auditReason } — reverse a MATCHED transaction ONLY
 *     with an explicit audit reason; appends a new immutable audit entry.
 *
 * Platform owner only. Every action is atomic and append-only in the audit
 * ledger so the queue cannot double-credit or silently rewrite history.
 */
const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("match"),
    invoiceId: z.string().trim().min(1, "Choose the invoice to settle"),
    reconciliationNote: z
      .string()
      .trim()
      .min(8, "A reconciliation note of at least 8 characters is required")
      .max(500),
  }),
  z.object({
    action: z.literal("ignore"),
    reconciliationNote: z
      .string()
      .trim()
      .min(8, "A reconciliation note of at least 8 characters is required")
      .max(500),
  }),
  z.object({
    action: z.literal("unmatch"),
    auditReason: z
      .string()
      .trim()
      .min(8, "An unmatch/reversal audit reason of at least 8 characters is required")
      .max(500),
  }),
]);

function transactionDto(row: {
  id: string;
  mpesaReceiptNumber: string;
  matchStatus: string;
  matchedBy: string;
  matchedAt: Date | null;
  reconciliationNote: string;
  reversedAt: Date | null;
  reversalReason: string;
  transTime: Date | null;
  reconciledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    ...row,
    transTime: row.transTime?.toISOString() ?? "",
    reconciledAt: row.reconciledAt?.toISOString() ?? "",
    matchedAt: row.matchedAt?.toISOString() ?? "",
    reversedAt: row.reversedAt?.toISOString() ?? "",
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await resolveActorContext(request);
    const denied = await requirePlatformOwner(actor);
    if (denied) return denied;
    // Elevated actions require a real, non-anonymous session so the immutable
    // audit row always carries a server-derived actor_id.
    if (!actor.sessionId) {
      return Response.json(
        { error: "Forbidden: elevated session required for reconciliation.", code: "ELEVATED_SESSION_REQUIRED" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    const limited = applyBillingRateLimit({
      bucket: "platform-reconciliation-write",
      ip: clientIpFromRequest(request),
      scope: actor.sessionId,
      limit: 60,
    });
    if (limited) return limited;

    const { id } = await params;
    const transactionId = decodeURIComponent(id ?? "").trim();
    if (!transactionId) {
      return Response.json(
        { error: "Transaction id is required.", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = actionSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Unsupported action", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const matchedBy = actor.actorName || "Platform owner";
    const actorId = `${actor.sessionId}:${actor.userId || actor.staffRole || "platform-owner"}`;
    const ip = clientIpFromRequest(request);
    const matchedAt = new Date();
    const data = parsed.data;
    const auditMeta = {
      actorId,
      ip,
      reason: data.action === "unmatch" ? data.auditReason : data.reconciliationNote,
      timestamp: matchedAt.toISOString(),
    };
    if (data.action === "match") {
      const outcome = await withDatabaseReady(() =>
        manualMatchTransaction({
          transactionId,
          invoiceId: data.invoiceId,
          matchedBy,
          reconciliationNote: data.reconciliationNote,
          matchedAt,
          actorId,
          ip,
        })
      );
      return Response.json(
        {
          ok: true,
          message: `Invoice ${outcome.invoice.reference} marked PAID — receipt ${outcome.invoice.receiptNumber}.`,
          transaction: transactionDto(outcome.transaction),
          invoice: {
            id: outcome.invoice.id,
            reference: outcome.invoice.reference,
            status: outcome.invoice.status,
            receiptNumber: outcome.invoice.receiptNumber,
            paidAt: outcome.invoice.paidAt?.toISOString() ?? "",
          },
          audit: {
            id: outcome.audit.id,
            action: outcome.audit.action,
            matchedBy: outcome.audit.matchedBy,
            matchedAt: outcome.audit.matchedAt.toISOString(),
            ...auditMeta,
          },
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (data.action === "unmatch") {
      const outcome = await withDatabaseReady(() =>
        unmatchTransaction({
          transactionId,
          matchedBy,
          auditReason: data.auditReason,
          matchedAt,
          actorId,
          ip,
        })
      );
      return Response.json(
        {
          ok: true,
          message: `Reversed match for ${outcome.transaction.mpesaReceiptNumber} — logged in the reconciliation audit trail.`,
          transaction: transactionDto(outcome.transaction),
          invoice: outcome.invoice
            ? {
                id: outcome.invoice.id,
                reference: outcome.invoice.reference,
                status: outcome.invoice.status,
              }
            : null,
          audit: {
            id: outcome.audit.id,
            action: outcome.audit.action,
            matchedBy: outcome.audit.matchedBy,
            matchedAt: outcome.audit.matchedAt.toISOString(),
            auditReason: outcome.audit.auditReason,
            ...auditMeta,
          },
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const outcome = await withDatabaseReady(() =>
      ignoreTransaction({
        transactionId,
        matchedBy,
        reconciliationNote: data.reconciliationNote,
        matchedAt,
        actorId,
        ip,
      })
    );
    return Response.json(
      {
        ok: true,
        message: `Transaction ${outcome.transaction.mpesaReceiptNumber} ignored.`,
        transaction: transactionDto(outcome.transaction),
        audit: {
          id: outcome.audit.id,
          action: outcome.audit.action,
          matchedBy: outcome.audit.matchedBy,
          matchedAt: outcome.audit.matchedAt.toISOString(),
          ...auditMeta,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    if (error instanceof PlatformBillingError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    console.error(
      "[POST /api/admin/payments/reconciliation/:id] Error:",
      maskPii(error instanceof Error ? error.message : String(error))
    );
    return Response.json(
      { error: "Failed to reconcile the transaction", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
