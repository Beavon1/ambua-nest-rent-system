import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { parseListingFilters } from "@/lib/marketplace/filters";
import { isPlatformOwnerActor, listScoutDiscoverListings, resolveMarketplaceActor } from "@/lib/marketplace/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/marketplace/discover — VERIFIED_SCOUTS + PUBLIC live listings for
 * authenticated verified scouts (and the platform admin). Owner/landlord
 * contact numbers are always redacted; PRIVATE listings never appear.
 * Supports `?freshOnly=1`, `?sort=freshness`, `?category=STUDIO`, type/area/
 * budget filters via the shared listing-filter parser.
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin", "scout_only"], "view the scout discover feed");
    if (denied) return denied;

    const isAdmin = await isPlatformOwnerActor(actor);
    const resolved = await resolveMarketplaceActor(actor);
    const isVerifiedScout = resolved.agent != null && resolved.agent.verificationStatus === "verified";
    if (!isAdmin && !isVerifiedScout) {
      return Response.json(
        { error: "Forbidden: only verified scouts and admins can view shared listings.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const identity = resolved.agent?.id || actor.userId || clientIpFromRequest(request);
    const limit = checkRateLimit({ key: "scout-discover", limit: 180, windowMs: 60_000, identity });
    if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

    const filters = parseListingFilters(request.nextUrl.searchParams);
    const { items, total } = await listScoutDiscoverListings(filters);
    return Response.json(
      {
        listings: items,
        total,
        filters: {
          unitType: filters.unitType,
          unitCategory: filters.unitCategory,
          areas: filters.areas,
          maxRentKes: filters.maxRentKes,
          freshOnly: filters.freshOnly,
          sort: filters.sort,
          availability: filters.availability,
        },
        page: { limit: filters.limit, offset: filters.offset, hasMore: filters.offset + items.length < total },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
