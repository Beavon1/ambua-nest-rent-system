import type { NextRequest } from "next/server";

/** Public origin used in links we hand out (no trailing slash). */
export function appBaseUrl(request: NextRequest): string {
  const configured = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  const proto = request.headers.get("x-forwarded-proto") ?? "https";
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
  // Replayed approvals carry no host header, only the request URL.
  return host ? `${proto}://${host}` : request.nextUrl.origin;
}
