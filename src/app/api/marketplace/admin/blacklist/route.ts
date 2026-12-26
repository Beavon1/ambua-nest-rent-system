import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { internalError } from "@/lib/marketplace/admin-errors";
import { listBlacklistForAdmin } from "@/lib/marketplace/trust-server";
import { BLACKLIST_STATUSES, shortHash } from "@/lib/marketplace/trust";

export const dynamic = "force-dynamic";

/**
 * GET /api/marketplace/admin/blacklist?status=PENDING_REVIEW|ACTIVE|DISPUTED|CLEARED|all
 * Platform-owner only. Full evidence (notes, incident refs, reporter) is shown here
 * and nowhere public.
 */
export async function GET(request: NextRequest) {
  try {
    return await withDatabaseReady(async () => {
      const { denied } = await requireMarketplaceAdmin(request);
      if (denied) return denied;
      const raw = (request.nextUrl.searchParams.get("status") ?? "all").trim().toUpperCase();
      const status = raw === "ALL" || (BLACKLIST_STATUSES as readonly string[]).includes(raw) ? raw : "all";
      const rows = await listBlacklistForAdmin(status, 300);
      return Response.json({
        flags: rows.map(({ flag, reporterName, reporterAgency }) => ({
          id: flag.id,
          phone: flag.phoneNormalized,
          phoneRef: shortHash(flag.phoneHash),
          reason: flag.reason,
          notes: flag.notes,
          incidentRef: flag.incidentRef,
          status: flag.status,
          reportedByScoutId: flag.reportedByScoutId,
          reporterName: reporterName ?? "",
          reporterAgency: reporterAgency ?? "",
          createdAt: flag.createdAt,
          resolvedAt: flag.resolvedAt,
        })),
      });
    });
  } catch (error) {
    return internalError(error);
  }
}
