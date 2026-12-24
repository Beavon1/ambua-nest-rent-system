import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext } from "@/lib/rbac";
import { requirePlatformOwner } from "@/lib/tenant-guard";
import {
  PlatformBillingError,
  ignoreTransaction,
  manualMatchTransaction,
} from "@/lib/platform-billing";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/payments/reconciliation/:transactionId
 *   { action: "match", invoiceId, note? }  — settle the named invoice with
 *                                             this receipt (plan activates).
 *   { action: "ignore", note? }            — park as not platform income.
 * Platform owner only. Both actions are one-shot: a reconciled transaction
 * can never be re-matched (409), so the queue cannot double-credit.
 */
const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("match"),
    invoiceId: z.string().trim().min(1, "Choose the invoice to settle"),
    note: z.string().trim().max(500).optional().default(""),
  }),
  z.object({
    action: z.literal("ignore"),
    note: z.string().trim().max(500).optional().default(""),
  }),
]);

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await resolveActorContext(request);
    const denied = await requirePlatformOwner(actor);
    if (denied) return denied;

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

    const actorName = actor.actorName || "Platform owner";
    const data = parsed.data;
    if (data.action === "match") {
      const outcome = await withDatabaseReady(() =>
        manualMatchTransaction({
          transactionId,
          invoiceId: data.invoiceId,
          actorName,
          note: data.note,
        })
      );
      return Response.json(
        {
          ok: true,
          message: `Invoice ${outcome.invoice.reference} marked PAID — receipt ${outcome.invoice.receiptNumber}.`,
          transaction: {
            ...outcome.transaction,
            transTime: outcome.transaction.transTime?.toISOString() ?? "",
            reconciledAt: outcome.transaction.reconciledAt?.toISOString() ?? "",
            createdAt: outcome.transaction.createdAt.toISOString(),
            updatedAt: outcome.transaction.updatedAt.toISOString(),
          },
          invoice: {
            id: outcome.invoice.id,
            reference: outcome.invoice.reference,
            status: outcome.invoice.status,
            receiptNumber: outcome.invoice.receiptNumber,
            paidAt: outcome.invoice.paidAt?.toISOString() ?? "",
          },
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const transaction = await withDatabaseReady(() =>
      ignoreTransaction({ transactionId, actorName, note: parsed.data.note })
    );
    return Response.json(
      {
        ok: true,
        message: `Transaction ${transaction.mpesaReceiptNumber} ignored.`,
        transaction: {
          ...transaction,
          transTime: transaction.transTime?.toISOString() ?? "",
          reconciledAt: transaction.reconciledAt?.toISOString() ?? "",
          createdAt: transaction.createdAt.toISOString(),
          updatedAt: transaction.updatedAt.toISOString(),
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
    console.error("[POST /api/admin/payments/reconciliation/:id] Error:", error);
    return Response.json(
      { error: "Failed to reconcile the transaction", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
