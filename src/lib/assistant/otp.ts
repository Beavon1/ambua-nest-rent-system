import crypto from "crypto";
import { db } from "@/db";
import { assistantOtpChallenges } from "@/db/schema";
import { and, eq, gte, sql } from "drizzle-orm";
import { sendWhatsAppText } from "@/lib/whatsapp-send";
import type { AssistantIdentity, AssistantRole } from "./identity";

/**
 * OTP gate for financial data requested from the *public* website.
 *
 * A visitor who types a phone number into the widget has proved nothing: the
 * number is an assertion, not a credential. Until they return the code we sent
 * to that handset, the assistant must not release a single balance, invoice,
 * payout or commission figure.
 *
 * Design notes
 *   * The code is 4 digits, so it is only safe if it cannot be brute-forced
 *     offline from a database dump. It is stored as an HMAC using a server
 *     secret (`ASSISTANT_OTP_SECRET`), never as a bare hash — a 10,000-value
 *     search space is nothing without a key.
 *   * Absent that secret the feature fails CLOSED: no code is issued and the
 *     public channel receives no financial tools.
 *   * Attempts are capped and expire quickly; successes mint a random session
 *     token (stored hashed) that the browser gets as an httpOnly cookie.
 */

export const OTP_CODE_LENGTH = 4;
export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const OTP_COOKIE_NAME = "ambua_assistant_otp";
/** Max challenges per phone inside the window, to stop SMS/WA bombing. */
export const OTP_PHONE_LIMIT = 3;
export const OTP_PHONE_WINDOW_MS = 10 * 60 * 1000;

export type OtpStatus = "pending" | "verified" | "expired" | "locked";

function otpSecret(): string {
  return (process.env.ASSISTANT_OTP_SECRET ?? "").trim();
}

/**
 * TRUE when OTP delivery can work. Callers use this to decide whether the
 * public channel is allowed to offer financial tools at all.
 */
export function isOtpConfigured(): boolean {
  return otpSecret().length >= 32;
}

function hashCode(challengeId: string, code: string): string {
  return crypto
    .createHmac("sha256", otpSecret())
    .update(`${challengeId}:${code}`)
    .digest("hex");
}

function hashSessionToken(token: string): string {
  // Session tokens are 256-bit random, so a plain digest is sufficient and
  // keeps lookups cheap; there is no small space to brute-force.
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function generateOtpCode(): string {
  const max = 10 ** OTP_CODE_LENGTH;
  return String(crypto.randomInt(0, max)).padStart(OTP_CODE_LENGTH, "0");
}

/** Constant-time comparison; length mismatch short-circuits without leaking. */
function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface RequestOtpInput {
  /** Raw phone as typed by the visitor. */
  phone: string;
  /** Resolved identity for that phone, when it maps to an account. */
  identity: AssistantIdentity;
  /**
   * Trading name of the workspace the number belongs to, used as the message
   * prefix. Passed in by the caller (which already resolved branding) so no
   * other agency's tenants ever receive an "Ambua Nest" security text.
   */
  agencyName?: string;
}

export interface RequestOtpResult {
  /**
   * Always the same shape whether or not the number belongs to an account, so
   * the endpoint cannot be used to enumerate which numbers are registered.
   */
  ok: boolean;
  challengeId: string;
  expiresAt: string;
  /** False when the number is unknown or delivery failed. Never surfaced raw. */
  delivered: boolean;
  reason?: "disabled" | "rate_limited" | "unknown_number" | "send_failed";
}

/**
 * Issues a challenge and delivers the code over the agency's own WhatsApp
 * number. Returns a deliberately flat result (see `RequestOtpResult`).
 */
export async function requestOtpChallenge(
  input: RequestOtpInput
): Promise<RequestOtpResult> {
  if (!isOtpConfigured()) {
    return {
      ok: false,
      challengeId: "",
      expiresAt: "",
      delivered: false,
      reason: "disabled",
    };
  }

  const { identity } = input;
  // Unknown phone → behave exactly like the happy path but send nothing.
  if (!identity.verified || !identity.agencyId || !identity.phone) {
    return {
      ok: true,
      challengeId: "",
      expiresAt: "",
      delivered: false,
      reason: "unknown_number",
    };
  }

  const since = new Date(Date.now() - OTP_PHONE_WINDOW_MS);
  const recent = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(assistantOtpChallenges)
    .where(
      and(
        eq(assistantOtpChallenges.phone, identity.phone),
        gte(assistantOtpChallenges.createdAt, since)
      )
    );

  if ((recent[0]?.count ?? 0) >= OTP_PHONE_LIMIT) {
    return {
      ok: false,
      challengeId: "",
      expiresAt: "",
      delivered: false,
      reason: "rate_limited",
    };
  }

  const challengeId = `otp-${crypto.randomUUID()}`;
  const code = generateOtpCode();
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);

  // Persist the role/scope proved by the phone at issue time. Verification
  // copies these forward, so the session can never be upgraded later.
  await db.insert(assistantOtpChallenges).values({
    id: challengeId,
    agencyId: identity.agencyId,
    phone: identity.phone,
    codeHash: hashCode(challengeId, code),
    attempts: 0,
    maxAttempts: OTP_MAX_ATTEMPTS,
    status: "pending",
    role: identity.role,
    tenantId: identity.tenantId,
    landlordName: identity.landlordName,
    actorName: identity.actorName,
    sessionTokenHash: "",
    expiresAt,
  });

  const minutes = Math.round(OTP_TTL_MS / 60000);
  const sender = (input.agencyName ?? "").trim();
  let delivered = false;
  try {
    const send = await sendWhatsAppText({
      agencyId: identity.agencyId,
      to: identity.phone,
      body: `${sender ? `${sender} security check` : "Security check"}: your code is ${code}. It expires in ${minutes} minutes. Never share this code — our desk will never ask for it.`,
      // The one-time code is a secret: it is never written to the delivery
      // log preview or persisted as a retryable queue payload. The real body
      // goes only to Meta.
      bodyPreview: "[verification code — redacted]",
      relatedId: challengeId,
      // A one-time code is never queued for a later retry; request a fresh code.
      skipQueue: true,
      // OTP is a live send: a sandbox-only channel must refuse it, exactly as
      // the Scout and desk OTP paths do.
      kind: "otp",
    });
    delivered = send.status === "sent";
  } catch (error) {
    // Delivery problems must not surface as a 500 — the visitor is told to
    // call the desk, and the challenge simply stays unused until it expires.
    console.error("[assistant/otp] delivery failed", error);
    delivered = false;
  }

  return {
    ok: true,
    // The challenge id is only returned to a caller that already knows the
    // phone; it is useless without the code.
    challengeId,
    expiresAt: expiresAt.toISOString(),
    delivered,
    reason: delivered ? undefined : "send_failed",
  };
}

export interface VerifyOtpResult {
  ok: boolean;
  /** Present only on success. Set as an httpOnly cookie by the route. */
  sessionToken: string;
  identity: AssistantIdentity | null;
  reason?:
    | "not_configured"
    | "not_found"
    | "expired"
    | "locked"
    | "mismatch"
    | "already_used";
  attemptsRemaining: number;
}

/**
 * Verifies a submitted code and mints a session token.
 *
 * `challengeId` is untrusted input, but it only selects a row: the code still
 * has to match that row's HMAC, and the row's stored scope is what gets used.
 */
export async function verifyOtpChallenge(input: {
  challengeId: string;
  code: string;
}): Promise<VerifyOtpResult> {
  if (!isOtpConfigured()) {
    return {
      ok: false,
      sessionToken: "",
      identity: null,
      reason: "not_configured",
      attemptsRemaining: 0,
    };
  }

  const challengeId = (input.challengeId ?? "").trim();
  const code = (input.code ?? "").replace(/\D+/g, "").slice(0, OTP_CODE_LENGTH);

  const [row] = await db
    .select()
    .from(assistantOtpChallenges)
    .where(eq(assistantOtpChallenges.id, challengeId))
    .limit(1);

  if (!row) {
    return {
      ok: false,
      sessionToken: "",
      identity: null,
      reason: "not_found",
      attemptsRemaining: 0,
    };
  }

  if (row.status === "verified") {
    return {
      ok: false,
      sessionToken: "",
      identity: null,
      reason: "already_used",
      attemptsRemaining: 0,
    };
  }

  if (row.status === "locked" || row.attempts >= row.maxAttempts) {
    return {
      ok: false,
      sessionToken: "",
      identity: null,
      reason: "locked",
      attemptsRemaining: 0,
    };
  }

  if (row.expiresAt.getTime() <= Date.now()) {
    await db
      .update(assistantOtpChallenges)
      .set({ status: "expired", updatedAt: new Date() })
      .where(eq(assistantOtpChallenges.id, row.id));
    return {
      ok: false,
      sessionToken: "",
      identity: null,
      reason: "expired",
      attemptsRemaining: 0,
    };
  }

  if (!code || !safeEqualHex(hashCode(row.id, code), row.codeHash)) {
    const attempts = row.attempts + 1;
    const locked = attempts >= row.maxAttempts;
    await db
      .update(assistantOtpChallenges)
      .set({
        attempts,
        status: locked ? "locked" : "pending",
        updatedAt: new Date(),
      })
      .where(eq(assistantOtpChallenges.id, row.id));
    return {
      ok: false,
      sessionToken: "",
      identity: null,
      reason: "mismatch",
      attemptsRemaining: Math.max(0, row.maxAttempts - attempts),
    };
  }

  const sessionToken = crypto.randomBytes(32).toString("hex");
  const sessionExpiresAt = new Date(Date.now() + OTP_SESSION_TTL_MS);

  await db
    .update(assistantOtpChallenges)
    .set({
      status: "verified",
      sessionTokenHash: hashSessionToken(sessionToken),
      sessionExpiresAt,
      updatedAt: new Date(),
    })
    .where(eq(assistantOtpChallenges.id, row.id));

  return {
    ok: true,
    sessionToken,
    attemptsRemaining: Math.max(0, row.maxAttempts - row.attempts),
    identity: {
      verified: true,
      source: "otp",
      agencyId: row.agencyId,
      role: (row.role as AssistantRole) ?? "guest",
      actorName: row.actorName,
      landlordName: row.landlordName,
      tenantId: row.tenantId,
      staffUserId: "",
      staffRole: "",
      phone: row.phone,
      scopeSummary: `OTP-verified (${row.phone})`,
    },
  };
}

/**
 * Resolves a stored session cookie back into an identity.
 * Returns null for anything revoked, expired or unknown.
 */
export async function resolveOtpSessionIdentity(
  sessionToken: string
): Promise<AssistantIdentity | null> {
  const token = (sessionToken ?? "").trim();
  if (!token || token.length < 32) return null;

  const [row] = await db
    .select()
    .from(assistantOtpChallenges)
    .where(
      and(
        eq(assistantOtpChallenges.sessionTokenHash, hashSessionToken(token)),
        eq(assistantOtpChallenges.status, "verified")
      )
    )
    .limit(1);

  if (!row) return null;
  if (!row.sessionExpiresAt || row.sessionExpiresAt.getTime() <= Date.now()) {
    return null;
  }

  return {
    verified: true,
    source: "otp",
    agencyId: row.agencyId,
    role: (row.role as AssistantRole) ?? "guest",
    actorName: row.actorName,
    landlordName: row.landlordName,
    tenantId: row.tenantId,
    staffUserId: "",
    staffRole: "",
    phone: row.phone,
    scopeSummary: `OTP session (${row.phone})`,
  };
}

/** Revokes an OTP session (used by "log me out of the desk"). */
export async function revokeOtpSession(sessionToken: string): Promise<void> {
  const token = (sessionToken ?? "").trim();
  if (!token) return;
  await db
    .update(assistantOtpChallenges)
    .set({ status: "expired", updatedAt: new Date() })
    .where(eq(assistantOtpChallenges.sessionTokenHash, hashSessionToken(token)));
}
