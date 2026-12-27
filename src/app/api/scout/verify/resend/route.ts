import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents } from "@/db/schema";
import { normalizeKenyanPhone } from "@/lib/phone";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import {
  issueScoutVerification,
  publicScoutDelivery,
  scoutDeliveryNotice,
  ScoutVerificationRateLimitError,
} from "@/lib/marketplace/scout-auth";

export const dynamic = "force-dynamic";

const schema = z.object({ phone: z.string().trim().min(9).max(30) });

/** POST /api/scout/verify/resend — replay-safe registration-code recovery. */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const parsed = schema.safeParse(body);
    const phone = parsed.success ? normalizeKenyanPhone(parsed.data.phone) : "";
    if (!parsed.success || !phone) {
      return Response.json({ error: "Enter your registered call phone.", code: "INVALID_INPUT" }, { status: 400 });
    }
    const limit = checkRateLimit({
      // Documented in scout-auth.ts (SCOUT_VERIFICATION_RATE_* block).
      key: "scout-verify-resend",
      identity: `${ip}:${phone}`,
      limit: 5,
      windowMs: 15 * 60 * 1000,
    });
    if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

    const [agent] = await db.select().from(marketplaceAgents).where(eq(marketplaceAgents.phone, phone)).limit(1);
    // Generic for unknown/ineligible numbers so this cannot enumerate accounts.
    const generic = {
      ok: true,
      message: "If this number has a pending Scout registration, a one-time code will be sent by SMS and WhatsApp.",
    };
    // Do not turn this public recovery endpoint into an account enumerator.
    if (!agent || agent.accountType !== "scout_only" || agent.verificationStatus === "suspended") {
      return Response.json(generic, { status: 202, headers: { "Cache-Control": "no-store" } });
    }
    if (agent.phoneVerifiedAt) {
      return Response.json({ ...generic, message: "This phone is already confirmed. Sign in with your password." }, { status: 202, headers: { "Cache-Control": "no-store" } });
    }
    if (agent.verificationStatus === "verified") {
      return Response.json(generic, { status: 202, headers: { "Cache-Control": "no-store" } });
    }

    try {
      const issued = await issueScoutVerification({
        agent,
        purpose: "registration",
        idempotencyKey: `registration:${agent.id}:${agent.phone}`,
      });
      const delivery = publicScoutDelivery(issued.delivery);
      const notice = scoutDeliveryNotice(delivery);
      return Response.json(
        {
          ok: true,
          alreadySent: issued.alreadyIssued,
          delivery,
          message: issued.alreadyIssued
            ? `A live code already exists; no duplicate was dispatched. ${notice}`
            : notice,
        },
        { status: 202, headers: { "Cache-Control": "no-store" } }
      );
    } catch (error) {
      if (error instanceof ScoutVerificationRateLimitError) return rateLimitResponse(error.retryAfterMs);
      throw error;
    }
  });
}
