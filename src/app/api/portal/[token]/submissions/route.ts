import { withDatabaseReady } from "@/db/bootstrap";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import {
  collectPlotSubmissions,
  landlordQueue,
  photosOf,
} from "@/lib/portal-submissions-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/portal/[token]/submissions — scoped submissions per portal role:
 *   • caretaker → plot submissions WITHOUT rent/remittance money rows
 *   • tenant    → ONLY their own maintenance tickets and payment references
 *   • landlord  → plot submissions plus approval queue
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;

    const { link, role, plotIds, tenantId } = resolved.value;
    const scopedPlots =
      role === "caretaker" && link.plotId ? [link.plotId] : plotIds;
    const entries = await collectPlotSubmissions(link.agencyId, scopedPlots, 60, {
      includeRemittances: role === "landlord",
      tenantId: role === "tenant" ? tenantId : undefined,
    });

    const queue = role === "landlord" ? landlordQueue(entries) : [];

    return Response.json(
      {
        role,
        submissions: entries.map((entry) => ({ ...entry, photos: photosOf(entry) })),
        approvals: queue,
        counts: {
          total: entries.length,
          awaitingLandlord: queue.length,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
