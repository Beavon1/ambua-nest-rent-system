import { maskPii } from "@/lib/platform-billing-security";
import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext, requireRoles } from "@/lib/rbac";
import { requirePlatformOwner } from "@/lib/tenant-guard";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import {
  platformBillingPublicConfig,
  requeryPlatformStkStatus,
} from "@/lib/platform-billing";

export const dynamic = "force-dynamic";

/**
 * POST /api/payments/:reference/requery — server-side "Check Status / Re-query"
 * for the agency checkout modal.
 *
 * The client cannot pass a status or a receipt: the server resolves the intent
 * (404 for another agency's reference), sweeps expiry/timeout, and asks Daraja
 * `stkpushquery` when a checkout id exists. Strictly rate limited per agency +
 * IP (12 requests/minute) so the modal button cannot hammer Safaricom.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await resolveActorContext(request);
    const roleErr = requireRoles(actor, ["admin"], "re-query an M-Pesa payment");
    if (roleErr) return roleErr;

    const limit = checkRateLimit({
      key: "platform-pay-requery",
      identity: `${actor.agencyId}:${clientIpFromRequest(request)}`,
      limit: 12,
      windowMs: 60 * 1000,
    });
    if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

    const { id } = await params;
    const reference = decodeURIComponent(id ?? "").trim();
    if (!reference) {
      return Response.json(
        { error: "Payment reference is required.", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const isOwner = (await requirePlatformOwner(actor)) === null;
    const resolved = await withDatabaseReady(() =>
      requeryPlatformStkStatus(reference, isOwner ? null : actor.agencyId)
    );
    if (!resolved) {
      return Response.json(
        { error: "Payment not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { intent, invoice, requeried, skipReason } = resolved;
    const config = platformBillingPublicConfig();
    return Response.json(
      {
        ok: true,
        requeried,
        skipReason,
        reference: intent.reference,
        status: intent.status,
        method: intent.method,
        amount: intent.amount,
        currency: intent.currency,
        checkoutRequestId: intent.checkoutRequestId,
        mpesaReceiptNumber: intent.status === "PAID" ? intent.mpesaReceiptNumber : "",
        resultDesc: intent.resultDesc,
        expiresAt: intent.expiresAt?.toISOString() ?? "",
        timedOutAt: intent.timedOutAt?.toISOString() ?? "",
        lastQueriedAt: intent.lastQueriedAt?.toISOString() ?? "",
        paidAt: intent.paidAt?.toISOString() ?? "",
        till: config.till,
        tillOwner: config.tillOwner,
        stkConfigured: config.configured,
        invoice: {
          id: invoice.id,
          reference: invoice.reference,
          kind: invoice.kind,
          description: invoice.description,
          amount: invoice.amount,
          status: invoice.status,
          receiptNumber: invoice.receiptNumber,
          paidAt: invoice.paidAt?.toISOString() ?? "",
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[POST /api/payments/:reference/requery] Error:", maskPii(error instanceof Error ? error.message : String(error)));
    return Response.json(
      { error: "Failed to re-query the M-Pesa payment status", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
