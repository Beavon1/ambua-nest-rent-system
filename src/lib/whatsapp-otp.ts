/**
 * WhatsApp OTP step-up for inbound conversations.
 *
 * WHY THIS EXISTS
 *
 *   A phone number that sends us a message is proved — but *which* account it
 *   opens is not always obvious. Inside one agency a number can match more than
 *   one tenancy (a family line, a re-let unit, a mistyped record), or Meta can
 *   hand us a Business-Scoped User ID (BSUID) with no phone at all. In those
 *   cases the desk must not guess: it sends a 4-digit code to the handset and
 *   releases the account only when the code comes back.
 *
 * SECURITY CONTRACT
 *
 *   • The code is stored as an HMAC over
 *     `(challengeId, agencyId, phoneE164, tenantId, code)`, keyed by
 *     `WHATSAPP_OTP_HMAC_KEY`. A 4-digit code has a 10,000-value space, so an
 *     unkeyed digest is reversible from a database dump; an HMAC is not.
 *   • `WHATSAPP_OTP_HMAC_KEY` is NEVER the token-encryption key
 *     (`WHATSAPP_TOKEN_ENC_KEY`, see `whatsapp-token-crypto.ts`) and never the
 *     webhook app secret. Each module refuses a shared value.
 *   • Every challenge is bound to `(agency_id, phone_e164, tenant_id)`, so a
 *     code minted in one workspace — or for one tenant — cannot unlock another.
 *   • Attempts are capped, codes expire in 10 minutes, and issuance is rate
 *     limited per number so nobody can use us as an SMS/WhatsApp bomb.
 *   • Missing key ⇒ the feature fails CLOSED: no challenge is issued and the
 *     desk keeps its public, non-financial answers.
 *
 * The decision helpers are pure (`evaluateOtpAttempt`, `decideOtpStepUp`,
 * `hashWhatsAppOtpCode`) so `tsx --test` can pin them without a database.
 */
import crypto from "crypto";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { whatsappOtpChallenges } from "@/db/schema";

export const WHATSAPP_OTP_KEY_ENV = "WHATSAPP_OTP_HMAC_KEY";
export const WHATSAPP_OTP_CODE_LENGTH = 4;
export const WHATSAPP_OTP_TTL_MS = 10 * 60 * 1000;
export const WHATSAPP_OTP_MAX_ATTEMPTS = 5;
/** Max challenges per (agency, phone) inside the window. */
export const WHATSAPP_OTP_PHONE_LIMIT = 3;
export const WHATSAPP_OTP_PHONE_WINDOW_MS = 10 * 60 * 1000;
export const MIN_OTP_KEY_LENGTH = 32;

type Env = Record<string, string | undefined>;

function envOf(env?: Env): Env {
  return env ?? process.env;
}

/** Secrets an OTP HMAC key must never equal. */
export const FORBIDDEN_OTP_KEY_ENVS = [
  "WHATSAPP_TOKEN_ENC_KEY",
  "META_APP_SECRET",
  "WHATSAPP_APP_SECRET",
  "WHATSAPP_CONFIG_KEY",
  "ASSISTANT_OTP_SECRET",
] as const;

export interface OtpKeyStatus {
  available: boolean;
  reason: string;
}

/**
 * Whether the WhatsApp OTP gate can run. `reason` names the variable and never
 * the value, so it is safe to log.
 */
export function whatsappOtpKeyStatus(env?: Env): OtpKeyStatus {
  const map = envOf(env);
  const material = (map[WHATSAPP_OTP_KEY_ENV] ?? "").trim();
  if (!material) {
    return {
      available: false,
      reason: `${WHATSAPP_OTP_KEY_ENV} is not configured; WhatsApp OTP step-up is off.`,
    };
  }
  if (material.length < MIN_OTP_KEY_LENGTH) {
    return {
      available: false,
      reason: `${WHATSAPP_OTP_KEY_ENV} is shorter than ${MIN_OTP_KEY_LENGTH} characters.`,
    };
  }
  for (const name of FORBIDDEN_OTP_KEY_ENVS) {
    const other = (map[name] ?? "").trim();
    if (other && other === material) {
      return {
        available: false,
        reason: `${WHATSAPP_OTP_KEY_ENV} must not reuse ${name}; use a dedicated secret.`,
      };
    }
  }
  return { available: true, reason: "" };
}

export function whatsappOtpConfigured(env?: Env): boolean {
  return whatsappOtpKeyStatus(env).available;
}

/**
 * Normalises a Kenyan mobile number to `+2547XXXXXXXX` / `+2541XXXXXXXX`.
 * Returns "" when the input cannot be a Kenyan mobile, so callers fail closed
 * instead of sending a code into the void.
 */
export function normalizePhoneE164(raw: string | null | undefined): string {
  const digits = (raw ?? "").replace(/\D+/g, "");
  if (!digits) return "";
  const national = digits.startsWith("254")
    ? digits.slice(3)
    : digits.startsWith("0")
      ? digits.slice(1)
      : digits;
  if (national.length !== 9) return "";
  if (!national.startsWith("7") && !national.startsWith("1")) return "";
  return `+254${national}`;
}

/** The binding a challenge belongs to. Never guess it — always pass it in. */
export function otpChallengeBinding(input: {
  agencyId: string;
  phoneE164: string;
  tenantId?: string;
}): string {
  return [input.agencyId.trim(), input.phoneE164.trim(), (input.tenantId ?? "").trim()].join("|");
}

/**
 * HMAC of the code over the full binding.
 *
 * Binding the agency, phone and tenant into the MAC means a code copied from
 * one challenge can never verify another — even with the same digits.
 */
export function hashWhatsAppOtpCode(
  input: {
    challengeId: string;
    agencyId: string;
    phoneE164: string;
    tenantId?: string;
    code: string;
  },
  env?: Env
): string {
  const secret = (envOf(env)[WHATSAPP_OTP_KEY_ENV] ?? "").trim();
  if (!secret) return "";
  const payload = [
    "ambua-wa-otp:v1",
    input.challengeId,
    otpChallengeBinding({
      agencyId: input.agencyId,
      phoneE164: input.phoneE164,
      tenantId: input.tenantId,
    }),
    (input.code ?? "").trim(),
  ].join("\n");
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

/** Constant-time hex comparison; a length mismatch short-circuits. */
export function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a ?? "", "utf8");
  const right = Buffer.from(b ?? "", "utf8");
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function generateWhatsAppOtpCode(): string {
  const max = 10 ** WHATSAPP_OTP_CODE_LENGTH;
  return String(crypto.randomInt(0, max)).padStart(WHATSAPP_OTP_CODE_LENGTH, "0");
}

export type OtpStatus = "pending" | "verified" | "expired" | "locked";
export type OtpOutcome = "verified" | "invalid" | "expired" | "locked" | "no_challenge";

export interface OtpAttemptInput {
  status: string;
  attempts: number;
  maxAttempts: number;
  expiresAt: Date | string;
  nowMs?: number;
  /** TRUE when the submitted digits produced the stored HMAC. */
  codeMatches: boolean;
}

export interface OtpAttemptResult {
  outcome: OtpOutcome;
  /** Attempts consumed after this one (never above `maxAttempts`). */
  attempts: number;
  /** Next status to persist. */
  status: OtpStatus;
  /** TRUE when this attempt burns the challenge. */
  lock: boolean;
  attemptsLeft: number;
}

/**
 * The whole attempt state machine, pure.
 *
 * Order matters: an already-locked challenge stays locked, an expired one is
 * expired even if the digits are right (that is what "expires" means), and a
 * wrong digit consumes an attempt — the last one locks.
 */
export function evaluateOtpAttempt(input: OtpAttemptInput): OtpAttemptResult {
  const maxAttempts = Math.max(1, Math.trunc(input.maxAttempts) || WHATSAPP_OTP_MAX_ATTEMPTS);
  const attempts = Math.max(0, Math.trunc(input.attempts) || 0);
  const now = input.nowMs ?? Date.now();
  const expiresMs =
    input.expiresAt instanceof Date
      ? input.expiresAt.getTime()
      : Date.parse(String(input.expiresAt));

  if (input.status === "locked") {
    return { outcome: "locked", attempts, status: "locked", lock: true, attemptsLeft: 0 };
  }
  if (input.status === "verified") {
    return { outcome: "verified", attempts, status: "verified", lock: false, attemptsLeft: 0 };
  }
  if (Number.isFinite(expiresMs) && expiresMs <= now) {
    return {
      outcome: "expired",
      attempts,
      status: "expired",
      lock: false,
      attemptsLeft: Math.max(0, maxAttempts - attempts),
    };
  }
  if (input.codeMatches) {
    return {
      outcome: "verified",
      attempts,
      status: "verified",
      lock: false,
      attemptsLeft: Math.max(0, maxAttempts - attempts),
    };
  }
  const consumed = Math.min(maxAttempts, attempts + 1);
  const lock = consumed >= maxAttempts;
  return {
    outcome: "invalid",
    attempts: consumed,
    status: lock ? "locked" : "pending",
    lock,
    attemptsLeft: Math.max(0, maxAttempts - consumed),
  };
}

export type StepUpAction = "proceed" | "step_up" | "deny";

export interface StepUpDecisionInput {
  /** TRUE when a credential already proved the caller's account scope. */
  verified: boolean;
  role: string;
  /** Resolved tenant scope ("" for staff/landlord/unlinked senders). */
  tenantId: string;
  /** How many tenancies inside THIS agency share the number/BSUID. */
  matchCount: number;
  /** TRUE when the caller is not a tenant and needs no tenant step-up. */
  staffMatched: boolean;
  otpConfigured: boolean;
  /** Sandbox channels never send live codes or balances to real customers. */
  sandboxOnly: boolean;
}

export interface StepUpDecision {
  action: StepUpAction;
  reason:
    | ""
    | "sandbox_only"
    | "otp_unavailable"
    | "ambiguous_account"
    | "unlinked_account"
    | "already_verified";
  /** Human-readable English line the desk may send for this decision. */
  message: string;
}

/**
 * Decides whether an inbound sender can reach account data now, needs a
 * one-time code, or must be refused.
 *
 * Pure on purpose: the webhook, the tool layer and the tests all share this one
 * decision, so "verified" can never mean two different things in two places.
 */
export function decideOtpStepUp(input: StepUpDecisionInput): StepUpDecision {
  if (input.sandboxOnly) {
    return {
      action: "deny",
      reason: "sandbox_only",
      message:
        "This workspace is running in sandbox mode, so I cannot send account details or codes from this number. Please contact the office directly.",
    };
  }
  // A single match inside the agency is unambiguous: the number itself is the
  // credential, exactly as it is on WhatsApp.
  if (input.verified && (input.staffMatched || input.matchCount <= 1)) {
    return { action: "proceed", reason: "already_verified", message: "" };
  }
  if (!input.otpConfigured) {
    return {
      action: "deny",
      reason: "otp_unavailable",
      message:
        "I am not able to verify this number right now. Please contact the office so a member of the team can help you directly.",
    };
  }
  if (input.matchCount > 1) {
    return {
      action: "step_up",
      reason: "ambiguous_account",
      message:
        "More than one account matches this number, so I have sent a 4-digit code to it. Please reply with that code and I will continue.",
    };
  }
  return {
    action: "step_up",
    reason: "unlinked_account",
    message:
      "To protect your account, I have sent a 4-digit code to this number. Please reply with the code so I can help you with your own details.",
  };
}

export interface IssuedOtp {
  ok: boolean;
  challengeId: string;
  /** Present for the caller to hand to `sendWhatsAppText`; never logged. */
  code: string;
  expiresAt: string;
  reason?: "not_configured" | "rate_limited" | "invalid_phone";
}

/**
 * Issues and persists one challenge. The plaintext code is returned to the
 * caller so it can be sent over the agency's own WhatsApp channel; only the
 * HMAC is stored.
 */
export async function issueWhatsAppOtpChallenge(input: {
  agencyId: string;
  phoneE164: string;
  tenantId?: string;
  env?: Env;
}): Promise<IssuedOtp> {
  const status = whatsappOtpKeyStatus(input.env);
  if (!status.available) {
    return { ok: false, challengeId: "", code: "", expiresAt: "", reason: "not_configured" };
  }
  const phoneE164 = normalizePhoneE164(input.phoneE164);
  if (!phoneE164) {
    return { ok: false, challengeId: "", code: "", expiresAt: "", reason: "invalid_phone" };
  }

  const since = new Date(Date.now() - WHATSAPP_OTP_PHONE_WINDOW_MS);
  const [recent] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(whatsappOtpChallenges)
    .where(
      and(
        eq(whatsappOtpChallenges.agencyId, input.agencyId),
        eq(whatsappOtpChallenges.phoneE164, phoneE164),
        gte(whatsappOtpChallenges.createdAt, since)
      )
    );
  if ((recent?.count ?? 0) >= WHATSAPP_OTP_PHONE_LIMIT) {
    return { ok: false, challengeId: "", code: "", expiresAt: "", reason: "rate_limited" };
  }

  const challengeId = crypto.randomUUID();
  const code = generateWhatsAppOtpCode();
  const tenantId = (input.tenantId ?? "").trim();
  const codeHash = hashWhatsAppOtpCode(
    { challengeId, agencyId: input.agencyId, phoneE164, tenantId, code },
    input.env
  );
  const expiresAt = new Date(Date.now() + WHATSAPP_OTP_TTL_MS);

  await db.insert(whatsappOtpChallenges).values({
    id: challengeId,
    agencyId: input.agencyId,
    phoneE164,
    tenantId,
    codeHash,
    attempts: 0,
    maxAttempts: WHATSAPP_OTP_MAX_ATTEMPTS,
    status: "pending",
    expiresAt,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  return { ok: true, challengeId, code, expiresAt: expiresAt.toISOString() };
}

export interface VerifiedOtp {
  outcome: OtpOutcome;
  challengeId: string;
  tenantId: string;
  attemptsLeft: number;
}

/**
 * Verifies a submitted code against the newest challenge bound to this
 * `(agencyId, phoneE164)`. Lockout, expiry and attempts are persisted.
 */
export async function verifyWhatsAppOtpChallenge(input: {
  agencyId: string;
  phoneE164: string;
  code: string;
  nowMs?: number;
  env?: Env;
}): Promise<VerifiedOtp> {
  const empty: VerifiedOtp = {
    outcome: "no_challenge",
    challengeId: "",
    tenantId: "",
    attemptsLeft: 0,
  };
  if (!whatsappOtpKeyStatus(input.env).available) return empty;
  const phoneE164 = normalizePhoneE164(input.phoneE164);
  if (!phoneE164) return empty;

  const [row] = await db
    .select()
    .from(whatsappOtpChallenges)
    .where(
      and(
        eq(whatsappOtpChallenges.agencyId, input.agencyId),
        eq(whatsappOtpChallenges.phoneE164, phoneE164),
        eq(whatsappOtpChallenges.status, "pending")
      )
    )
    .orderBy(desc(whatsappOtpChallenges.createdAt))
    .limit(1);
  if (!row) return empty;

  const expected = hashWhatsAppOtpCode(
    {
      challengeId: row.id,
      agencyId: row.agencyId,
      phoneE164: row.phoneE164,
      tenantId: row.tenantId,
      code: (input.code ?? "").trim(),
    },
    input.env
  );
  const result = evaluateOtpAttempt({
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    expiresAt: row.expiresAt,
    nowMs: input.nowMs,
    codeMatches: safeEqualHex(expected, row.codeHash),
  });

  await db
    .update(whatsappOtpChallenges)
    .set({
      attempts: result.attempts,
      status: result.status,
      lockedAt: result.status === "locked" ? new Date(input.nowMs ?? Date.now()) : row.lockedAt,
      updatedAt: new Date(),
    })
    .where(eq(whatsappOtpChallenges.id, row.id));

  return {
    outcome: result.outcome,
    challengeId: row.id,
    tenantId: result.outcome === "verified" ? row.tenantId : "",
    attemptsLeft: result.attemptsLeft,
  };
}

/** TRUE when the message is a 4-digit code (a step-up reply, not a question). */
export function looksLikeOtpCode(body: string): boolean {
  return new RegExp(`^\\s*\\d{${WHATSAPP_OTP_CODE_LENGTH}}\\s*$`).test(body ?? "");
}
