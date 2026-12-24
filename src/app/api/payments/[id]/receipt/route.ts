import { maskPii } from "@/lib/platform-billing-security";
import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext, requireRoles } from "@/lib/rbac";
import { requirePlatformOwner } from "@/lib/tenant-guard";
import { getPaymentStatus, getPlatformReceipt } from "@/lib/platform-billing";
import { applyBillingRateLimit } from "@/lib/platform-billing-rate-limit";
import { clientIpFromRequest } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * GET /api/payments/:reference/receipt — receipt DTO for a PAID platform
 * invoice (the printable view is `/print/platform-receipt/:reference`).
 * Agency-scoped exactly like the status endpoint: another agency's
 * reference is a 404, an unpaid invoice is a 409.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await resolveActorContext(request);
    const roleErr = requireRoles(actor, ["admin"], "view a payment receipt");
    if (roleErr) return roleErr;
    const limited = applyBillingRateLimit({
      bucket: "platform-receipt",
      ip: clientIpFromRequest(request),
      scope: actor.agencyId,
      limit: 90,
    });
    if (limited) return limited;

    const { id } = await params;
    const reference = decodeURIComponent(id ?? "").trim();
    const isOwner = (await requirePlatformOwner(actor)) === null;
    const scope = isOwner ? null : actor.agencyId;

    const resolved = await withDatabaseReady(() => getPaymentStatus(reference, scope));
    if (!resolved) {
      return Response.json(
        { error: "Payment not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (resolved.invoice.status !== "PAID") {
      return Response.json(
        {
          error: "A receipt is only available once the invoice is paid.",
          code: "RECEIPT_NOT_AVAILABLE",
          status: resolved.intent.status,
          invoiceStatus: resolved.invoice.status,
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    const receipt = await withDatabaseReady(() => getPlatformReceipt(reference, scope));
    if (!receipt) {
      return Response.json(
        { error: "Receipt not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    return Response.json(
      { ok: true, receipt },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/payments/:reference/receipt] Error:", maskPii(error instanceof Error ? error.message : String(error)));
    return Response.json(
      { error: "Failed to load the receipt", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
