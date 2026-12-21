import { NextResponse, type NextRequest } from "next/server";

/**
 * Edge gate.
 *
 * Two jobs, both cheap:
 *
 *  1. SESSION — the authenticated shell (`/dashboard`, `/portal/*`) requires a
 *     session cookie. This is only a first line: real authorization is always
 *     enforced server-side against the session record (see `src/lib/rbac.ts`),
 *     because a cookie's presence says nothing about whether it is still valid.
 *
 *  2. INDEXING — the only indexable routes are `/` and `/signup`. Everything
 *     else that the app serves gets `X-Robots-Tag: noindex, nofollow`, so a
 *     crawler that ignores robots.txt still cannot index the console, the
 *     super-admin area, the portals or the API.
 *
 * Tokenized caretaker / landlord links (`/portal/caretaker/<token>` and
 * `/portal/landlord/<token>`) use the token in the URL as the credential, so
 * they stay reachable without a session cookie — but they are never indexable
 * and never cached.
 */

const SESSION_COOKIE = "ambua_session";

const PUBLIC_TOKEN_PORTAL = /^\/portal\/(caretaker|landlord|tenant)\/[A-Za-z0-9_-]{24,200}\/?$/;

/** Routes that need a session cookie before the shell is rendered at all. */
const SESSION_GATED = /^\/(dashboard|portal)(\/|$)/;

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
];

/** `/signup` shares the `/sign` prefix, so it is explicitly protected here. */
const PUBLIC_ROUTES = new Set(["/", "/signup", "/robots.txt", "/sitemap.xml"]);

function withNoIndex(response: NextResponse): NextResponse {
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

function isPrivatePath(pathname: string): boolean {
  if (PUBLIC_ROUTES.has(pathname)) return false;
  if (pathname === "/signup" || pathname.startsWith("/signup/")) return false;
  return PRIVATE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (PUBLIC_TOKEN_PORTAL.test(pathname)) {
    const response = NextResponse.next();
    response.headers.set("Cache-Control", "no-store");
    return withNoIndex(response);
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
    return withNoIndex(response);
  }

  const response = NextResponse.next();
  if (isPrivatePath(pathname)) {
    response.headers.set("Cache-Control", "no-store");
    withNoIndex(response);
  }
  return response;
}

export const config = {
  /**
   * Every path except static assets, so the noindex header is applied to private
   * routes regardless of whether the page itself is a Server Component, an API
   * handler or a redirect. Asset requests are excluded to keep the edge cheap.
   */
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|ico|webp|woff2?)$).*)"],
};
