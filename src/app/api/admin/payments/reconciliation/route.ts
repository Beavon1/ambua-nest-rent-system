import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext } from "@/lib/rbac";
import { requirePlatformOwner } from "@/lib/tenant-guard";
import { listReconciliationQueue } from "@/lib/platform-billing";
import { applyBillingRateLimit } from "@/lib/platform-billing-rate-limit";
import { clientIpFromRequest } from "@/lib/rate-limit";
import { maskPii } from "@/lib/platform-billing-security";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/payments/reconciliation?status=UNMATCHED|MATCHED|IGNORED
 * Platform-owner reconciliation queue for Till 9597373 receipts: unmatched
 * C2B money first, each row with candidate open invoices to match against.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const denied = await requirePlatformOwner(actor);
    if (denied) return denied;
    const limited = applyBillingRateLimit({
      bucket: "platform-reconciliation-read",
      ip: clientIpFromRequest(request),
      scope: actor.sessionId,
      limit: 120,
    });
    if (limited) return limited;

    const status = request.nextUrl.searchParams.get("status") ?? "UNMATCHED";
    const queue = await withDatabaseReady(() =>
      listReconciliationQueue({ status })
    );

    return Response.json(
      {
        transactions: queue.rows.map((row) => ({
          ...row.transaction,
          transTime: row.transaction.transTime?.toISOString() ?? "",
          reconciledAt: row.transaction.reconciledAt?.toISOString() ?? "",
          createdAt: row.transaction.createdAt.toISOString(),
          updatedAt: row.transaction.updatedAt.toISOString(),
          agencyName: row.agencyName,
          candidateInvoices: row.candidateInvoices,
        })),
        unmatchedCount: queue.unmatchedCount,
        matchedCount: queue.matchedCount,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error(
      "[GET /api/admin/payments/reconciliation] Error:",
      maskPii(error instanceof Error ? error.message : String(error))
    );
    return Response.json(
      { error: "Failed to load the reconciliation queue", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
