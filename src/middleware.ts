import { NextResponse, type NextRequest } from "next/server";

/**
 * Edge gate.
 *
 * This is a *cheap* first line only: it checks that a session cookie exists so
 * anonymous visitors never render an authenticated shell. Real authorization is
 * always enforced server-side against the session record (see src/lib/rbac.ts),
 * because a cookie's presence says nothing about whether it is still valid.
 */

const SESSION_COOKIE = "ambua_session";

export function middleware(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;

  if (!token) {
    const url = request.nextUrl.clone();
    const target = `${request.nextUrl.pathname}${request.nextUrl.search}`;
    url.pathname = "/login";
    url.search = "";
    if (target && target !== "/") {
      url.searchParams.set("next", target);
    }
    const response = NextResponse.redirect(url);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  const response = NextResponse.next();
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export const config = {
  // Only the authenticated app shell. Public routes (/login, /sign/*, /api/*)
  // are deliberately excluded so signing links and webhooks keep working.
  matcher: ["/", "/portal", "/portal/:path*"],
};
