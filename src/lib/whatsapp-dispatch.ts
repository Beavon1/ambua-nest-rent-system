/**
 * Universal, post-commit WhatsApp dispatcher.
 *
 * ONE entry point for every outbound message the system sends on its own
 * (receipt stages, payment confirmations, reminders, notices, agreement
 * signatures, commission proofs). Route handlers call it AFTER their database
 * transaction has committed and never `await` it on the critical path unless
 * they explicitly want the result.
 *
 * Guarantees
 *  - **Idempotent per event**: `idempotencyKey` (e.g. `payment:pay-123:stage2`)
 *    is stored as the delivery-log `relatedId`. A second call for the same key
 *    returns `skipped_duplicate` instead of double-messaging the tenant.
 *  - **Rate limited per recipient**: 6 messages/minute and 40/day by default.
 *  - **Quiet hours (EAT)**: non-urgent messages between 20:00 and 07:00 are
 *    queued (logged as `queued`) and picked up by the reminder runner.
 *  - **Template fallback**: outside WhatsApp's 24-hour customer-service window
 *    Meta rejects text (error 131047). When a `templateName` is supplied the
 *    dispatcher retries through the approved template instead of failing.
 *
 * The sending primitives in `whatsapp-send.ts` stay unchanged; this module is
 * the policy layer above them.
 */
import { and, eq, or } from "drizzle-orm";
import { db } from "@/db";
import { whatsappMessages } from "@/db/schema";
import { isQuietHours, nextQuietHoursEndIso } from "./time-eat";
import {
  sendWhatsAppTemplate,
  sendWhatsAppText,
  REENGAGEMENT_ERROR_CODE,
} from "./whatsapp-send";
import { recordWhatsAppMessage, type WhatsAppRelatedType } from "./whatsapp-log";
import { resolveWhatsAppConfig } from "./whatsapp-connection";
import { buildWhatsAppLink } from "./format";

export type DispatchOutcome =
  | "sent"
  | "queued_quiet_hours"
  | "skipped_duplicate"
  | "rate_limited"
  | "not_configured"
  | "failed";

export interface DispatchWhatsAppInput {
  agencyId: string;
  /** Recipient in any Kenyan notation (07…, 01…, +254…) — normalised downstream. */
  to: string;
  body: string;
  /** Stable key that makes this event send exactly once. */
  idempotencyKey: string;
  relatedType?: WhatsAppRelatedType;
  /** Optional approved template used when the 24-hour window has closed. */
  templateName?: string;
  languageCode?: string;
  templateParameters?: string[];
  /** Urgent messages (rent receipts, approvals) ignore quiet hours. */
  urgent?: boolean;
}

export interface DispatchWhatsAppResult {
  outcome: DispatchOutcome;
  messageId: string;
  logId: string;
  error: string;
  /** When queued: the instant the message becomes sendable (ISO, EAT-derived). */
  queuedUntil?: string;
  waLinkTo?: string;
}

const RATE_LIMIT_PER_MINUTE = 6;
const RATE_LIMIT_PER_DAY = 40;

const minuteBuckets = new Map<string, number[]>();
const dayBuckets = new Map<string, { day: string; count: number }>();

function recipientKey(agencyId: string, to: string): string {
  return `${agencyId}:${to.replace(/\D/g, "").slice(-9)}`;
}

/** Simple in-process sliding window — good enough for a single Render worker. */
function withinRateLimit(key: string, now: Date): { allowed: boolean; reason?: string } {
  const windowStart = now.getTime() - 60_000;
  const recent = (minuteBuckets.get(key) ?? []).filter((ts) => ts > windowStart);
  if (recent.length >= RATE_LIMIT_PER_MINUTE) {
    minuteBuckets.set(key, recent);
    return { allowed: false, reason: "per-minute" };
  }
  recent.push(now.getTime());
  minuteBuckets.set(key, recent);

  const day = now.toISOString().slice(0, 10);
  const bucket = dayBuckets.get(key);
  const count = bucket && bucket.day === day ? bucket.count : 0;
  if (count >= RATE_LIMIT_PER_DAY) {
    return { allowed: false, reason: "per-day" };
  }
  dayBuckets.set(key, { day, count: count + 1 });
  return { allowed: true };
}

/**
 * True when this exact event already produced a non-failed outbound message.
 * Failed attempts are allowed to retry.
 */
export async function alreadyDispatched(
  agencyId: string,
  idempotencyKey: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: whatsappMessages.id })
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.agencyId, agencyId),
        eq(whatsappMessages.direction, "outbound"),
        eq(whatsappMessages.relatedId, idempotencyKey.slice(0, 120)),
        or(
          eq(whatsappMessages.status, "sent"),
          eq(whatsappMessages.status, "delivered"),
          eq(whatsappMessages.status, "read"),
          eq(whatsappMessages.status, "queued")
        )
      )
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Sends one message with all of the policy above applied.
 * Never throws: a WhatsApp outage must never break the payment it describes.
 */
export async function dispatchWhatsApp(
  input: DispatchWhatsAppInput
): Promise<DispatchWhatsAppResult> {
  const key = input.idempotencyKey.trim();
  if (!key) {
    return { outcome: "failed", messageId: "", logId: "", error: "Missing idempotency key." };
  }
  if (!input.to.trim()) {
    return { outcome: "failed", messageId: "", logId: "", error: "Recipient phone is missing." };
  }

  try {
    if (await alreadyDispatched(input.agencyId, key)) {
      return { outcome: "skipped_duplicate", messageId: "", logId: "", error: "" };
    }

    const now = new Date();
    const rate = withinRateLimit(recipientKey(input.agencyId, input.to), now);
    if (!rate.allowed) {
      return {
        outcome: "rate_limited",
        messageId: "",
        logId: "",
        error: `Recipient rate limit reached (${rate.reason}). Retry later.`,
      };
    }

    // Per-agency credentials: an agency without its own connection is queued
    // for a wa.me resend — it never borrows the platform's number.
    const config = await resolveWhatsAppConfig(input.agencyId);
    const quiet = !input.urgent && isQuietHours(now);

    if (quiet || !config.configured) {
      // Queue instead of send: the delivery log records WHY so the admin's
      // "Failed / Needs Retry" filter and the reminder runner can act on it.
      const reason = quiet
        ? `Queued for quiet hours (EAT) — sends after ${nextQuietHoursEndIso(now)}`
        : config.reason ||
          "This agency has no WhatsApp connection yet — queued for wa.me resend";
      const queued = await recordWhatsAppMessage({
        agencyId: input.agencyId,
        direction: "outbound",
        waMessageId: `wa-manual-${Math.random().toString(36).slice(2, 14)}`,
        relatedType: input.relatedType,
        relatedId: key.slice(0, 120),
        recipientPhone: input.to,
        templateName: input.templateName,
        bodyPreview: input.body,
        status: "queued",
        error: reason,
        provider: "manual",
      });
      return {
        outcome: quiet ? "queued_quiet_hours" : "not_configured",
        messageId: "",
        logId: queued.id,
        error: reason,
        queuedUntil: quiet ? nextQuietHoursEndIso(now) : undefined,
        waLinkTo: buildWhatsAppLink(input.to, input.body),
      };
    }

    const text = await sendWhatsAppText({
      agencyId: input.agencyId,
      to: input.to,
      body: input.body,
      relatedType: input.relatedType,
      relatedId: key.slice(0, 120),
      templateName: input.templateName,
    });

    // 24-hour window closed → fall back to the approved template when we have one.
    if (
      text.status === "failed" &&
      text.errorCode === REENGAGEMENT_ERROR_CODE &&
      input.templateName &&
      (input.templateParameters?.length ?? 0) > 0
    ) {
      const template = await sendWhatsAppTemplate({
        agencyId: input.agencyId,
        to: input.to,
        templateName: input.templateName,
        languageCode: input.languageCode ?? "en",
        bodyParameters: input.templateParameters ?? [],
        relatedType: input.relatedType,
        relatedId: key.slice(0, 120),
        bodyPreview: input.body,
      });
      return {
        outcome: template.status === "sent" ? "sent" : template.status === "queued" ? "queued_quiet_hours" : "failed",
        messageId: template.waMessageId,
        logId: template.logId,
        error: template.error,
        waLinkTo: template.waLinkTo,
      };
    }

    return {
      outcome: text.status === "sent" ? "sent" : text.status === "queued" ? "queued_quiet_hours" : "failed",
      messageId: text.waMessageId,
      logId: text.logId,
      error: text.error,
      waLinkTo: text.waLinkTo,
    };
  } catch (error) {
    console.error("[whatsapp-dispatch] failed:", error);
    return {
      outcome: "failed",
      messageId: "",
      logId: "",
      error: error instanceof Error ? error.message : "WhatsApp dispatch failed.",
    };
  }
}

/**
 * Fire-and-forget wrapper for route handlers: schedules the dispatch after the
 * current tick so the HTTP response is never held hostage by Meta's API.
 */
export function dispatchWhatsAppDetached(input: DispatchWhatsAppInput): void {
  void dispatchWhatsApp(input).catch((error) => {
    console.error("[whatsapp-dispatch] detached failure:", error);
  });
}
