import { withDatabaseReady } from "@/db/bootstrap";
import { resolvePortalLink } from "@/lib/portal-link-server";
import {
  collectPlotSubmissions,
  landlordQueue,
  photosOf,
} from "@/lib/portal-submissions-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/portal/[token]/submissions — the caretaker's own submissions plus, for
 * a landlord link, the approval queue scoped to that link's plots.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLink(token);
    if (!resolved.ok) {
      return Response.json(
        { error: resolved.error, code: resolved.code },
        { status: resolved.status, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { link, role, plotIds } = resolved.value;
    const scopedPlots =
      role === "caretaker" && link.plotId ? [link.plotId] : plotIds;
    const entries = await collectPlotSubmissions(link.agencyId, scopedPlots);

    return Response.json(
      {
        role,
        submissions:
          role === "caretaker"
            ? entries.map((entry) => ({ ...entry, photos: photosOf(entry) }))
            : entries.map((entry) => ({ ...entry, photos: photosOf(entry) })),
        approvals: role === "landlord" ? landlordQueue(entries) : [],
        counts: {
          total: entries.length,
          awaitingLandlord: landlordQueue(entries).length,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
