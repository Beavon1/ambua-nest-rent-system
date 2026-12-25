import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { preflight, publicJson } from "@/lib/marketplace/cors";
import { isListingCode } from "@/lib/marketplace/constants";
import { bumpListingViews, getPublicListingByCode } from "@/lib/marketplace/server";

export const dynamic = "force-dynamic";

const METHODS = "GET, OPTIONS";

export async function OPTIONS(request: NextRequest) {
  return preflight(request, METHODS);
}

/** GET /api/public/listings/ANR-ELD-001 — one listing (taken ones included, so the status is visible). */
export async function GET(request: NextRequest, context: { params: Promise<{ code: string }> }) {
  const limit = checkRateLimit({ key: "public-listing", limit: 120, windowMs: 60_000, identity: clientIpFromRequest(request) });
  if (!limit.ok) return publicJson(request, { error: "Too many requests", code: "RATE_LIMITED" }, { status: 429, methods: METHODS });

  const { code: rawCode } = await context.params;
  const code = decodeURIComponent(rawCode ?? "").trim().toUpperCase();
  if (!isListingCode(code)) return publicJson(request, { error: "Invalid listing code" }, { status: 400, methods: METHODS });

  return withDatabaseReady(async () => {
    const listing = await getPublicListingByCode(code);
    if (!listing) return publicJson(request, { error: "Listing not found" }, { status: 404, methods: METHODS });
    if (request.nextUrl.searchParams.get("view") === "1") {
      await bumpListingViews(code).catch(() => undefined);
    }
    return publicJson(request, { listing }, { methods: METHODS, cacheSeconds: 15 });
  });
}
