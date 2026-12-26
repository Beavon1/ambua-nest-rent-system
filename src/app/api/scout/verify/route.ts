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
  clientIpFromRequest,
  rateLimitResponse,
  recordRateLimitFailure,
} from "@/lib/rate-limit";
import { consumeScoutVerification } from "@/lib/marketplace/scout-auth";
import { createScoutSession, scoutAgentDto } from "@/lib/marketplace/scout-server";
import { withSessionCookie } from "@/lib/session";

export const dynamic = "force-dynamic";

const schema = z.object({
  phone: z.string().trim().min(9).max(30),
  code: z.string().trim().min(4).max(20),
});

/** POST /api/scout/verify — consume the one-time registration code once. */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const requestLimit = checkRateLimit({ key: "scout-verify-request", identity: ip, limit: 30, windowMs: 5 * 60 * 1000 });
  if (!requestLimit.ok) return rateLimitResponse(requestLimit.retryAfterMs);
  const failures = checkFailureRateLimit({ key: "scout-verify", identity: ip, limit: 10, windowMs: 15 * 60 * 1000 });
  if (!failures.ok) return rateLimitResponse(failures.retryAfterMs);

  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const parsed = schema.safeParse(body);
    const phone = parsed.success ? normalizeKenyanPhone(parsed.data.phone) : "";
    if (!parsed.success || !phone) {
      recordRateLimitFailure({ key: "scout-verify", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json({ error: "Enter your registered phone and verification code.", code: "INVALID_INPUT" }, { status: 400 });
    }
    const [agent] = await db.select().from(marketplaceAgents).where(eq(marketplaceAgents.phone, phone)).limit(1);
    if (!agent || agent.accountType !== "scout_only") {
      recordRateLimitFailure({ key: "scout-verify", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json({ error: "That phone number and verification code are not valid.", code: "INVALID_CODE" }, { status: 400 });
    }
    if (agent.verificationStatus === "suspended") {
      return Response.json({ error: "This Scout account is suspended. Contact Ambua Nest Realty.", code: "SCOUT_SUSPENDED" }, { status: 403 });
    }
    const consumed = await consumeScoutVerification({ agent, purpose: "registration", code: parsed.data.code });
    if (!consumed.ok) {
      recordRateLimitFailure({ key: "scout-verify", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json(
        { error: consumed.reason === "expired" ? "That code has expired. Request a new code from support." : "That verification code is not valid or has already been used.", code: "INVALID_CODE" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const session = await createScoutSession(consumed.agent, { ip, userAgent: request.headers.get("user-agent") ?? "" });
    const response = Response.json(
      { ok: true, phoneVerified: true, agent: scoutAgentDto(consumed.agent), redirect: "/scout" },
      { headers: { "Cache-Control": "no-store" } }
    );
    return withSessionCookie(response, session.token, session.session.expiresAt, session.refreshToken, session.refreshExpiresAt, session.session.role);
  });
}
