/**
 * Route-level origin guard for authenticated marketplace mutations.
 *
 * The edge middleware already locks browser origins to the official hosts;
 * this helper re-checks at the handler so a mutation endpoint is safe even
 * when reached directly (defence in depth, and the check the spec asks for
 * alongside per-IP/per-account rate limits). Requests with no Origin/Referer
 * (non-browser clients) pass — session auth is still enforced server-side —
 * but a present Origin must be the same host as `Host` or one of the
 * official Ambua Nest hosts.
 */

const TRUSTED_HOSTNAMES = new Set([
  "portal.ambuanestrealty.co.ke",
  "www.ambuanestrealty.co.ke",
  "ambuanestrealty.co.ke",
]);

type HeaderLike = { get(name: string): string | null };

function trustedHostname(hostname: string, env: NodeJS.ProcessEnv): boolean {
  const host = hostname.toLowerCase();
  if (TRUSTED_HOSTNAMES.has(host)) return true;
  const appUrl = (env.NEXT_PUBLIC_APP_URL ?? "").trim();
  if (appUrl) {
    try {
      if (new URL(appUrl).hostname.toLowerCase() === host) return true;
    } catch {
      // Ignore a malformed configured URL; the official hosts above still apply.
    }
  }
  if (env.NODE_ENV !== "production" && (host === "localhost" || host === "127.0.0.1")) return true;
  return false;
}

export function isAllowedMutationOrigin(
  request: { headers: HeaderLike },
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const origin = request.headers.get("origin") ?? request.headers.get("referer");
  if (!origin) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const hostHeader = (request.headers.get("host") ?? "").toLowerCase();
  if (hostHeader && parsed.host.toLowerCase() === hostHeader) return true;
  return trustedHostname(parsed.hostname, env);
}

/** 403 response for a failed origin check (JSON, no-store). */
export function originDeniedResponse(): Response {
  return Response.json(
    { error: "This action must be done from the Ambua Nest portal.", code: "ORIGIN_DENIED" },
    { status: 403, headers: { "Cache-Control": "no-store" } }
  );
}
