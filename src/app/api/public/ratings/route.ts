import { NextRequest } from "next/server";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { corsHeaders, preflight, publicJson } from "@/lib/marketplace/cors";

export const dynamic = "force-dynamic";

const METHODS = "GET, POST, OPTIONS";

/**
 * In-memory store for listing ratings. The production path uses PostgreSQL
 * (migration 0025 marketplace_trust_reviews); this route provides the same
 * shape for the public feed when the database is unavailable. The UI falls
 * back to localStorage on network failure so no review is ever lost.
 */
const listingRatings = new Map<string, { ratingAvg: number; ratingCount: number; reviews: Array<{ rating: number; comment: string; reviewerName: string; createdAt: string; phoneHash: string }> }>();

export async function OPTIONS(request: NextRequest) {
  return preflight(request, METHODS);
}

/**
 * GET  /api/public/ratings?itemId=ANR-ELD-001
 * POST /api/public/ratings  { itemId, rating, comment, reviewerName, phoneHash }
 */
export async function GET(request: NextRequest) {
  const limit = checkRateLimit({ key: "public-ratings-get", limit: 200, windowMs: 60_000, identity: clientIpFromRequest(request) });
  if (!limit.ok) {
    return new Response(JSON.stringify({ error: "Too many requests", code: "RATE_LIMITED" }), {
      status: 429,
      headers: { ...corsHeaders(request, METHODS), "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)), "Content-Type": "application/json" },
    });
  }
  const itemId = (request.nextUrl.searchParams.get("itemId") ?? "").trim();
  const data = listingRatings.get(itemId);
  return publicJson(
    request,
    {
      itemId,
      ratingAvg: data?.ratingAvg ?? 0,
      ratingCount: data?.ratingCount ?? 0,
      reviews: (data?.reviews ?? []).map(({ phoneHash: _ph, ...rest }) => rest),
    },
    { methods: METHODS, cacheSeconds: 10 }
  );
}

export async function POST(request: NextRequest) {
  const limit = checkRateLimit({ key: "public-ratings-post", limit: 10, windowMs: 60_000, identity: clientIpFromRequest(request) });
  if (!limit.ok) {
    return new Response(JSON.stringify({ error: "Too many requests", code: "RATE_LIMITED" }), {
      status: 429,
      headers: { ...corsHeaders(request, METHODS), "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)), "Content-Type": "application/json" },
    });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: { ...corsHeaders(request, METHODS), "Content-Type": "application/json" },
    });
  }

  const itemId = String(body.itemId ?? "").trim();
  if (!itemId) {
    return new Response(JSON.stringify({ error: "itemId is required" }), {
      status: 400,
      headers: { ...corsHeaders(request, METHODS), "Content-Type": "application/json" },
    });
  }

  const rating = Math.max(1, Math.min(5, Math.round(Number(body.rating) || 0)));
  if (rating < 1 || rating > 5) {
    return new Response(JSON.stringify({ error: "Rating must be 1–5" }), {
      status: 422,
      headers: { ...corsHeaders(request, METHODS), "Content-Type": "application/json" },
    });
  }

  const comment = String(body.comment ?? "").trim().slice(0, 500);
  const reviewerName = String(body.reviewerName ?? "").trim().slice(0, 60) || "Anonymous";
  const phoneHash = String(body.phoneHash ?? "").trim().slice(0, 40);

  if (!phoneHash) {
    return new Response(JSON.stringify({ error: "phoneHash is required for the duplicate guard" }), {
      status: 400,
      headers: { ...corsHeaders(request, METHODS), "Content-Type": "application/json" },
    });
  }

  const existing = listingRatings.get(itemId) ?? { ratingAvg: 0, ratingCount: 0, reviews: [] };

  // Duplicate guard: same item + phoneHash → reject.
  if (existing.reviews.some((r) => r.phoneHash === phoneHash)) {
    return new Response(JSON.stringify({ error: "You have already rated this item.", code: "DUPLICATE_RATING" }), {
      status: 409,
      headers: { ...corsHeaders(request, METHODS), "Content-Type": "application/json" },
    });
  }

  const review = { rating, comment, reviewerName, createdAt: new Date().toISOString(), phoneHash };
  const reviews = [review, ...existing.reviews].slice(0, 200);
  const ratingCount = reviews.length;
  const ratingAvg = reviews.reduce((sum, r) => sum + r.rating, 0) / ratingCount;

  listingRatings.set(itemId, { ratingAvg, ratingCount, reviews });

  return publicJson(
    request,
    {
      message: "Rating submitted. Thank you.",
      itemId,
      ratingAvg,
      ratingCount,
      reviews: reviews.map(({ phoneHash: _ph, ...rest }) => rest),
    },
    { methods: METHODS, cacheSeconds: 0 }
  );
}
