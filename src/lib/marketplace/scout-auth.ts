/**
 * Server-only Scout password and phone-verification primitives.
 *
 * A verification row never contains the plaintext code. The code exists only in
 * this module long enough to hand the same value to SMS and WhatsApp once. Each
 * channel is claimed with an atomic status update before its provider call, so
 * a repeated request cannot send a second message for the same row.
 */
import crypto from "crypto";
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  ne,
  sql,
} from "drizzle-orm";
import { db } from "@/db";
import {
  authSessions,
  marketplaceAgents,
  registrationVerifications,
  type MarketplaceAgentRow,
  type RegistrationVerificationRow,
} from "@/db/schema";
import { hashPassword, verifyPassword } from "@/lib/agency-auth";
import { normalizeKenyanPhone } from "@/lib/phone";
import { validateOutboundUrl } from "@/lib/platform-billing-security";
import { checkRateLimit } from "@/lib/rate-limit";
import { sendWhatsAppTemplate, sendWhatsAppText } from "@/lib/whatsapp-send";

export const SCOUT_VERIFICATION_TTL_MS = 15 * 60 * 1000;
export const SCOUT_VERIFICATION_CODE_LENGTH = 6;
export const SCOUT_VERIFICATION_RATE_LIMIT = 3;
export const SCOUT_VERIFICATION_RATE_WINDOW_MS = 15 * 60 * 1000;

/**
 * Scout OTP rate-limit keys (in-memory `checkRateLimit` / `checkFailureRateLimit`).
 * Each key's identity is listed so an operator can tell what is being throttled.
 *
 * - `scout-register`               identity: client IP            — public registration
 * - `scout-verify-request`         identity: client IP            — every code-submit request (30 / 5 min)
 * - `scout-verify`                 identity: client IP            — failed code attempts (10 / 15 min)
 * - `scout-verify-resend`          identity: `${ip}:${phone}`     — public "send a new code" recovery (5 / 15 min)
 * - `scout-verification-${purpose}` identity: agent id            — codes issued per agent (3 / 15 min)
 * - `scout-admin-reset-${purpose}`  identity: agent id            — admin-issued reset tokens
 */
/** Allow an in-flight dual-channel dispatch to finish before recovering it. */
export const SCOUT_DELIVERY_RECOVERY_AFTER_MS = 60_000;

/**
 * TEMPORARY SUPPORT BYPASS — `SKIP_SCOUT_LOGIN_OTP`.
 *
 * `SKIP_SCOUT_LOGIN_OTP=true` (set on Render) is a temporary, fail-closed
 * support switch. It exists ONLY until live SMS OTP delivery is verified
 * end-to-end. Once delivery is confirmed we will revoke every trusted-bypass
 * grant, remove this env flag and delete every branch that reads it. It never
 * overrides suspension, invalid credentials, rate limits or anti-scam hard
 * blocks — it only skips the phone-confirmation OTP challenge.
 */
export function scoutLoginOtpBypassEnabled(): boolean {
  return process.env.SKIP_SCOUT_LOGIN_OTP === "true";
}

/**
 * TEMPORARY: the no-OTP reset path is active only while
 * `SKIP_SCOUT_LOGIN_OTP=true` AND the target scout carries an explicit
 * `trustedBypass` grant made from the admin console. Non-bypassed scouts keep
 * the normal 6-digit SMS/WhatsApp OTP enforcement.
 */
export function scoutTrustedResetBypassActive(agent: Pick<MarketplaceAgentRow, "trustedBypass">): boolean {
  return scoutLoginOtpBypassEnabled() && agent.trustedBypass === true;
}

/** Lifetime of an admin-issued one-time reset link (short-lived by design). */
export const SCOUT_ADMIN_RESET_TTL_MS = 30 * 60 * 1000;
/** Admin support re-issues links more often than a scout would request codes. */
export const SCOUT_ADMIN_RESET_RATE_LIMIT = 5;

export type ScoutVerificationPurpose = "registration" | "password_reset" | "set_password";
export type ScoutRecoveryPurpose = Exclude<ScoutVerificationPurpose, "registration">;
export type ScoutDeliveryStatus = "pending" | "sending" | "sent" | "failed" | "skipped_duplicate";

export interface ScoutDeliverySummary {
  sms: ScoutDeliveryStatus | string;
  whatsapp: ScoutDeliveryStatus | string;
  smsError: string;
  whatsappError: string;
  smsProviderId: string;
  whatsappProviderId: string;
  alreadyDispatched: boolean;
}

export interface ScoutVerificationIssueResult {
  verification: RegistrationVerificationRow;
  /** False when an active row already existed; no second code was dispatched. */
  created: boolean;
  alreadyIssued: boolean;
  delivery: ScoutDeliverySummary;
}

export class ScoutVerificationRateLimitError extends Error {
  retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super("Too many verification codes were requested. Please wait and try again.");
    this.name = "ScoutVerificationRateLimitError";
    this.retryAfterMs = retryAfterMs;
  }
}

/** Numeric codes are easy to read aloud over SMS and WhatsApp. */
export function generateScoutVerificationCode(): string {
  const upper = 10 ** SCOUT_VERIFICATION_CODE_LENGTH;
  return crypto.randomInt(0, upper).toString().padStart(SCOUT_VERIFICATION_CODE_LENGTH, "0");
}

/** Only the digest is persisted; use the same canonicalization at verification. */
export function hashScoutVerificationCode(raw: string): string {
  return crypto.createHash("sha256").update((raw ?? "").trim()).digest("hex");
}

export function hashScoutPassword(password: string): string {
  return hashPassword(password);
}

export function verifyScoutPassword(password: string, stored: string): boolean {
  return verifyPassword(password, stored);
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function deliveryFromRow(
  row: RegistrationVerificationRow,
  alreadyDispatched = false
): ScoutDeliverySummary {
  return {
    sms: row.smsStatus,
    whatsapp: row.whatsappStatus,
    smsError: row.smsError,
    whatsappError: row.whatsappError,
    smsProviderId: row.smsProviderId,
    whatsappProviderId: row.whatsappProviderId,
    alreadyDispatched,
  };
}

/** Redact a code if a provider accidentally echoes the request in its response. */
function redactCode(value: string, code: string): string {
  return (value ?? "").split(code).join("[REDACTED]").slice(0, 400);
}

interface ProviderResult {
  ok: boolean;
  providerId: string;
  error: string;
}

/**
 * SMS uses the deployment's existing outbound webhook pattern. No gateway is a
 * configuration error, not a reason to invent a login bypass or expose a code.
 */
async function sendScoutSms(input: {
  to: string;
  message: string;
  purpose: ScoutVerificationPurpose;
  verificationId: string;
}): Promise<ProviderResult> {
  const gatewayUrl =
    process.env.SCOUT_SMS_GATEWAY_URL?.trim() ||
    process.env.SMS_GATEWAY_URL?.trim() ||
    process.env.BILLING_REMINDER_SMS_URL?.trim() ||
    "";
  const token =
    process.env.SCOUT_SMS_GATEWAY_TOKEN?.trim() ||
    process.env.SMS_GATEWAY_TOKEN?.trim() ||
    process.env.BILLING_REMINDER_SMS_TOKEN?.trim() ||
    "";
  if (!gatewayUrl) {
    return { ok: false, providerId: "", error: "SMS gateway is not configured" };
  }
  const urlCheck = validateOutboundUrl(gatewayUrl);
  if (!urlCheck.ok) {
    return { ok: false, providerId: "", error: `SMS gateway URL rejected: ${urlCheck.reason}` };
  }
  try {
    const response = await fetch(gatewayUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        to: `+${input.to}`,
        message: input.message,
        subject: "Ambua Nest Realty Scout verification",
        purpose: input.purpose,
        verificationId: input.verificationId,
      }),
    });
    const providerText = (await response.text().catch(() => "")).slice(0, 2_000);
    let providerId = "";
    if (response.ok) {
      try {
        const payload = JSON.parse(providerText) as { id?: unknown; messageId?: unknown; sid?: unknown };
        const candidate = payload.id ?? payload.messageId ?? payload.sid;
        providerId = typeof candidate === "string" || typeof candidate === "number" ? String(candidate) : "";
      } catch {
        // Gateways may return plain text or no body. Never persist that raw
        // response: it can echo the one-time code back to the audit table.
      }
    }
    return {
      ok: response.ok,
      providerId,
      error: response.ok ? "" : `SMS gateway HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      ok: false,
      providerId: "",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function verificationMessage(purpose: ScoutVerificationPurpose, code: string): string {
  const label =
    purpose === "registration"
      ? "Scout registration"
      : purpose === "set_password"
        ? "Set your Scout password"
        : "Reset your Scout password";
  return `${label}: your Ambua Nest Realty code is ${code}. It expires in 15 minutes and can be used once. Do not share it.`;
}

async function sendScoutWhatsApp(
  row: RegistrationVerificationRow,
  message: string,
  code: string
): Promise<ProviderResult> {
  // Resolve the scout's workspace once. Both the template and free-text paths
  // must use this agency's own WABA; the marketplace's platform sender is not
  // an OTP fallback and must never be used for a verification secret.
  const [agent] = await db
    .select({ agencyId: marketplaceAgents.agencyId })
    .from(marketplaceAgents)
    .where(eq(marketplaceAgents.id, row.agentId))
    .limit(1);
  if (!agent) return { ok: false, providerId: "", error: "Scout workspace not found" };

  const templateName =
    process.env.WHATSAPP_TEMPLATE_SCOUT_VERIFICATION?.trim() ||
    process.env.SCOUT_WHATSAPP_TEMPLATE?.trim() ||
    "";
  if (templateName) {
    // New phone numbers normally have no 24-hour customer-service window, so
    // an approved Utility template is the reliable first choice. The preview
    // stored by the shared delivery log is redacted; the code is only a Meta
    // template parameter and is never written to our message body log.
    // Meta Authentication template payload: the code is the body `{{1}}`
    // parameter and the copy-code button parameter. Set
    // WHATSAPP_SCOUT_OTP_COPY_CODE_BUTTON=false only if the approved template
    // has no copy-code button (Meta rejects a button component it lacks).
    const copyCodeButton =
      process.env.WHATSAPP_SCOUT_OTP_COPY_CODE_BUTTON?.trim().toLowerCase() === "false"
        ? undefined
        : { code };
    const result = await sendWhatsAppTemplate({
      agencyId: agent.agencyId,
      // wa_id: Kenyan E.164 digits without "+" (0718654762 -> 254718654762).
      to: row.whatsappPhone || row.phone,
      templateName,
      languageCode: "en",
      bodyParameters: [code],
      copyCodeButton,
      bodyPreview: "[Scout verification code — redacted]",
      relatedType: "notice",
      relatedId: row.id,
      // A one-time code is never queued for a later retry; request a fresh code.
      skipQueue: true,
      // OTP is a live send on a sandbox channel, even when it uses a template.
      kind: "otp",
    });
    if (result.status === "sent") {
      return { ok: true, providerId: result.waMessageId ?? "", error: "" };
    }
    /**
     * FALLBACK on Meta error 100 (Invalid parameter): the template itself was
     * rejected — a stale/un-approved template name or a missing copy-code
     * button — which is a payload problem, not a delivery-window problem. Try
     * the free-text path once: when the scout is inside the 24-hour window
     * (they just messaged us) the code goes through; when the window is closed
     * the text attempt fails with 131047 and is recorded, exactly as before.
     */
    if (result.errorCode !== 100) {
      return {
        ok: false,
        providerId: result.waMessageId ?? "",
        error: result.error || `WhatsApp ${result.status}`,
      };
    }
  }

  // No approved template: use the same tenant-scoped sender as every other
  // OTP. A redacted preview keeps the one-time code/reset link out of queue
  // and delivery-log previews; the real body is sent only to Meta.
  const result = await sendWhatsAppText({
    agencyId: agent.agencyId,
    to: row.whatsappPhone || row.phone,
    body: message,
    bodyPreview: "[Scout verification — redacted]",
    relatedType: "notice",
    relatedId: row.id,
    // Do not persist a one-time code as a retryable queue payload.
    skipQueue: true,
    kind: "otp",
  });
  return {
    ok: result.status === "sent",
    providerId: result.waMessageId ?? "",
    error: result.status === "sent" ? "" : result.error || `WhatsApp ${result.status}`,
  };
}

async function claimSms(row: RegistrationVerificationRow, now: Date): Promise<boolean> {
  const [claimed] = await db
    .update(registrationVerifications)
    .set({
      smsStatus: "sending",
      smsAttempts: sql`${registrationVerifications.smsAttempts} + 1`,
      updatedAt: now,
    })
    .where(and(eq(registrationVerifications.id, row.id), eq(registrationVerifications.smsStatus, "pending")))
    .returning({ id: registrationVerifications.id });
  return Boolean(claimed);
}

async function claimWhatsApp(row: RegistrationVerificationRow, now: Date): Promise<boolean> {
  const [claimed] = await db
    .update(registrationVerifications)
    .set({
      whatsappStatus: "sending",
      whatsappAttempts: sql`${registrationVerifications.whatsappAttempts} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(registrationVerifications.id, row.id),
        eq(registrationVerifications.whatsappStatus, "pending")
      )
    )
    .returning({ id: registrationVerifications.id });
  return Boolean(claimed);
}

async function finishSms(
  row: RegistrationVerificationRow,
  result: ProviderResult,
  code: string,
  now: Date
): Promise<void> {
  await db
    .update(registrationVerifications)
    .set({
      smsStatus: result.ok ? "sent" : "failed",
      smsProviderId: redactCode(result.providerId, code),
      ...(result.ok ? { smsSentAt: now } : {}),
      smsError: redactCode(result.error, code),
      updatedAt: now,
    })
    .where(eq(registrationVerifications.id, row.id));
}

async function finishWhatsApp(
  row: RegistrationVerificationRow,
  result: ProviderResult,
  code: string,
  now: Date
): Promise<void> {
  await db
    .update(registrationVerifications)
    .set({
      whatsappStatus: result.ok ? "sent" : "failed",
      whatsappProviderId: redactCode(result.providerId, code),
      ...(result.ok ? { whatsappSentAt: now } : {}),
      whatsappError: redactCode(result.error, code),
      updatedAt: now,
    })
    .where(eq(registrationVerifications.id, row.id));
}

/**
 * Dispatch one already-created row. The plaintext code is a required argument,
 * never a stored field. A channel in sending/sent/failed state is not retried;
 * support can explicitly issue a fresh code instead.
 */
export async function dispatchScoutVerification(
  row: RegistrationVerificationRow,
  code: string
): Promise<ScoutDeliverySummary> {
  const now = new Date();
  const message = verificationMessage(row.purpose as ScoutVerificationPurpose, code);
  let alreadyDispatched = false;

  if (await claimSms(row, now)) {
    const result = await sendScoutSms({
      to: row.phone,
      message,
      purpose: row.purpose as ScoutVerificationPurpose,
      verificationId: row.id,
    });
    await finishSms(row, result, code, new Date());
  } else {
    alreadyDispatched = true;
  }

  if (await claimWhatsApp(row, now)) {
    const result = await sendScoutWhatsApp(row, message, code).catch((error: unknown) => ({
      ok: false,
      providerId: "",
      error: error instanceof Error ? error.message : String(error),
    }));
    await finishWhatsApp(row, result, code, new Date());
  } else {
    alreadyDispatched = true;
  }

  const [current] = await db
    .select()
    .from(registrationVerifications)
    .where(eq(registrationVerifications.id, row.id))
    .limit(1);
  return deliveryFromRow(current ?? row, alreadyDispatched);
}

async function findActiveVerification(
  agentId: string,
  purpose: ScoutVerificationPurpose | ScoutRecoveryPurpose,
  now: Date
): Promise<RegistrationVerificationRow | null> {
  const [row] = await db
    .select()
    .from(registrationVerifications)
    .where(
      and(
        eq(registrationVerifications.agentId, agentId),
        eq(registrationVerifications.purpose, purpose),
        isNull(registrationVerifications.consumedAt),
        gt(registrationVerifications.expiresAt, now)
      )
    )
    .orderBy(desc(registrationVerifications.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Issue and dispatch a code. Existing active rows are reused without sending;
 * new rows have a stable idempotency key and a database-backed rate limit.
 */
export async function issueScoutVerification(input: {
  agent: MarketplaceAgentRow;
  purpose: ScoutVerificationPurpose;
  /** Force a fresh support/reset code instead of reusing an active row. */
  forceNew?: boolean;
  idempotencyKey?: string;
  now?: Date;
}): Promise<ScoutVerificationIssueResult> {
  const now = input.now ?? new Date();
  const agent = input.agent;
  if (!agent || agent.accountType !== "scout_only") {
    throw new Error("A scout_only agent is required for verification issuance");
  }
  if (!input.forceNew) {
    const active = await findActiveVerification(agent.id, input.purpose, now);
    if (active) {
      const bothChannelsFailed = active.smsStatus === "failed" && active.whatsappStatus === "failed";
      const smsFinal = active.smsStatus === "sent" || active.smsStatus === "failed";
      const whatsappFinal = active.whatsappStatus === "sent" || active.whatsappStatus === "failed";
      const incomplete = !smsFinal || !whatsappFinal;
      const stale = now.getTime() - active.updatedAt.getTime() > SCOUT_DELIVERY_RECOVERY_AFTER_MS;
      if (!bothChannelsFailed && (!incomplete || !stale)) {
        return {
          verification: active,
          created: false,
          alreadyIssued: true,
          delivery: deliveryFromRow(active, true),
        };
      }
      // Neither channel delivered the code, or a process died between the two
      // provider calls. Retire the incomplete row and issue one fresh code to
      // both channels. A concurrent caller reuses the new active row through
      // the idempotency conflict path instead of starting another dispatch.
      await db
        .update(registrationVerifications)
        .set({ consumedAt: now, expiresAt: now, updatedAt: now })
        .where(
          and(
            eq(registrationVerifications.agentId, agent.id),
            eq(registrationVerifications.purpose, input.purpose),
            isNull(registrationVerifications.consumedAt)
          )
        );
    }
  }

  const rate = checkRateLimit({
    key: `scout-verification-${input.purpose}`,
    identity: agent.id,
    limit: SCOUT_VERIFICATION_RATE_LIMIT,
    windowMs: SCOUT_VERIFICATION_RATE_WINDOW_MS,
  });
  if (!rate.ok) throw new ScoutVerificationRateLimitError(rate.retryAfterMs);

  const code = generateScoutVerificationCode();
  const codeHash = hashScoutVerificationCode(code);
  const expiresAt = new Date(now.getTime() + SCOUT_VERIFICATION_TTL_MS);
  const windowKey = Math.floor(now.getTime() / SCOUT_VERIFICATION_TTL_MS);
  const baseKey =
    input.idempotencyKey?.trim() || `${input.purpose}:${agent.id}:${windowKey}`;
  const idempotencyKey = input.forceNew
    ? `${baseKey}:support:${crypto.randomBytes(8).toString("hex")}`
    : baseKey;
  const id = `rv_${crypto.randomBytes(12).toString("hex")}`;
  const whatsappPhone = normalizeKenyanPhone(agent.whatsappPhone || agent.phone) || agent.phone;

  const values = {
    id,
    agentId: agent.id,
    phone: agent.phone,
    whatsappPhone,
    purpose: input.purpose,
    codeHash,
    expiresAt,
    consumedAt: null,
    idempotencyKey,
    smsStatus: "pending",
    whatsappStatus: "pending",
    smsProviderId: "",
    whatsappProviderId: "",
    smsError: "",
    whatsappError: "",
    smsAttempts: 0,
    whatsappAttempts: 0,
    createdAt: now,
    updatedAt: now,
  };

  let verification: RegistrationVerificationRow | undefined;
  let resolvedIdempotencyKey = idempotencyKey;
  // The window key makes concurrent first requests idempotent. If that key
  // belongs to an expired/consumed cycle, retry with a fresh key rather than
  // returning an unusable row or blocking a legitimate replacement code.
  for (let attempt = 0; attempt < 4 && !verification; attempt += 1) {
    const [inserted] = await db
      .insert(registrationVerifications)
      .values({ ...values, idempotencyKey: resolvedIdempotencyKey })
      .onConflictDoNothing()
      .returning();
    if (inserted) {
      verification = inserted;
      break;
    }

    const [existing] = await db
      .select()
      .from(registrationVerifications)
      .where(eq(registrationVerifications.idempotencyKey, resolvedIdempotencyKey))
      .limit(1);
    if (existing && !existing.consumedAt && existing.expiresAt.getTime() > now.getTime()) {
      // A concurrent request won the unique key. Reuse its row and never send
      // a second code, even if the losing request generated a different code.
      return {
        verification: existing,
        created: false,
        alreadyIssued: true,
        delivery: deliveryFromRow(existing, true),
      };
    }
    resolvedIdempotencyKey = `${baseKey}:retry:${crypto.randomBytes(8).toString("hex")}`;
  }
  if (!verification) {
    throw new Error("Verification idempotency conflict could not be resolved");
  }

  if (input.purpose === "registration") {
    await db
      .update(marketplaceAgents)
      .set({
        registrationCodeHash: codeHash,
        registrationCodeExpiresAt: expiresAt,
        registrationCodeConsumedAt: null,
        phoneVerifiedAt: null,
        updatedAt: now,
      })
      .where(eq(marketplaceAgents.id, agent.id));
  }

  const delivery = await dispatchScoutVerification(verification, code);
  const [current] = await db
    .select()
    .from(registrationVerifications)
    .where(eq(registrationVerifications.id, verification.id))
    .limit(1);
  return {
    verification: current ?? verification,
    created: true,
    alreadyIssued: false,
    delivery,
  };
}

/** Absolute, one-time reset link handed to the scout (support flow). */
export function scoutAdminResetUrl(input: {
  baseUrl: string;
  purpose: ScoutRecoveryPurpose;
  phone: string;
  token: string;
}): string {
  const base = input.baseUrl.replace(/\/+$/, "");
  const path = input.purpose === "set_password" ? "/scout/set-password" : "/scout/reset-password";
  const params = new URLSearchParams({ phone: `+${input.phone}`, token: input.token });
  return `${base}${path}?${params.toString()}`;
}

export interface ScoutAdminResetIssueResult {
  /** Plaintext one-time token. Returned exactly once, never persisted. */
  token: string;
  /** Absolute reset link embedding the token (safe to paste to the scout). */
  resetUrl: string;
  expiresAt: Date;
  delivery: ScoutDeliverySummary;
}

/**
 * Issue a fresh, high-entropy one-time reset TOKEN for a scout (support flow).
 *
 * Unlike {@link issueScoutVerification} (a 6-digit OTP to SMS/WhatsApp), this
 * creates a long random token stored hashed in the same one-time-code column
 * and dispatches the full reset LINK to both channels. Provider failures are
 * recorded per channel and NEVER thrown: support copies the link out of the
 * admin response and hands it to the scout manually when SMS is not wired or
 * WhatsApp Auth templates are blocked. Consuming it requires
 * `SKIP_SCOUT_LOGIN_OTP=true` plus a `trustedBypass` grant (temporary bypass —
 * see {@link scoutLoginOtpBypassEnabled}).
 *
 * The plaintext token is returned only to the authenticated platform-admin API
 * that issued it; it is never written in plaintext to the database, delivery
 * logs or audit rows.
 */
export async function issueScoutAdminResetToken(input: {
  agent: MarketplaceAgentRow;
  purpose: ScoutRecoveryPurpose;
  baseUrl: string;
  now?: Date;
}): Promise<ScoutAdminResetIssueResult> {
  const now = input.now ?? new Date();
  const agent = input.agent;
  if (!agent || agent.accountType !== "scout_only") {
    throw new Error("A scout_only agent is required for verification issuance");
  }

  const rate = checkRateLimit({
    key: `scout-admin-reset-${input.purpose}`,
    identity: agent.id,
    limit: SCOUT_ADMIN_RESET_RATE_LIMIT,
    windowMs: SCOUT_VERIFICATION_RATE_WINDOW_MS,
  });
  if (!rate.ok) throw new ScoutVerificationRateLimitError(rate.retryAfterMs);

  // Retire every active row for this purpose first so exactly one live secret
  // exists per scout + purpose at any moment (same recovery rule as above).
  await db
    .update(registrationVerifications)
    .set({ consumedAt: now, expiresAt: now, updatedAt: now })
    .where(
      and(
        eq(registrationVerifications.agentId, agent.id),
        eq(registrationVerifications.purpose, input.purpose),
        isNull(registrationVerifications.consumedAt)
      )
    );

  // 32+ URL-safe characters: unusable as a guessed code, unlike the 6-digit OTP.
  const token = crypto.randomBytes(24).toString("base64url");
  const codeHash = hashScoutVerificationCode(token);
  const expiresAt = new Date(now.getTime() + SCOUT_ADMIN_RESET_TTL_MS);
  const id = `rv_${crypto.randomBytes(12).toString("hex")}`;
  const whatsappPhone = normalizeKenyanPhone(agent.whatsappPhone || agent.phone) || agent.phone;
  const [verification] = await db
    .insert(registrationVerifications)
    .values({
      id,
      agentId: agent.id,
      phone: agent.phone,
      whatsappPhone,
      purpose: input.purpose,
      codeHash,
      expiresAt,
      consumedAt: null,
      // Admin support re-issues are explicitly fresh; the random suffix keeps
      // the unique idempotency key collision-free across attempts.
      idempotencyKey: `${input.purpose}:${agent.id}:admin:${crypto.randomBytes(8).toString("hex")}`,
      smsStatus: "pending",
      whatsappStatus: "pending",
      smsProviderId: "",
      whatsappProviderId: "",
      smsError: "",
      whatsappError: "",
      smsAttempts: 0,
      whatsappAttempts: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const resetUrl = scoutAdminResetUrl({
    baseUrl: input.baseUrl,
    purpose: input.purpose,
    phone: agent.phone,
    token,
  });
  const message = `Ambua Nest Realty password reset: open ${resetUrl} to choose your new password. The link is one-time and expires in 30 minutes. Do not share it.`;

  // Best-effort dual-channel dispatch, identical claim/finish protocol to
  // dispatchScoutVerification: a blocked WhatsApp template or an unconfigured
  // SMS gateway is recorded on the row and can never fail the admin action.
  if (await claimSms(verification, now)) {
    const result = await sendScoutSms({
      to: verification.phone,
      message,
      purpose: input.purpose,
      verificationId: verification.id,
    });
    await finishSms(verification, result, token, new Date());
  }
  if (await claimWhatsApp(verification, now)) {
    const result = await sendScoutWhatsApp(verification, message, resetUrl).catch((error: unknown) => ({
      ok: false,
      providerId: "",
      error: error instanceof Error ? error.message : String(error),
    }));
    await finishWhatsApp(verification, result, resetUrl, new Date());
  }

  const [current] = await db
    .select()
    .from(registrationVerifications)
    .where(eq(registrationVerifications.id, verification.id))
    .limit(1);
  return { token, resetUrl, expiresAt, delivery: deliveryFromRow(current ?? verification) };
}

export type ScoutConsumeResult =
  | { ok: true; verification: RegistrationVerificationRow; agent: MarketplaceAgentRow }
  | { ok: false; reason: "invalid" | "expired" | "consumed" | "not_allowed" };

/**
 * Atomically consume a code and, for recovery, set a new scrypt password.
 * All other active codes for that agent are invalidated at the same time.
 */
export async function consumeScoutVerification(input: {
  agent: MarketplaceAgentRow;
  code: string;
  purpose?: ScoutVerificationPurpose;
  newPassword?: string;
  now?: Date;
}): Promise<ScoutConsumeResult> {
  const now = input.now ?? new Date();
  const agent = input.agent;
  const purposes: ScoutVerificationPurpose[] = input.purpose
    ? [input.purpose]
    : ["password_reset", "set_password"];
  const [candidate] = await db
    .select()
    .from(registrationVerifications)
    .where(
      and(
        eq(registrationVerifications.agentId, agent.id),
        inArray(registrationVerifications.purpose, purposes),
        isNull(registrationVerifications.consumedAt)
      )
    )
    .orderBy(desc(registrationVerifications.createdAt))
    .limit(1);
  if (!candidate) return { ok: false, reason: "invalid" };
  if (candidate.consumedAt) return { ok: false, reason: "consumed" };
  if (candidate.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  if (!safeEqual(candidate.codeHash, hashScoutVerificationCode(input.code))) {
    return { ok: false, reason: "invalid" };
  }
  if (candidate.purpose === "set_password") {
    if (agent.verificationStatus !== "verified" || agent.passwordHash) {
      return { ok: false, reason: "not_allowed" };
    }
  }
  if (candidate.purpose !== "registration") {
    if (agent.verificationStatus === "suspended") return { ok: false, reason: "not_allowed" };
    if (!input.newPassword) return { ok: false, reason: "not_allowed" };
  }

  const nextPasswordHash = input.newPassword ? hashScoutPassword(input.newPassword) : "";
  return db.transaction(async (tx) => {
    // The conditional update is the one-time lock. Two simultaneous requests
    // cannot both consume the same row.
    const [claimed] = await tx
      .update(registrationVerifications)
      .set({ consumedAt: now, expiresAt: now, updatedAt: now })
      .where(
        and(
          eq(registrationVerifications.id, candidate.id),
          isNull(registrationVerifications.consumedAt),
          gt(registrationVerifications.expiresAt, now)
        )
      )
      .returning();
    if (!claimed) return { ok: false as const, reason: "invalid" as const };

    await tx
      .update(registrationVerifications)
      .set({ consumedAt: now, expiresAt: now, updatedAt: now })
      .where(
        and(
          eq(registrationVerifications.agentId, agent.id),
          isNull(registrationVerifications.consumedAt),
          ne(registrationVerifications.id, candidate.id)
        )
      );

    const [updatedAgent] = await tx
      .update(marketplaceAgents)
      .set({
        ...(candidate.purpose === "registration"
          ? { phoneVerifiedAt: now }
          : {
              passwordHash: nextPasswordHash,
              phoneVerifiedAt: agent.phoneVerifiedAt ?? now,
            }),
        // A phone confirmation also retires any older registration code.
        registrationCodeConsumedAt: now,
        registrationCodeExpiresAt: now,
        updatedAt: now,
      })
      .where(eq(marketplaceAgents.id, agent.id))
      .returning();
    if (!updatedAgent) return { ok: false as const, reason: "invalid" as const };
    if (candidate.purpose !== "registration") {
      // A password change invalidates existing Scout sessions;
      // the user signs in again with the new password.
      await tx
        .update(authSessions)
        .set({ revokedAt: sql`NOW()::text` })
        .where(
          and(
            eq(authSessions.role, "scout_only"),
            eq(authSessions.agencyId, agent.agencyId),
            eq(authSessions.userId, agent.id),
            eq(authSessions.revokedAt, "")
          )
        );
    }
    return { ok: true as const, verification: claimed, agent: updatedAgent };
  });
}

/**
 * Public, non-sensitive delivery state for UI/support responses. `smsSent` and
 * `whatsappSent` are the authoritative per-channel answers: true only when that
 * channel's provider accepted the message. `sms` / `whatsapp` carry the raw
 * row state (pending | sending | sent | failed) for diagnostics.
 */
export function publicScoutDelivery(delivery: ScoutDeliverySummary): {
  sms: string;
  whatsapp: string;
  smsSent: boolean;
  whatsappSent: boolean;
} {
  return {
    sms: delivery.sms,
    whatsapp: delivery.whatsapp,
    smsSent: delivery.sms === "sent",
    whatsappSent: delivery.whatsapp === "sent",
  };
}

/**
 * Customer-facing sentence that matches what actually happened per channel.
 * Never claims a code was sent on a channel that did not accept it.
 */
export function scoutDeliveryNotice(delivery: { smsSent: boolean; whatsappSent: boolean }): string {
  if (delivery.smsSent && delivery.whatsappSent) {
    return "Your one-time code was sent by SMS and WhatsApp.";
  }
  if (delivery.smsSent) {
    return "Your one-time code was sent by SMS. WhatsApp delivery failed, so use the SMS code.";
  }
  if (delivery.whatsappSent) {
    return "Your one-time code was sent by WhatsApp. SMS delivery failed, so use the WhatsApp code.";
  }
  return "Code delivery failed on both SMS and WhatsApp. Use Send a new code, or contact Ambua Nest Realty support.";
}
