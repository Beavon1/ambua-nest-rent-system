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
import { cloudApiSender } from "./whatsapp-reply";
import { sendWhatsAppTemplate } from "@/lib/whatsapp-send";

export const SCOUT_VERIFICATION_TTL_MS = 15 * 60 * 1000;
export const SCOUT_VERIFICATION_CODE_LENGTH = 6;
export const SCOUT_VERIFICATION_RATE_LIMIT = 3;
export const SCOUT_VERIFICATION_RATE_WINDOW_MS = 15 * 60 * 1000;
/** Allow an in-flight dual-channel dispatch to finish before recovering it. */
export const SCOUT_DELIVERY_RECOVERY_AFTER_MS = 60_000;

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
  const templateName =
    process.env.WHATSAPP_TEMPLATE_SCOUT_VERIFICATION?.trim() ||
    process.env.SCOUT_WHATSAPP_TEMPLATE?.trim() ||
    "";
  if (templateName) {
    // New phone numbers normally have no 24-hour customer-service window, so
    // an approved Utility template is the reliable first choice. The preview
    // stored by the shared delivery log is redacted; the code is only a Meta
    // template parameter and is never written to our message body log.
    const [agent] = await db
      .select({ agencyId: marketplaceAgents.agencyId })
      .from(marketplaceAgents)
      .where(eq(marketplaceAgents.id, row.agentId))
      .limit(1);
    if (!agent) return { ok: false, providerId: "", error: "Scout workspace not found" };
    const result = await sendWhatsAppTemplate({
      agencyId: agent.agencyId,
      to: row.whatsappPhone || row.phone,
      templateName,
      languageCode: "en",
      bodyParameters: [code],
      bodyPreview: "[Scout verification code — redacted]",
      relatedType: "notice",
      relatedId: row.id,
    });
    return {
      ok: result.status === "sent",
      providerId: result.waMessageId ?? "",
      error: result.status === "sent" ? "" : result.error || `WhatsApp ${result.status}`,
    };
  }
  const result = await cloudApiSender.sendText(row.whatsappPhone || row.phone, message);
  return { ok: result.ok, providerId: result.waMessageId ?? "", error: result.error ?? "" };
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

/** Public, non-sensitive delivery state for UI/support responses. */
export function publicScoutDelivery(delivery: ScoutDeliverySummary): {
  sms: string;
  whatsapp: string;
} {
  return { sms: delivery.sms, whatsapp: delivery.whatsapp };
}
