import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { isListingCode } from "@/lib/marketplace/constants";
import { getScoutDiscoverListingByCode, isPlatformOwnerActor, resolveMarketplaceActor } from "@/lib/marketplace/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/marketplace/discover/[code] — one scout-shared or public live
 * listing with contacts redacted. PRIVATE listings and non-live listings
 * answer 404 to everyone but their owner (via the own-listings routes).
 */
export async function GET(request: NextRequest, context: { params: Promise<{ code: string }> }) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin", "scout_only"], "view a shared listing");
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
    const limit = checkRateLimit({ key: "scout-discover-detail", limit: 180, windowMs: 60_000, identity });
    if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

    const { code: rawCode } = await context.params;
    const code = decodeURIComponent(rawCode ?? "").trim().toUpperCase();
    if (!isListingCode(code)) {
      return Response.json({ error: "Invalid listing code", code: "LISTING_CODE_INVALID" }, { status: 400 });
    }

    const listing = await getScoutDiscoverListingByCode(code);
    if (!listing) return Response.json({ error: "Listing not found", code: "NOT_FOUND" }, { status: 404 });
    return Response.json({ listing }, { headers: { "Cache-Control": "no-store" } });
  });
}
