/**
 * CORS for the public marketplace APIs.
 *
 * Only the marketing site and the portal may call these endpoints from a
 * browser. Any other origin gets a response WITHOUT `Access-Control-Allow-
 * Origin`, which the browser then blocks. Server-to-server callers (no Origin
 * header) are unaffected — these are public read endpoints and the real
 * protection is rate limiting + the fact that nothing private is exposed.
 */
import { PORTAL_SITE_URL, PUBLIC_SITE_URL } from "./constants";

const DEFAULT_ALLOWED = [PUBLIC_SITE_URL, PORTAL_SITE_URL, "https://ambuanestrealty.co.ke"];

export function allowedPublicOrigins(): string[] {
  const extra = (process.env.PUBLIC_API_EXTRA_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  const dev = process.env.NODE_ENV !== "production" ? ["http://localhost:3000", "http://127.0.0.1:3000"] : [];
  return [...new Set([...DEFAULT_ALLOWED, ...extra, ...dev])];
}

export function isAllowedOrigin(origin: string | null | undefined, allowed = allowedPublicOrigins()): boolean {
  if (!origin) return false;
  const normalized = origin.trim().replace(/\/+$/, "");
  if (allowed.includes(normalized)) return true;
  // Arena / preview sandboxes (never in production builds).
  if (process.env.NODE_ENV !== "production" && /^https:\/\/\d+-[a-z0-9-]+\.e2b\.app$/i.test(normalized)) return true;
  return false;
}

export function corsHeaders(request: { headers: { get(name: string): string | null } }, methods = "GET, OPTIONS"): Record<string, string> {
  const origin = request.headers.get("origin");
  const headers: Record<string, string> = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Content-Type, Accept, Idempotency-Key, Authorization",
    "Access-Control-Max-Age": "600",
  };
  if (isAllowedOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin!.trim().replace(/\/+$/, "");
  }
  return headers;
}

export function preflight(request: { headers: { get(name: string): string | null } }, methods: string): Response {
  const origin = request.headers.get("origin");
  if (origin && !isAllowedOrigin(origin)) {
    return new Response(null, { status: 403, headers: { Vary: "Origin" } });
  }
  return new Response(null, { status: 204, headers: corsHeaders(request, methods) });
}

export function publicJson(
  request: { headers: { get(name: string): string | null } },
  body: unknown,
  init: { status?: number; methods?: string; cacheSeconds?: number } = {}
): Response {
  const headers: Record<string, string> = {
    ...corsHeaders(request, init.methods ?? "GET, OPTIONS"),
    "Content-Type": "application/json; charset=utf-8",
  };
  headers["Cache-Control"] =
    init.cacheSeconds && init.cacheSeconds > 0
      ? `public, max-age=0, s-maxage=${init.cacheSeconds}, stale-while-revalidate=${init.cacheSeconds * 4}`
      : "no-store";
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers });
}
