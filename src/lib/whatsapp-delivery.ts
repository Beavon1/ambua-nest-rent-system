/**
 * WhatsApp delivery policy: 24-hour customer-service window vs. Utility template.
 *
 * Meta allows free-form text replies only for 24 hours after the tenant's last
 * inbound message. Past that, any business-initiated message must be a
 * pre-approved Utility template — and if a text send is attempted anyway, Meta
 * answers with error code 131047 ("re-engagement required"). Both cases are
 * handled here so every caller (eviction notices, water reminders, receipts)
 * gets a message delivered without the agent having to think about it.
 */
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { whatsappMessages } from "@/db/schema";
import { toWhatsAppMsisdn } from "./phone";
import {
  REENGAGEMENT_ERROR_CODE,
  sendWhatsAppTemplate,
  sendWhatsAppText,
  type SendWhatsAppTemplateResult,
  type SendWhatsAppTextResult,
} from "./whatsapp-send";
import type { WhatsAppRelatedType } from "./whatsapp-log";

/** Meta's customer-service window, in milliseconds. */
export const WHATSAPP_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface WindowDecision {
  /** `text` = free-form allowed; `template` = outside the window. */
  channel: "text" | "template";
  reason: "within_24h_window" | "outside_24h_window" | "no_inbound_message";
}

/**
 * Pure window decision — the single source of truth for both the API and the UI
 * preview, so what the agent is shown is exactly what will be sent.
 */
export function decideWhatsAppChannel(
  lastInboundAt: Date | null,
  now: Date = new Date()
): WindowDecision {
  if (!lastInboundAt) {
    return { channel: "template", reason: "no_inbound_message" };
  }
  const age = now.getTime() - lastInboundAt.getTime();
  if (Number.isNaN(age)) {
    return { channel: "template", reason: "no_inbound_message" };
  }
  if (age < 0) {
    // Clock skew between Meta and the server: treat as open, text is harmless.
    return { channel: "text", reason: "within_24h_window" };
  }
  if (age < WHATSAPP_SERVICE_WINDOW_MS) {
    return { channel: "text", reason: "within_24h_window" };
  }
  return { channel: "template", reason: "outside_24h_window" };
}

export interface ServiceWindowState {
  withinWindow: boolean;
  channel: "text" | "template";
  reason: WindowDecision["reason"];
  lastInboundAt: string;
  expiresAt: string;
}

/** Latest inbound message timestamp from this tenant, or null. */
export async function getLastInboundAt(
  agencyId: string,
  phone: string
): Promise<Date | null> {
  const msisdn = toWhatsAppMsisdn(phone);
  if (!agencyId || !msisdn) return null;

  const [row] = await db
    .select({ createdAt: whatsappMessages.createdAt })
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.agencyId, agencyId),
        eq(whatsappMessages.direction, "inbound"),
        eq(whatsappMessages.recipientPhone, msisdn)
      )
    )
    .orderBy(desc(whatsappMessages.createdAt))
    .limit(1);

  return row?.createdAt ?? null;
}

export async function getServiceWindowState(
  agencyId: string,
  phone: string,
  now: Date = new Date()
): Promise<ServiceWindowState> {
  const lastInboundAt = await getLastInboundAt(agencyId, phone);
  const decision = decideWhatsAppChannel(lastInboundAt, now);
  return {
    withinWindow: decision.channel === "text",
    channel: decision.channel,
    reason: decision.reason,
    lastInboundAt: lastInboundAt ? lastInboundAt.toISOString() : "",
    expiresAt: lastInboundAt
      ? new Date(lastInboundAt.getTime() + WHATSAPP_SERVICE_WINDOW_MS).toISOString()
      : "",
  };
}

export interface WindowedWhatsAppInput {
  agencyId: string;
  to: string;
  /** Full human-readable message used inside the 24-hour window. */
  body: string;
  /** Approved template used outside the window (or after a 131047). */
  template: {
    name: string;
    language: string;
    parameters: string[];
  };
  relatedType?: WhatsAppRelatedType;
  relatedId?: string;
}

export interface WindowedWhatsAppResult {
  ok: boolean;
  /** `text` or `template` — whichever Meta actually accepted. */
  channel: "text" | "template";
  status: "queued" | "sent" | "failed";
  waMessageId: string;
  logId: string;
  error: string;
  errorCode: number;
  /** Why the template path was taken (empty when text was used directly). */
  fallbackReason: "" | "outside_24h_window" | "no_inbound_message" | "reengagement_required";
  templateName: string;
  waLinkTo: string;
}

function isReengagementFailure(result: SendWhatsAppTextResult): boolean {
  if (result.errorCode === REENGAGEMENT_ERROR_CODE) return true;
  const text = result.error.toLowerCase();
  return (
    text.includes("re-engagement") ||
    text.includes("24 hour") ||
    text.includes("24-hour") ||
    text.includes("outside the allowed window")
  );
}

function fromText(result: SendWhatsAppTextResult): WindowedWhatsAppResult {
  return {
    ok: result.status !== "failed",
    channel: "text",
    status: result.status,
    waMessageId: result.waMessageId,
    logId: result.logId,
    error: result.error,
    errorCode: result.errorCode,
    fallbackReason: "",
    templateName: "",
    waLinkTo: result.waLinkTo,
  };
}

function fromTemplate(
  result: SendWhatsAppTemplateResult,
  fallbackReason: WindowedWhatsAppResult["fallbackReason"]
): WindowedWhatsAppResult {
  return {
    ok: result.status !== "failed",
    channel: "template",
    status: result.status,
    waMessageId: result.waMessageId,
    logId: result.logId,
    error: result.error,
    errorCode: result.errorCode,
    fallbackReason,
    templateName: result.templateName,
    waLinkTo: result.waLinkTo,
  };
}

/**
 * Sends one message following Meta's window rules:
 *
 *  - inbound message in the last 24h → free-form text;
 *  - otherwise → approved Utility template;
 *  - text attempt rejected with 131047 → retry once as the template.
 *
 * Never throws; the returned `status` tells the caller whether the tenant was
 * actually reached (`sent`), needs a manual wa.me tap (`queued`), or failed.
 */
export async function sendWindowedWhatsApp(
  input: WindowedWhatsAppInput,
  now: Date = new Date()
): Promise<WindowedWhatsAppResult> {
  const related = {
    relatedType: input.relatedType,
    relatedId: input.relatedId,
  };

  let decision: WindowDecision = { channel: "template", reason: "no_inbound_message" };
  try {
    const lastInboundAt = await getLastInboundAt(input.agencyId, input.to);
    decision = decideWhatsAppChannel(lastInboundAt, now);
  } catch (error) {
    // If the log cannot be read we must not send free-form text: Meta would
    // reject it outside the window, so fall back to the template.
    console.warn(
      "[whatsapp] Could not read delivery log for window check:",
      error instanceof Error ? error.message : error
    );
  }

  if (decision.channel === "text") {
    const textResult = await sendWhatsAppText({
      agencyId: input.agencyId,
      to: input.to,
      body: input.body,
      templateName: input.template.name,
      ...related,
    });

    if (textResult.status !== "failed" || !isReengagementFailure(textResult)) {
      return fromText(textResult);
    }

    // Window closed between our check and Meta's: send the template instead.
    const templateResult = await sendWhatsAppTemplate({
      agencyId: input.agencyId,
      to: input.to,
      templateName: input.template.name,
      languageCode: input.template.language,
      bodyParameters: input.template.parameters,
      bodyPreview: input.body,
      ...related,
    });
    return fromTemplate(templateResult, "reengagement_required");
  }

  const templateResult = await sendWhatsAppTemplate({
    agencyId: input.agencyId,
    to: input.to,
    templateName: input.template.name,
    languageCode: input.template.language,
    bodyParameters: input.template.parameters,
    bodyPreview: input.body,
    ...related,
  });

  return fromTemplate(
    templateResult,
    decision.reason === "outside_24h_window"
      ? "outside_24h_window"
      : "no_inbound_message"
  );
}
