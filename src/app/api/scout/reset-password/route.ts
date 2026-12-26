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
import { scoutPasswordSchema } from "@/lib/marketplace/scout-registration";
import { consumeScoutVerification, scoutLoginOtpBypassEnabled } from "@/lib/marketplace/scout-auth";

export const dynamic = "force-dynamic";

const schema = z.object({
  phone: z.string().trim().min(9).max(30),
  // The 6-digit SMS/WhatsApp OTP. Optional only when an admin-issued reset
  // `token` is presented instead (temporary SKIP_SCOUT_LOGIN_OTP bypass).
  code: z.string().trim().min(4).max(20).optional(),
  // Long one-time token from an admin "Copy Reset Link" (never a 6-digit code).
  token: z.string().trim().min(16).max(200).optional(),
  password: z.string().max(200).optional(),
  newPassword: z.string().max(200).optional(),
  purpose: z.enum(["password_reset", "set_password"]).optional(),
});

/** POST /api/scout/reset-password — phone-confirmed, one-time password reset. */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const requestLimit = checkRateLimit({ key: "scout-reset-request", identity: ip, limit: 30, windowMs: 5 * 60 * 1000 });
  if (!requestLimit.ok) return rateLimitResponse(requestLimit.retryAfterMs);
  const failures = checkFailureRateLimit({ key: "scout-reset", identity: ip, limit: 10, windowMs: 15 * 60 * 1000 });
  if (!failures.ok) return rateLimitResponse(failures.retryAfterMs);

  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const parsed = schema.safeParse(body);
    const raw = body && typeof body === "object" && !Array.isArray(body)
      ? body as Record<string, unknown>
      : {};
    const phone = normalizeKenyanPhone(typeof raw.phone === "string" ? raw.phone : "");
    const rawPassword = raw.password ?? raw.newPassword;
    const newPassword = typeof rawPassword === "string" ? rawPassword : "";
    const password = scoutPasswordSchema.safeParse(newPassword);
    if (!parsed.success || !phone || !password.success || (!parsed.data.code && !parsed.data.token)) {
      recordRateLimitFailure({ key: "scout-reset", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json(
        { error: password.success ? "Enter your registered phone and recovery code." : password.error.issues[0]?.message ?? "Choose a valid password.", code: password.success ? "INVALID_INPUT" : "PASSWORD_INVALID" },
        { status: 422, headers: { "Cache-Control": "no-store" } }
      );
    }
    const [agent] = await db.select().from(marketplaceAgents).where(eq(marketplaceAgents.phone, phone)).limit(1);
    if (!agent || agent.accountType !== "scout_only") {
      recordRateLimitFailure({ key: "scout-reset", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json({ error: "That recovery code is not valid or has already been used.", code: "INVALID_CODE" }, { status: 400 });
    }
    if (agent.verificationStatus === "suspended") {
      return Response.json({ error: "This Scout account is suspended. Contact Ambua Nest Realty.", code: "SCOUT_SUSPENDED" }, { status: 403 });
    }
    if (parsed.data.purpose === "set_password" && (agent.verificationStatus !== "verified" || agent.passwordHash)) {
      return Response.json({ error: "This verified-account password setup is no longer available.", code: "PASSWORD_SET_NOT_ALLOWED" }, { status: 409 });
    }

    // TEMPORARY BYPASS — SKIP_SCOUT_LOGIN_OTP (see scout-auth.ts for the
    // removal plan): an admin-issued one-time reset LINK (long high-entropy
    // token, single use, 30-minute TTL) is accepted in place of the 6-digit
    // SMS/WhatsApp OTP only while `SKIP_SCOUT_LOGIN_OTP=true` AND the target
    // scout carries a `trustedBypass` grant. Non-bypassed accounts keep the
    // normal OTP enforcement: their `token` submissions fail closed with the
    // generic invalid-code error below, and the 6-digit `code` path is
    // unchanged for everyone.
    const trustedResetBypassActive = scoutLoginOtpBypassEnabled() && agent.trustedBypass === true;
    if (parsed.data.token && !trustedResetBypassActive) {
      recordRateLimitFailure({ key: "scout-reset", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json(
        { error: "That recovery code is not valid or has already been used.", code: "INVALID_CODE" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    // Both secrets live hashed in the same one-time-code column, so the same
    // atomic consume path verifies either the 6-digit code or the admin token.
    const submittedSecret = parsed.data.token ?? parsed.data.code ?? "";

    const consumed = await consumeScoutVerification({
      agent,
      purpose: parsed.data.purpose,
      code: submittedSecret,
      newPassword,
    });
    if (!consumed.ok) {
      recordRateLimitFailure({ key: "scout-reset", identity: ip, windowMs: 15 * 60 * 1000 });
      return Response.json(
        {
          error: consumed.reason === "expired"
            ? "That recovery code has expired. Request a new code."
            : consumed.reason === "not_allowed"
              ? "This password setup is not available for the account."
              : "That recovery code is not valid or has already been used.",
          code: consumed.reason === "not_allowed" ? "PASSWORD_RESET_NOT_ALLOWED" : "INVALID_CODE",
        },
        { status: consumed.reason === "not_allowed" ? 409 : 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    return Response.json(
      {
        ok: true,
        message: "Your password has been updated. Sign in with your phone and new password.",
        redirect: "/scout/login",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
