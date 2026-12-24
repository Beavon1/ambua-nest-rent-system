import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext } from "@/lib/rbac";
import { requirePlatformOwner } from "@/lib/tenant-guard";
import { listReconciliationAuditLog } from "@/lib/platform-billing";
import { applyBillingRateLimit } from "@/lib/platform-billing-rate-limit";
import { clientIpFromRequest } from "@/lib/rate-limit";
import { maskPii } from "@/lib/platform-billing-security";

export const dynamic = "force-dynamic";

/** GET /api/admin/payments/reconciliation/audit — immutable action ledger. */
export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const denied = await requirePlatformOwner(actor);
    if (denied) return denied;
    const limited = applyBillingRateLimit({
      bucket: "platform-reconciliation-audit",
      ip: clientIpFromRequest(request),
      scope: actor.sessionId,
      limit: 120,
    });
    if (limited) return limited;
    const limit = Number(request.nextUrl.searchParams.get("limit") ?? 50);
    const rows = await withDatabaseReady(() =>
      listReconciliationAuditLog(Number.isFinite(limit) ? limit : 50)
    );
    return Response.json(
      {
        entries: rows.map((row) => ({
          ...row,
          matchedAt: row.matchedAt.toISOString(),
          createdAt: row.createdAt.toISOString(),
          timestamp: row.timestamp.toISOString(),
        })),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error(
      "[GET /api/admin/payments/reconciliation/audit] Error:",
      maskPii(error instanceof Error ? error.message : String(error))
    );
    return Response.json(
      { error: "Failed to load the reconciliation audit trail", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
