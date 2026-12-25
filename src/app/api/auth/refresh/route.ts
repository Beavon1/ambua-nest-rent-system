import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  REFRESH_COOKIE,
  describeScope,
  rotateRefreshSession,
  withClearedSessionCookie,
  withSessionCookie,
} from "@/lib/session";
import { recordAuthEvent } from "@/lib/auth-audit";
import {
  checkRateLimit,
  clientIpFromRequest,
  rateLimitResponse,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * POST /api/auth/refresh — rotates the HttpOnly refresh cookie and issues a
 * fresh short-lived access cookie. Reuse of an already-rotated refresh token
 * revokes the entire token family (theft detection) and clears both cookies.
 */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const limit = checkRateLimit({
    key: "auth-refresh",
    identity: ip,
    limit: 60,
    windowMs: 5 * 60 * 1000,
  });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value ?? null;
  try {
    const rotated = await withDatabaseReady(() =>
      rotateRefreshSession(refreshToken, {
        ip,
        userAgent: request.headers.get("user-agent") ?? "",
      })
    );
    if (!rotated.ok || !rotated.token || !rotated.refreshToken || !rotated.session) {
      if (rotated.reuseDetected) {
        await recordAuthEvent({
          event: "session_denied",
          outcome: "denied",
          detail: "Refresh token reuse detected — token family revoked",
          ip,
          userAgent: request.headers.get("user-agent") ?? "",
        });
      }
      return withClearedSessionCookie(
        Response.json(
          {
            authenticated: false,
            error: rotated.reuseDetected
              ? "Session reused after rotation. Please sign in again."
              : "Session expired. Please sign in again.",
            code: rotated.reuseDetected ? "REFRESH_REUSE" : "REFRESH_INVALID",
          },
          { status: 401, headers: { "Cache-Control": "no-store" } }
        )
      );
    }

    return withSessionCookie(
      Response.json(
        {
          ok: true,
          authenticated: true,
          session: {
            role: rotated.session.role,
            agencyId: rotated.session.agencyId,
            actorName: rotated.session.actorName,
            scopeLabel: describeScope(rotated.session),
            expiresAt: rotated.session.expiresAt.toISOString(),
          },
        },
        { headers: { "Cache-Control": "no-store" } }
      ),
      rotated.token,
      rotated.session.expiresAt,
      rotated.refreshToken,
      rotated.refreshExpiresAt,
      rotated.session.role
    );
  } catch (error) {
    console.error("[POST /api/auth/refresh] Error:", error instanceof Error ? error.message : error);
    return withClearedSessionCookie(
      Response.json(
        { authenticated: false, error: "Unable to refresh the session" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      )
    );
  }
}
