import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext } from "@/lib/rbac";
import { requirePlatformOwner } from "@/lib/tenant-guard";
import { listReconciliationAuditLog } from "@/lib/platform-billing";

export const dynamic = "force-dynamic";

/** GET /api/admin/payments/reconciliation/audit — immutable action ledger. */
export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const denied = await requirePlatformOwner(actor);
    if (denied) return denied;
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
        })),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/admin/payments/reconciliation/audit] Error:", error);
    return Response.json(
      { error: "Failed to load the reconciliation audit trail", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
