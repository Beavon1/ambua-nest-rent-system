import { maskPii } from "@/lib/platform-billing-security";
import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext, requireRoles } from "@/lib/rbac";
import { requirePlatformOwner } from "@/lib/tenant-guard";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import {
  getPaymentStatus,
  platformBillingPublicConfig,
} from "@/lib/platform-billing";

export const dynamic = "force-dynamic";

/**
 * GET /api/payments/:reference/status — safe polling for the checkout modal.
 *
 * `:reference` is the payment-intent reference (the checkout id and the
 * invoice reference are also accepted and resolve to the latest intent).
 * Agency admins only ever see their own agency's intents — another agency's
 * reference answers 404, never a cross-agency leak. The platform owner may
 * poll any reference (support). A stale PENDING STK intent is lazily
 * EXPIRED and, when Daraja is configured, lazily re-queried — so polling is
 * also the recovery path when a callback was missed.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await resolveActorContext(request);
    const roleErr = requireRoles(actor, ["admin"], "check a payment status");
    if (roleErr) return roleErr;

    const limit = checkRateLimit({
      key: "platform-pay-status",
      identity: `${actor.agencyId}:${clientIpFromRequest(request)}`,
      limit: 90,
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
      getPaymentStatus(reference, isOwner ? null : actor.agencyId)
    );
    if (!resolved) {
      return Response.json(
        { error: "Payment not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { intent, invoice } = resolved;
    const config = platformBillingPublicConfig();
    return Response.json(
      {
        ok: true,
        reference: intent.reference,
        status: intent.status,
        method: intent.method,
        amount: intent.amount,
        currency: intent.currency,
        checkoutRequestId: intent.checkoutRequestId,
        // The M-Pesa receipt is only meaningful (and only shown) once paid.
        mpesaReceiptNumber: intent.status === "PAID" ? intent.mpesaReceiptNumber : "",
        resultDesc: intent.resultDesc,
        expiresAt: intent.expiresAt?.toISOString() ?? "",
        paidAt: intent.paidAt?.toISOString() ?? "",
        till: config.till,
        tillOwner: config.tillOwner,
        stkConfigured: config.configured,
        pollAfterMs: 3000,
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
    console.error("[GET /api/payments/:reference/status] Error:", maskPii(error instanceof Error ? error.message : String(error)));
    return Response.json(
      { error: "Failed to check the payment status", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
