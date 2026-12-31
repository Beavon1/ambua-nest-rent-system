import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { preflight, publicJson } from "@/lib/marketplace/cors";
import { isListingCode } from "@/lib/marketplace/constants";
import {
  bumpPublicViewCount,
  deriveVisitorKey,
  isBotVisitor,
} from "@/lib/marketplace/server";

export const dynamic = "force-dynamic";

const METHODS = "POST, OPTIONS";

export async function OPTIONS(request: NextRequest) {
  return preflight(request, METHODS);
}

/**
 * POST /api/public/listings/:code/view — atomically bump the public
 * TikTok-style view counter with 60-minute per-visitor deduplication and
 * basic bot/crawler filtering.
 *
 * The response always returns `{ ok: true }` whether the counter actually
 * incremented or was deduplicated, so the UI never has to care about the
 * difference. The client just fires one request per detail-page load.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ code: string }> }) {
  const limit = checkRateLimit({
    key: "public-view",
    limit: 300,
    windowMs: 60_000,
    identity: clientIpFromRequest(request),
  });
  if (!limit.ok) {
    return publicJson(request, { error: "Too many requests", code: "RATE_LIMITED" }, { status: 429, methods: METHODS });
  }

  const { code: rawCode } = await context.params;
  const code = decodeURIComponent(rawCode ?? "").trim().toUpperCase();
  if (!isListingCode(code)) {
    return publicJson(request, { error: "Invalid listing code" }, { status: 400, methods: METHODS });
  }

  const ctx = {
    userAgent: request.headers.get("user-agent"),
    ipAddress: clientIpFromRequest(request),
  };

  // Bots / crawlers are silently filtered; never increment their counts.
  if (isBotVisitor(ctx)) {
    return publicJson(request, { ok: true, bumped: false }, { methods: METHODS, cacheSeconds: 0 });
  }

  const visitorKey = deriveVisitorKey(ctx);

  return withDatabaseReady(async () => {
    const bumped = await bumpPublicViewCount(code, visitorKey).catch((err) => {
      console.error("[public-view] bump failed", err);
      return false;
    });
    return publicJson(request, { ok: true, bumped }, { methods: METHODS, cacheSeconds: 0 });
  });
}
