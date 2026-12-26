import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { corsHeaders, preflight, publicJson } from "@/lib/marketplace/cors";
import { parseListingFilters } from "@/lib/marketplace/filters";
import { listPublicListings } from "@/lib/marketplace/server";
import { ELDORET_AREAS, FEED_UNIT_TYPES, UNIT_TYPE_LABELS } from "@/lib/marketplace/constants";
import { FEED_FILTER_CATEGORIES, UNIT_CATEGORIES, UNIT_CATEGORY_LABELS } from "@/lib/marketplace/unit-categories";

export const dynamic = "force-dynamic";

const METHODS = "GET, OPTIONS";

export async function OPTIONS(request: NextRequest) {
  return preflight(request, METHODS);
}

/**
 * GET /api/public/listings?type=1br&area=Langas,Kapsoya&max_rent=12000&code=ANR-ELD-001
 * GET /api/public/listings?agent=ambuanestrealty   (one agent's verified feed)
 *
 * Public, CORS-locked to www/portal.ambuanestrealty.co.ke, rate limited.
 * Only `live` listings from `verified` agents are ever returned.
 */
export async function GET(request: NextRequest) {
  const limit = checkRateLimit({ key: "public-listings", limit: 120, windowMs: 60_000, identity: clientIpFromRequest(request) });
  if (!limit.ok) {
    return new Response(JSON.stringify({ error: "Too many requests", code: "RATE_LIMITED" }), {
      status: 429,
      headers: { ...corsHeaders(request, METHODS), "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)), "Content-Type": "application/json" },
    });
  }
  return withDatabaseReady(async () => {
    const filters = parseListingFilters(request.nextUrl.searchParams);
    const { items, total } = await listPublicListings(filters);
    return publicJson(
      request,
      {
        items,
        total,
        filters: { unitType: filters.unitType, unitCategory: filters.unitCategory, areas: filters.areas, maxRentKes: filters.maxRentKes, code: filters.code, listingRef: filters.listingRef, agent: filters.agent, availability: filters.availability, managedBy: filters.managedBy, freshOnly: filters.freshOnly, sort: filters.sort },
        page: { limit: filters.limit, offset: filters.offset, hasMore: filters.offset + items.length < total },
        meta: {
          areas: ELDORET_AREAS,
          unitTypes: FEED_UNIT_TYPES.map((value) => ({ value, label: UNIT_TYPE_LABELS[value] })),
          unitCategories: UNIT_CATEGORIES.map((value) => ({ value, label: UNIT_CATEGORY_LABELS[value] })),
          // Exact /houses chip set: All, Bedsitter, 1–5 Bedroom, Own Compound,
          // Commercial Shop. Single rooms are deliberately absent.
          feedCategories: FEED_FILTER_CATEGORIES.map((value) => ({ value, label: UNIT_CATEGORY_LABELS[value] })),
        },
      },
      { methods: METHODS, cacheSeconds: 30 }
    );
  });
}
