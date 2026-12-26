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
import { verifyScoutPassword } from "@/lib/marketplace/scout-auth";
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
          error: agent.verificationStatus === "verified"
            ? "This verified account needs a password. Use Set password for verified account to confirm your phone."
            : "This account does not have a password yet. Use Forgot password to confirm your phone and set one.",
          code: "PASSWORD_SET_REQUIRED",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!verifyScoutPassword(parsed.data.password, agent.passwordHash)) {
      recordRateLimitFailure({ key: "scout-login", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json({ error: "That phone number and password combination is not valid.", code: "INVALID_CREDENTIALS" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    // New registrations and phone/profile changes must confirm the phone once.
    // The pending-status check is fail-closed even when a profile edit cleared
    // the old registration hash. Legacy verified accounts without a phone
    // timestamp retain their existing password setup/recovery path.
    if (
      !agent.phoneVerifiedAt &&
      (agent.verificationStatus !== "verified" || Boolean(agent.registrationCodeHash))
    ) {
      return Response.json(
        { error: "Confirm your phone with the one-time registration or recovery code first.", code: "PHONE_VERIFICATION_REQUIRED" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    clearRateLimitFailures("scout-login", ip);
    const session = await createScoutSession(agent, { ip, userAgent: request.headers.get("user-agent") ?? "" });
    const response = Response.json({ ok: true, agent: scoutAgentDto(agent), redirect: "/scout" }, { headers: { "Cache-Control": "no-store" } });
    return withSessionCookie(response, session.token, session.session.expiresAt, session.refreshToken, session.refreshExpiresAt, session.session.role);
  });
}
