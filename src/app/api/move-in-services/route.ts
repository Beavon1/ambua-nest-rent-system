import { NextRequest } from "next/server";
import { and, asc, eq, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { moveInServices } from "@/db/schema";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { corsHeaders, preflight, publicJson } from "@/lib/marketplace/cors";
import { canonicalArea } from "@/lib/marketplace/constants";
import {
  MOVE_IN_CATEGORIES,
  MOVE_IN_CATEGORY_LABELS,
  normalizeMoveInCategory,
} from "@/lib/marketplace/move-in-services";

export const dynamic = "force-dynamic";

const METHODS = "GET, OPTIONS";

export async function OPTIONS(request: NextRequest) {
  return preflight(request, METHODS);
}

/**
 * GET /api/move-in-services?category=MOVERS&estate=Langas
 * Public verified directory (v1: no commission/referral tracking). Only
 * active + verified providers are returned; business phone numbers are
 * published intentionally so tenants can contact providers directly.
 */
export async function GET(request: NextRequest) {
  const limit = checkRateLimit({ key: "move-in-services", limit: 120, windowMs: 60_000, identity: clientIpFromRequest(request) });
  if (!limit.ok) {
    return new Response(JSON.stringify({ error: "Too many requests", code: "RATE_LIMITED" }), {
      status: 429,
      headers: { ...corsHeaders(request, METHODS), "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)), "Content-Type": "application/json" },
    });
  }

  return withDatabaseReady(async () => {
    const params = request.nextUrl.searchParams;
    const categoryParam = (params.get("category") ?? "").trim();
    const category = categoryParam ? normalizeMoveInCategory(categoryParam) : "";
    if (categoryParam && !category) {
      return publicJson(request, { services: [], categories: [] }, { methods: METHODS, cacheSeconds: 30 });
    }
    const estateRaw = (params.get("estate") ?? params.get("area") ?? "").trim().slice(0, 40);
    const estate = estateRaw ? canonicalArea(estateRaw) || estateRaw : "";

    const conditions = [eq(moveInServices.active, true), eq(moveInServices.verified, true)];
    if (category) conditions.push(eq(moveInServices.category, category));
    if (estate) conditions.push(sql`lower(${moveInServices.areaCoverage}) LIKE ${`%${estate.toLowerCase()}%`}`);

    const rows = await db
      .select()
      .from(moveInServices)
      .where(and(...conditions))
      .orderBy(asc(moveInServices.category), asc(moveInServices.name))
      .limit(200);

    return publicJson(
      request,
      {
        services: rows,
        categories: MOVE_IN_CATEGORIES.map((value) => ({ value, label: MOVE_IN_CATEGORY_LABELS[value] })),
      },
      { methods: METHODS, cacheSeconds: 30 }
    );
  });
}
