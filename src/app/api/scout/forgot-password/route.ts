import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents } from "@/db/schema";
import { normalizeKenyanPhone } from "@/lib/phone";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import { SCOUT_DESK_PHONE } from "@/lib/marketplace/scout-activation";
import {
  issueScoutVerification,
  publicScoutDelivery,
  ScoutVerificationRateLimitError,
  type ScoutRecoveryPurpose,
} from "@/lib/marketplace/scout-auth";

export const dynamic = "force-dynamic";

const schema = z.object({
  phone: z.string().trim().min(9).max(30),
  purpose: z.enum(["password_reset", "set_password"]).optional(),
});

/**
 * POST /api/scout/forgot-password — request a one-time recovery code.
 * The response is deliberately generic so phone numbers are not enumerated.
 */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const parsed = schema.safeParse(body);
    const phone = parsed.success ? normalizeKenyanPhone(parsed.data.phone) : "";
    if (!parsed.success || !phone) {
      return Response.json({ error: "Enter a valid registered call phone.", code: "INVALID_INPUT" }, { status: 400 });
    }
    const limit = checkRateLimit({
      key: "scout-forgot-password-request",
      identity: `${ip}:${phone}`,
      limit: 5,
      windowMs: 15 * 60 * 1000,
    });
    if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

    const [agent] = await db.select().from(marketplaceAgents).where(eq(marketplaceAgents.phone, phone)).limit(1);
    if (!agent || agent.accountType !== "scout_only") {
      return Response.json({
        ok: true,
        message: "If this number is registered, a one-time code has been sent by SMS and WhatsApp.",
      }, { status: 202, headers: { "Cache-Control": "no-store" } });
    }
    if (agent.verificationStatus === "suspended") {
      return Response.json({ error: "This Scout account is suspended. Contact Ambua Nest Realty.", code: "SCOUT_SUSPENDED" }, { status: 403 });
    }
    // Pending scouts who have never been activated get no code: the desk sends
    // them a one-time activation link instead (no SMS/WhatsApp cost).
    if (agent.verificationStatus === "pending" && !agent.phoneVerifiedAt) {
      return Response.json(
        {
          error: `Your Scout account is awaiting its activation link from Ambua Nest Realty. Call ${SCOUT_DESK_PHONE} if you have not received it.`,
          code: "ACTIVATION_REQUIRED",
          deskPhone: SCOUT_DESK_PHONE,
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    let purpose: ScoutRecoveryPurpose = parsed.data.purpose === "set_password"
      ? "set_password"
      : !agent.passwordHash && agent.verificationStatus === "verified"
        ? "set_password"
        : "password_reset";
    if (purpose === "set_password" && (agent.verificationStatus !== "verified" || agent.passwordHash)) {
      return Response.json(
        { error: "This account is not eligible for one-time verified-account password setup.", code: "PASSWORD_SET_NOT_ALLOWED" },
        { status: 409 }
      );
    }
    // An explicitly requested reset remains valid for legacy pending accounts;
    // it never changes their admin verification or trusted-bypass state.
    if (parsed.data.purpose === "password_reset") purpose = "password_reset";

    try {
      const issued = await issueScoutVerification({ agent, purpose });
      return Response.json(
        {
          ok: true,
          purpose,
          alreadySent: issued.alreadyIssued,
          delivery: publicScoutDelivery(issued.delivery),
          message: issued.alreadyIssued
            ? "A code was already sent for this request. Use the latest SMS or WhatsApp message."
            : "If this number is registered, a one-time code has been sent by SMS and WhatsApp.",
        },
        { status: 202, headers: { "Cache-Control": "no-store" } }
      );
    } catch (error) {
      if (error instanceof ScoutVerificationRateLimitError) return rateLimitResponse(error.retryAfterMs);
      throw error;
    }
  });
}
