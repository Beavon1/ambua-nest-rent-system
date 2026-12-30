import { NextResponse, type NextRequest } from "next/server";
import {
  corsHeadersForOrigin,
  edgeIpAllowed,
  isAllowedOrigin as isEdgeAllowedOrigin,
  isBillingKillSwitch,
} from "@/lib/platform-billing-edge-security";
import {
  corsHeaders as publicApiCorsHeaders,
  isAllowedOrigin as isPublicApiOriginAllowed,
} from "@/lib/marketplace/cors";

/**
 * Edge gate.
 *
 * Jobs, all cheap and fail-closed where security is involved:
 *
 *  1. TRANSPORT / CORS — HSTS, nosniff, Referrer-Policy, CSP with
 *     `frame-ancestors 'none'` on every response (including redirects and
 *     preflights); browser Origin locked to
 *     `https://portal.ambuanestrealty.co.ke` and
 *     `https://www.ambuanestrealty.co.ke`. The public marketplace APIs under
 *     `/api/public/*` (the `/houses` feed and its "Post a House Request"
 *     form, called cross-origin from the www site) use the wider public
 *     allowlist in `src/lib/marketplace/cors.ts` — apex domain,
 *     `PUBLIC_API_EXTRA_ORIGINS`, and localhost/preview origins outside
 *     production. `/api/assistant` (the chat widget reachable from public
 *     pages) joins them. Every other API keeps the strict billing-origin
 *     list, so widening the public feed can never widen payment or workspace
 *     calls.
 *  2. DARAJA IP ALLOWLIST — when `MPESA_CALLBACK_ALLOWED_IPS` is set, Safaricom
 *     callbacks are checked at the edge before any route handler runs.
 *  3. BILLING KILL SWITCH — `MPESA_BILLING_KILL_SWITCH=true` rejects new STK
 *     Push requests at the edge with 423 (manual reconciliation stays open).
 *  4. SESSION — the authenticated shell (`/dashboard`, `/portal/*`) requires a
 *     session cookie. This is only a first line: real authorization is always
 *     enforced server-side against the session record (see `src/lib/rbac.ts`),
 *     because a cookie's presence says nothing about whether it is still valid.
 *  5. INDEXING — the only indexable routes are `/` and `/signup`. Everything
 *     else gets `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store`.
 *
 * Tokenized caretaker / landlord links (`/portal/caretaker/<token>` and
 * `/portal/landlord/<token>`) use the token in the URL as the credential, so
 * they stay reachable without a session cookie — but they are never indexable
 * and never cached.
 */

const SESSION_COOKIE = "ambua_session";
const SCOUT_ONLY_COOKIE = "ambua_scout_only";

const PUBLIC_TOKEN_PORTAL = /^\/portal\/(caretaker|landlord|tenant)\/[A-Za-z0-9_-]{24,200}\/?$/;

/** Routes that need a session cookie before the shell is rendered at all. */
const SESSION_GATED = /^\/(dashboard|portal)(\/|$)/;

const MPESA_WEBHOOK = /^\/api\/webhooks\/mpesa\//;

/**
 * Private surface: never indexed. Covers the exact paths named in the brief
 * (`/admin`, `/super-admin`, `/portal/*`, `/api/*`) plus the rest of the
 * authenticated app and the tokenized public documents.
 */
const PRIVATE_PREFIXES = [
  "/app",
  "/dashboard",
  "/admin",
  "/super-admin",
  "/portal",
  "/api",
  "/login",
  "/agency-login",
  "/onboarding",
  "/print",
  "/verify",
  "/agreement",
  "/sign",
  "/marketplace",
  "/scout",
];

// A scout marker is only defence in depth; the database session and account_type
// are re-checked by every protected route. These prefixes must never be exposed
// to a scout_only session, even if a legacy cookie was copied or a marker was set.
const SCOUT_FORBIDDEN_PREFIXES = [
  "/dashboard",
  "/portal",
  "/admin",
  "/super-admin",
  "/marketplace/admin",
  "/api/workspace",
  "/api/payments",
  "/api/mpesa",
  "/api/admin/payments",
  "/api/plots",
  "/api/tenants",
  "/api/remittances",
  "/api/commissions",
  "/api/leases",
  "/api/rent",
  "/api/landlord",
  "/api/marketplace/admin",
  "/api/marketplace/agents",
  "/api/marketplace/uploads",
  "/api/auth/access-codes",
  "/api/auth/agency-login",
  "/api/auth/login",
  "/api/auth/workspace",
  "/api/onboarding",
  "/api/team",
  "/api/account",
  "/api/whatsapp",
];

function isScoutForbiddenPath(pathname: string): boolean {
  return SCOUT_FORBIDDEN_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

// API isolation is allowlist-based, so adding a new management endpoint cannot
// accidentally expose it to a scout_only session. These are the only API
// families the Scout Portal itself uses (plus public feed/session utilities).
const SCOUT_ALLOWED_API_PREFIXES = [
  "/api/scout",
  "/api/marketplace/listings",
  "/api/public",
  // Public chat widget: scout_only sessions browse the public pages and use the
  // same assistant as logged-out visitors.
  "/api/assistant",
  // Client Requests board (list / claim 24h / unlock / pitch). The route
  // handlers themselves re-check verified-scout status server-side; without
  // this prefix the edge rejected every verified scout (e.g. Calvin Kyaye,
  // @eldoret_home_link) with "This API is outside the Scout Portal scope."
  "/api/house-requests",
  "/api/auth/session",
  "/api/auth/refresh",
  "/api/health",
];

function isScoutAllowedApiPath(pathname: string): boolean {
  return SCOUT_ALLOWED_API_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

const SCOUT_ALLOWED_PUBLIC_PAGES = new Set([
  "/",
  "/login",
  "/houses",
  "/robots.txt",
  "/sitemap.xml",
  "/manifest.webmanifest",
]);

function isScoutAllowedPagePath(pathname: string): boolean {
  if (SCOUT_ALLOWED_PUBLIC_PAGES.has(pathname)) return true;
  if (pathname === "/scout" || pathname.startsWith("/scout/")) return true;
  if (pathname === "/houses" || pathname.startsWith("/houses/")) return true;
  // Next.js runtime requests must remain available for the Scout UI.
  return pathname.startsWith("/_next/");
}

/** `/signup` shares the `/sign` prefix, so it is explicitly protected here. */
const PUBLIC_ROUTES = new Set(["/", "/signup", "/houses", "/robots.txt", "/sitemap.xml"]);

const isProd = process.env.NODE_ENV === "production";

const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  // TikTok's Embed Player renders each walkthrough posted on TikTok (lazy iframe).
  "frame-src https://www.tiktok.com",
  // Walkthrough videos stream from the public R2 bucket / CDN.
  "media-src 'self' blob: https:",
  "font-src 'self' data:",
  // Agents upload listing media browser → R2 via presigned PUT URLs.
  `connect-src 'self' https://*.r2.cloudflarestorage.com${isProd ? "" : " ws: wss:"}`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
].join("; ");

function withEdgeSecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Content-Security-Policy", CSP);
  if (process.env.NODE_ENV === "production") {
    response.headers.set(
      "Strict-Transport-Security",
      "max-age=63072000; includeSubDomains; preload"
    );
  }
  return response;
}

function withNoIndex(response: NextResponse): NextResponse {
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

function isPrivatePath(pathname: string): boolean {
  if (PUBLIC_ROUTES.has(pathname)) return false;
  if (pathname === "/signup" || pathname.startsWith("/signup/")) return false;
  // Registration and scout sign-in are public entry points; the portal itself
  // remains private/noindex and is authorised by the server component/API.
  if (pathname === "/scout/register" || pathname === "/scout/login") return false;
  return PRIVATE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

function jsonError(status: number, code: string, error: string, cors: Record<string, string> = {}): NextResponse {
  return withEdgeSecurityHeaders(
    NextResponse.json(
      { error, code },
      { status, headers: { "Cache-Control": "no-store", ...cors } }
    )
  );
}

/** Public feed APIs (`/api/public/*`) follow the marketplace CORS allowlist. */
function isPublicApiPath(pathname: string): boolean {
  return pathname === "/api/public" || pathname.startsWith("/api/public/");
}

/**
 * Logged-out endpoints that must stay reachable without a session cookie.
 * `/api/assistant` is the portal chat widget: it is called from the public
 * marketing pages (`/`, `/houses`, `/marketplace`) by visitors who have never
 * signed in, so it shares the public CORS allowlist with `/api/public/*`.
 * It exposes nothing private — the handler only reads the public listings feed
 * and answers with the desk prompt.
 */
function isAssistantApiPath(pathname: string): boolean {
  return pathname === "/api/assistant";
}

/** Paths that use the wider public marketplace CORS allowlist. */
function isPublicCorsPath(pathname: string): boolean {
  return isPublicApiPath(pathname) || isAssistantApiPath(pathname);
}

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isApi = pathname === "/api" || pathname.startsWith("/api/");
  const publicApi = isPublicApiPath(pathname);
  // `/api/public/*` and the public chat widget both answer to any allowed
  // public origin, not just the strict billing-origin list.
  const publicCors = isPublicCorsPath(pathname);
  const origin = request.headers.get("origin");
  // CORS headers matching this path's allowlist. Computed once so preflights,
  // middleware-generated errors and pass-through responses all agree — an
  // error response without `Access-Control-Allow-Origin` surfaces in the
  // browser as an opaque CORS failure instead of the real JSON error (this
  // is what broke "Post a House Request" from the apex/preview origins: the
  // edge rejected origins the route-level public CORS would have allowed).
  const corsForPath = publicCors
    ? publicApiCorsHeaders(
        request,
        isAssistantApiPath(pathname)
          ? "POST, OPTIONS"
          : pathname === "/api/public/house-alerts"
            ? "GET, POST, PATCH, DELETE, OPTIONS"
            : "GET, POST, OPTIONS"
      )
    : corsHeadersForOrigin(origin);
  const originAllowedForPath = (value: string | null) =>
    publicCors ? isPublicApiOriginAllowed(value) : isEdgeAllowedOrigin(value);

  const scoutMarked = request.cookies.get(SCOUT_ONLY_COOKIE)?.value === "1";
  if (scoutMarked && isScoutForbiddenPath(pathname)) {
    return jsonError(403, "SCOUT_SCOPE_DENIED", "Scout-only accounts cannot access landlord, lease, rent-ledger, reconciliation or management routes.", corsForPath);
  }
  if (scoutMarked && isApi && !isScoutAllowedApiPath(pathname)) {
    return jsonError(403, "SCOUT_SCOPE_DENIED", "This API is outside the Scout Portal scope.", corsForPath);
  }
  if (scoutMarked && !isApi && !isScoutAllowedPagePath(pathname)) {
    return jsonError(403, "SCOUT_SCOPE_DENIED", "This page is outside the Scout Portal scope.", corsForPath);
  }

  if (isApi) {
    // Browser requests may only come from the official origins (strict list
    // for workspace/billing APIs; the public marketplace list for
    // `/api/public/*`). Server-to-server callers (Daraja, cron, curl) send
    // no Origin header.
    if (origin && !originAllowedForPath(origin)) {
      return jsonError(403, "CORS_ORIGIN_DENIED", "Origin is not allowed.", corsForPath);
    }
    const cors = corsForPath;
    if (request.method === "OPTIONS") {
      if (!origin) return jsonError(403, "CORS_ORIGIN_DENIED", "Preflight requires an allowed Origin.", cors);
      const response = new NextResponse(null, { status: 204 });
      for (const [key, value] of Object.entries(cors)) response.headers.set(key, value);
      response.headers.set("Cache-Control", "no-store");
      return withEdgeSecurityHeaders(withNoIndex(response));
    }

    // Edge Safaricom allowlist — same env var as the route-level webhook guard.
    if (MPESA_WEBHOOK.test(pathname)) {
      const allowlist = process.env.MPESA_CALLBACK_ALLOWED_IPS;
      if (allowlist && allowlist.trim()) {
        const xff = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() ?? "";
        const realIp = (request.headers.get("x-real-ip") ?? "").trim();
        const ip = realIp || xff;
        if (!edgeIpAllowed(ip, allowlist)) {
          return jsonError(403, "IP_DENIED", "Callback source is not allowlisted.", cors);
        }
      }
    }

    // Immediate kill switch for new STK Push prompts; manual reconciliation
    // queues remain available for funds already received.
    if (pathname === "/api/payments/stk-push" && request.method === "POST" && isBillingKillSwitch()) {
      return jsonError(423, "BILLING_PAUSED", "M-Pesa billing is temporarily paused.", cors);
    }
  }

  if (PUBLIC_TOKEN_PORTAL.test(pathname)) {
    const response = NextResponse.next();
    for (const [key, value] of Object.entries(corsHeadersForOrigin(request.headers.get("origin")))) {
      response.headers.set(key, value);
    }
    response.headers.set("Cache-Control", "no-store");
    return withEdgeSecurityHeaders(withNoIndex(response));
  }

  const token = request.cookies.get(SESSION_COOKIE)?.value;

  if (!token && SESSION_GATED.test(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    const target = `${pathname}${search}`;
    if (target && target !== "/") url.searchParams.set("next", target);
    const response = NextResponse.redirect(url);
    response.headers.set("Cache-Control", "no-store");
    return withEdgeSecurityHeaders(withNoIndex(response));
  }

  const response = NextResponse.next();
  for (const [key, value] of Object.entries(corsForPath)) {
    response.headers.set(key, value);
  }
  if (isPrivatePath(pathname)) {
    response.headers.set("Cache-Control", "no-store");
    withNoIndex(response);
  }
  const secured = withEdgeSecurityHeaders(response);
  if ((pathname === "/houses" || pathname === "/houses/") && request.nextUrl.searchParams.has("alert_token")) {
    secured.headers.set("Cache-Control", "private, no-store");
    secured.headers.set("Referrer-Policy", "no-referrer");
    withNoIndex(secured);
  }
  return secured;
}

export const config = {
  /**
   * Every path except static assets, so the noindex header is applied to private
   * routes regardless of whether the page itself is a Server Component, an API
   * handler or a redirect. Asset requests are excluded to keep the edge cheap.
   */
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|ico|webp|woff2?)$).*)"],
};
