import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents } from "@/db/schema";
import { normalizeKenyanPhone } from "@/lib/phone";
import {
  checkFailureRateLimit,
  checkRateLimit,
  clearRateLimitFailures,
  clientIpFromRequest,
  rateLimitResponse,
  recordRateLimitFailure,
} from "@/lib/rate-limit";
import { createScoutSession, scoutAgentDto } from "@/lib/marketplace/scout-server";
import { scoutLoginOtpBypassEnabled, verifyScoutPassword } from "@/lib/marketplace/scout-auth";
import { SCOUT_DESK_PHONE } from "@/lib/marketplace/scout-activation";
import { withSessionCookie } from "@/lib/session";

export const dynamic = "force-dynamic";

const schema = z.object({
  phone: z.string().trim().min(9).max(30),
  password: z.string().min(1).max(200),
});

/** POST /api/scout/login — returning scouts use phone + password only. */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const failures = checkFailureRateLimit({ key: "scout-login", identity: ip, limit: 10, windowMs: 15 * 60 * 1000 });
  if (!failures.ok) return rateLimitResponse(failures.retryAfterMs);
  const limit = checkRateLimit({ key: "scout-login-request", limit: 30, windowMs: 5 * 60 * 1000, identity: ip });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const parsed = schema.safeParse(body);
    const phone = parsed.success ? normalizeKenyanPhone(parsed.data.phone) : "";
    if (!parsed.success || !phone) {
      recordRateLimitFailure({ key: "scout-login", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json({ error: "Enter a valid call phone and password.", code: "INVALID_INPUT" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    const [agent] = await db.select().from(marketplaceAgents).where(eq(marketplaceAgents.phone, phone)).limit(1);
    if (!agent || agent.accountType !== "scout_only") {
      recordRateLimitFailure({ key: "scout-login", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json({ error: "That phone number and password combination is not valid.", code: "INVALID_CREDENTIALS" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    if (agent.verificationStatus === "suspended") {
      return Response.json({ error: "This Scout account is suspended. Contact Ambua Nest Realty.", code: "SCOUT_SUSPENDED" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    if (!agent.passwordHash) {
      return Response.json(
        {
          error:
            (agent.verificationStatus === "verified"
              ? "This verified account needs a password. Use Set password for verified account to confirm your phone."
              : "This account does not have a password yet. Use Forgot password to confirm your phone and set one.") +
            // TEMPORARY BYPASS — SKIP_SCOUT_LOGIN_OTP: while active, support can
            // hand the scout a one-time admin reset link that skips the OTP.
            (scoutLoginOtpBypassEnabled() || agent.trustedBypass
              ? " If SMS or WhatsApp codes are not arriving, ask Ambua Nest Realty support for your secure one-time reset link."
              : ""),
          code: "PASSWORD_SET_REQUIRED",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!verifyScoutPassword(parsed.data.password, agent.passwordHash)) {
      recordRateLimitFailure({ key: "scout-login", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json({ error: "That phone number and password combination is not valid.", code: "INVALID_CREDENTIALS" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    // TEMPORARY BYPASS — SKIP_SCOUT_LOGIN_OTP (see scout-auth.ts for the
    // removal plan): while the env flag is enabled, or for a scout with an
    // explicit `trustedBypass` grant, valid credentials alone complete
    // sign-in. The unconfirmed-phone block (and any OTP challenge it leads
    // to) is skipped; code delivery is handled by support instead. This never
    // overrides suspension, invalid credentials, rate limits or the
    // PASSWORD_SET_REQUIRED gate above, and the bypass is revoked once live
    // SMS OTP delivery is verified.
    const loginBypassActive = scoutLoginOtpBypassEnabled() || agent.trustedBypass === true;
    if (
      !loginBypassActive &&
      !agent.phoneVerifiedAt &&
      (agent.verificationStatus !== "verified" || Boolean(agent.registrationCodeHash))
    ) {
      // No SMS/WhatsApp code is sent for activation any more: the desk issues a
      // one-time activation link from the admin console and sends it to the scout.
      return Response.json(
        {
          error: `Your Scout account is awaiting its activation link from Ambua Nest Realty. Call ${SCOUT_DESK_PHONE} if you have not received it.`,
          code: "ACTIVATION_REQUIRED",
          deskPhone: SCOUT_DESK_PHONE,
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    clearRateLimitFailures("scout-login", ip);
    const session = await createScoutSession(agent, { ip, userAgent: request.headers.get("user-agent") ?? "" });
    const response = Response.json({ ok: true, agent: scoutAgentDto(agent), redirect: "/scout" }, { headers: { "Cache-Control": "no-store" } });
    return withSessionCookie(response, session.token, session.session.expiresAt, session.refreshToken, session.refreshExpiresAt, session.session.role);
  });
}
