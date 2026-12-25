import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { tenants } from "@/db/schema";
import { eq } from "drizzle-orm";
import { verifyAccessCode, type VerifiedAccessCode } from "@/lib/access-codes";
import {
  createSession,
  describeScope,
  portalPathForRole,
  withSessionCookie,
} from "@/lib/session";
import { recordAuthEvent } from "@/lib/auth-audit";
import {
  checkFailureRateLimit,
  checkRateLimit,
  clearRateLimitFailures,
  clientIpFromRequest,
  rateLimitResponse,
  recordRateLimitFailure,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * The display name attached to the session. It is the name printed on receipts,
 * audit rows and portal headers, so it must be the real person, not the code's
 * free-text label.
 */
async function resolveActorName(scope: VerifiedAccessCode): Promise<string> {
  if (scope.role === "landlord" && scope.landlordName) return scope.landlordName;
  if (scope.role === "caretaker" && scope.caretakerName) {
    return scope.caretakerName;
  }
  if (scope.role === "tenant" && scope.tenantId) {
    const [tenant] = await db
      .select({ fullName: tenants.fullName })
      .from(tenants)
      .where(eq(tenants.id, scope.tenantId))
      .limit(1);
    if (tenant?.fullName) return tenant.fullName;
    return "Tenant";
  }
  // Admin codes only carry a technical label, which must not reach receipts,
  // audit rows or the photo badges tenants see.
  if (scope.role === "admin") return "Agency Admin";
  return scope.label?.trim() || "Portal user";
}

const loginSchema = z.object({
  code: z
    .string()
    .trim()
    .min(6, "Enter your portal access code")
    .max(120, "Access code is too long"),
});

export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const userAgent = request.headers.get("user-agent") ?? "";

  const failLimit = checkFailureRateLimit({
    key: "auth-login",
    identity: ip,
    limit: 10,
    windowMs: 15 * 60 * 1000,
  });
  if (!failLimit.ok) {
    await recordAuthEvent({
      event: "login_failed",
      outcome: "denied",
      detail: "Rate limited (failed access-code attempts)",
      ip,
      userAgent,
    });
    return rateLimitResponse(failLimit.retryAfterMs);
  }
  const reqLimit = checkRateLimit({
    key: "auth-login-req",
    identity: ip,
    limit: 30,
    windowMs: 5 * 60 * 1000,
  });
  if (!reqLimit.ok) {
    await recordAuthEvent({
      event: "login_failed",
      outcome: "denied",
      detail: "Rate limited",
      ip,
      userAgent,
    });
    return rateLimitResponse(reqLimit.retryAfterMs);
  }

  try {
    const body = await request.json().catch(() => null);
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Enter your access code",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const result = await withDatabaseReady(async () => {
      const verified = await verifyAccessCode(parsed.data.code);
      if (!verified) return null;

      const { token, refreshToken, refreshExpiresAt, session } = await createSession(
        {
          role: verified.role,
          agencyId: verified.agencyId,
          landlordName: verified.landlordName,
          caretakerName: verified.caretakerName,
          tenantId: verified.tenantId,
          actorName: await resolveActorName(verified),
        },
        { ip, userAgent }
      );

      return { token, refreshToken, refreshExpiresAt, session, verified };
    });

    if (!result) {
      recordRateLimitFailure({
        key: "auth-login",
        identity: ip,
        windowMs: 15 * 60 * 1000,
      });
      await recordAuthEvent({
        event: "login_failed",
        outcome: "failure",
        detail: "Unknown, revoked or expired access code",
        ip,
        userAgent,
      });
      return Response.json(
        {
          error:
            "That access code is not valid. Check the code or ask your agency for a new portal link.",
          code: "INVALID_CODE",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    clearRateLimitFailures("auth-login", ip);
    const scopeLabel = describeScope(result.session);
    await recordAuthEvent({
      agencyId: result.session.agencyId,
      role: result.session.role,
      event: "login_success",
      actorName: result.session.actorName,
      scopeLabel,
      ip,
      userAgent,
    });

    const response = Response.json(
      {
        ok: true,
        redirect: portalPathForRole(result.session.role),
        session: {
          role: result.session.role,
          agencyId: result.session.agencyId,
          actorName: result.session.actorName,
          scopeLabel,
          expiresAt: result.session.expiresAt.toISOString(),
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
    return withSessionCookie(
      response,
      result.token,
      result.session.expiresAt,
      result.refreshToken,
      result.refreshExpiresAt,
      result.session.role
    );
  } catch (error) {
    console.error("[POST /api/auth/login] Error:", error);
    return Response.json(
      { error: "Unable to sign in right now. Please try again." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
