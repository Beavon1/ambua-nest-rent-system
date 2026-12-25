import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents } from "@/db/schema";
import { normalizeKenyanPhone } from "@/lib/phone";
import { checkFailureRateLimit, checkRateLimit, clientIpFromRequest, rateLimitResponse, recordRateLimitFailure } from "@/lib/rate-limit";
import { createScoutSession, scoutAgentDto, verifyScoutAccessCode } from "@/lib/marketplace/scout-server";
import { withSessionCookie } from "@/lib/session";

export const dynamic = "force-dynamic";

const schema = z.object({
  phone: z.string().trim().min(9).max(30),
  accessCode: z.string().trim().min(8).max(80),
});

/** POST /api/scout/login — phone + the one-time code shown at registration. */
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
      return Response.json({ error: "Enter a valid phone number and Scout access code.", code: "INVALID_INPUT" }, { status: 400 });
    }
    const [agent] = await db.select().from(marketplaceAgents).where(eq(marketplaceAgents.phone, phone)).limit(1);
    if (!agent || agent.accountType !== "scout_only" || !verifyScoutAccessCode(agent, parsed.data.accessCode)) {
      recordRateLimitFailure({ key: "scout-login", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json({ error: "That phone number and access code combination is not valid.", code: "INVALID_CODE" }, { status: 401 });
    }
    if (agent.verificationStatus === "suspended") {
      return Response.json({ error: "This Scout account is suspended. Contact Ambua Nest Realty.", code: "SCOUT_SUSPENDED" }, { status: 403 });
    }
    const session = await createScoutSession(agent, { ip, userAgent: request.headers.get("user-agent") ?? "" });
    const response = Response.json({ ok: true, agent: scoutAgentDto(agent), redirect: "/scout" }, { headers: { "Cache-Control": "no-store" } });
    return withSessionCookie(response, session.token, session.session.expiresAt, session.refreshToken, session.refreshExpiresAt, session.session.role);
  });
}
