import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { webauthnCredentials } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { recordAuthEvent } from "@/lib/auth-audit";
import {
  checkFailureRateLimit,
  checkRateLimit,
  clearRateLimitFailures,
  clientIpFromRequest,
  rateLimitResponse,
  recordRateLimitFailure,
} from "@/lib/rate-limit";
import { portalPathForRole, withSessionCookie, describeScope } from "@/lib/session";
import { writeAuditLog } from "@/lib/audit";
import { resolvePasskeyAccount } from "@/lib/webauthn-account";
import {
  checkAuthenticationResponse,
  clearPasskeyChallengeCookie,
  PASSKEY_CHALLENGE_COOKIE,
  passkeyLoginChallengeActorKey,
  verifyPasskeyChallenge,
  webauthnExpectedOrigin,
  webauthnRpId,
  type PasskeyScope,
} from "@/lib/webauthn";

export const dynamic = "force-dynamic";

const schema = z.object({
  response: z.record(z.string(), z.unknown()),
  scope: z.enum(["admin", "scout_only"]).optional(),
});

const noStore = { "Cache-Control": "no-store" };

/**
 * POST /api/auth/passkey/login/verify — verify the assertion, revalidate the
 * LIVE account/subscription status, and mint the same ambua_session +
 * ambua_refresh cookies as every other sign-in path.
 */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const userAgent = (request.headers.get("user-agent") ?? "").slice(0, 400);
  const cookie = request.cookies.get(PASSKEY_CHALLENGE_COOKIE)?.value;
  const fail = async (
    status: number,
    code: string,
    error: string,
    detail?: string
  ) => {
    if (status >= 400) {
      recordRateLimitFailure({ key: "passkey-login", identity: ip, windowMs: 15 * 60 * 1000 });
      await recordAuthEvent({
        event: "passkey_login_failed",
        outcome: "denied",
        detail: detail || code,
        ip,
        userAgent,
      });
    }
    return clearPasskeyChallengeCookie(
      Response.json({ error, code }, { status, headers: noStore })
    );
  };

  const failLimit = checkFailureRateLimit({
    key: "passkey-login",
    identity: ip,
    limit: 10,
    windowMs: 15 * 60 * 1000,
  });
  if (!failLimit.ok) {
    await recordAuthEvent({
      event: "passkey_login_failed",
      outcome: "denied",
      detail: "Rate limited (failed passkey attempts)",
      ip,
      userAgent,
    });
    return rateLimitResponse(failLimit.retryAfterMs);
  }
  const reqLimit = checkRateLimit({
    key: "passkey-login-req",
    identity: ip,
    limit: 30,
    windowMs: 5 * 60 * 1000,
  });
  if (!reqLimit.ok) return rateLimitResponse(reqLimit.retryAfterMs);

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return fail(400, "INVALID_INPUT", "Invalid passkey response.");
  }
  const scope: PasskeyScope | undefined = parsed.data.scope;

  return withDatabaseReady(async () => {
    const credentialId =
      typeof parsed.data.response.id === "string" ? parsed.data.response.id : "";
    if (!credentialId || credentialId.length > 512) {
      return fail(400, "INVALID_INPUT", "Invalid passkey response.");
    }

    const challenge = verifyPasskeyChallenge(cookie, {
      purpose: "login",
      actorKey: passkeyLoginChallengeActorKey(scope),
    });
    if (!challenge) {
      return fail(400, "CHALLENGE_INVALID", "Passkey challenge expired. Please try again.");
    }

    const [row] = await db
      .select()
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.credentialId, credentialId))
      .limit(1);
    if (!row) {
      return fail(401, "INVALID_CREDENTIAL", "That passkey is not registered.");
    }
    if (scope && row.sessionScope !== scope) {
      return fail(403, "SCOPE_MISMATCH", "That passkey cannot sign in here.");
    }

    let verified;
    try {
      verified = await checkAuthenticationResponse({
        response: parsed.data.response as unknown as Parameters<typeof checkAuthenticationResponse>[0]["response"],
        challenge,
        origin: webauthnExpectedOrigin(request.nextUrl.origin),
        rpID: webauthnRpId(),
        credential: row,
      });
    } catch {
      return fail(401, "VERIFICATION_FAILED", "Fingerprint / Face Scan could not be verified.");
    }
    if (!verified.verified || !verified.authenticationInfo.userVerified) {
      return fail(401, "VERIFICATION_FAILED", "Fingerprint / Face Scan could not be verified.");
    }

    // Clone detection: a non-zero signature counter must strictly advance.
    const newCounter = verified.authenticationInfo.newCounter;
    if (row.counter > 0 && newCounter > 0 && newCounter <= row.counter) {
      return fail(401, "COUNTER_REPLAY", "This passkey could not be verified. Use your password or access code.");
    }
    await db
      .update(webauthnCredentials)
      .set({ counter: newCounter })
      .where(eq(webauthnCredentials.id, row.id))
      .catch(() => undefined);

    // Live account / suspension revalidation before any cookie is minted.
    const account = await resolvePasskeyAccount({
      actorKey: row.actorId,
      agencyId: row.agencyId,
      sessionScope: row.sessionScope === "scout_only" ? "scout_only" : "admin",
    }).catch(() => null);
    if (!account?.ok) {
      return fail(
        403,
        account?.code || "ACCOUNT_UNAVAILABLE",
        account?.message || "This account is not active."
      );
    }

    const created = await account.create({ ip, userAgent });
    clearRateLimitFailures("passkey-login", ip);
    await recordAuthEvent({
      agencyId: created.session.agencyId,
      role: created.session.role,
      event: "passkey_login_success",
      actorName: created.session.actorName,
      scopeLabel: describeScope(created.session),
      outcome: "success",
      detail: account.auditDetail,
      ip,
      userAgent,
    });
    await writeAuditLog({
      agencyId: created.session.agencyId,
      actorRole: created.session.role,
      actorName: created.session.actorName,
      actorPortal: created.session.role === "scout_only" ? "scout" : "admin",
      actorScope: `agency:${created.session.agencyId}`,
      action: "auth.passkey_login",
      entityType: "webauthn_credential",
      entityId: row.id,
      summary: "Signed in with Fingerprint / Face Scan",
      ip,
      userAgent,
    });

    const response = withSessionCookie(
      Response.json(
        {
          ok: true,
          redirect: portalPathForRole(created.session.role),
          scope: created.session.role,
        },
        { headers: noStore }
      ),
      created.token,
      created.session.expiresAt,
      created.refreshToken,
      created.refreshExpiresAt,
      created.session.role
    );
    return clearPasskeyChallengeCookie(response);
  });
}
