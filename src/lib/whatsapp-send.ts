/**
 * Outbound WhatsApp sending (Cloud API) with delivery-log bookkeeping.
 *
 * Two paths:
 *  - `sendWhatsAppText()` actually calls Meta when the Cloud API env vars are
 *    set, and records the message id so status callbacks can advance it.
 *  - `logQueuedWhatsAppMessage()` records a message that will be sent by hand
 *    (wa.me deep link) so reminders and notices still appear in the delivery
 *    log with a `queued` status.
 */
import crypto from "crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { whatsappMessages } from "@/db/schema";
import { toWhatsAppMsisdn } from "./phone";
import {
  recordWhatsAppMessage,
  type WhatsAppRelatedType,
} from "./whatsapp-log";

export interface WhatsAppCloudConfig {
  accessToken: string;
  phoneNumberId: string;
  apiVersion: string;
  configured: boolean;
}

export function getWhatsAppCloudConfig(): WhatsAppCloudConfig {
  const accessToken = process.env.WHATSAPP_CLOUD_ACCESS_TOKEN?.trim() || "";
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || "";
  const apiVersion = process.env.WHATSAPP_API_VERSION?.trim() || "v20.0";
  return {
    accessToken,
    phoneNumberId,
    apiVersion,
    configured: Boolean(accessToken && phoneNumberId),
  };
}

export interface SendWhatsAppTextInput {
  agencyId: string;
  /** Tenant phone in any notation; normalised to 254… before sending. */
  to: string;
  body: string;
  relatedType?: WhatsAppRelatedType;
  relatedId?: string;
  templateName?: string;
}

export interface SendWhatsAppTextResult {
  status: "queued" | "sent" | "failed";
  waMessageId: string;
  logId: string;
  error: string;
  provider: "cloud" | "manual";
  waLinkTo: string;
}

/**
 * Sends a plain text message via Meta, or records it as queued when the Cloud
 * API is not configured. Never throws: delivery problems are returned so the
 * caller can keep the business operation going.
 */
export async function sendWhatsAppText(
  input: SendWhatsAppTextInput
): Promise<SendWhatsAppTextResult> {
  const msisdn = toWhatsAppMsisdn(input.to);
  const config = getWhatsAppCloudConfig();
  const body = input.body ?? "";

  if (!msisdn) {
    const logged = await recordWhatsAppMessage({
      agencyId: input.agencyId,
      direction: "outbound",
      waMessageId: `wa-failed-${crypto.randomUUID().slice(0, 12)}`,
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      recipientPhone: input.to,
      templateName: input.templateName,
      bodyPreview: body,
      status: "failed",
      error: "Recipient phone is not a valid Kenyan number.",
      provider: "manual",
    });
    return {
      status: "failed",
      waMessageId: "",
      logId: logged.id,
      error: "Recipient phone is not a valid Kenyan number.",
      provider: "manual",
      waLinkTo: "",
    };
  }

  if (!config.configured) {
    const logged = await recordWhatsAppMessage({
      agencyId: input.agencyId,
      direction: "outbound",
      waMessageId: `wa-manual-${crypto.randomUUID().slice(0, 12)}`,
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      recipientPhone: msisdn,
      templateName: input.templateName,
      bodyPreview: body,
      status: "queued",
      error: "WhatsApp Cloud API not configured — send with the wa.me link.",
      provider: "manual",
    });
    return {
      status: "queued",
      waMessageId: "",
      logId: logged.id,
      error: "WhatsApp Cloud API not configured — send with the wa.me link.",
      provider: "manual",
      waLinkTo: msisdn,
    };
  }

  // Log first so a crash after the HTTP call still leaves a trace.
  const pending = await recordWhatsAppMessage({
    agencyId: input.agencyId,
    direction: "outbound",
    waMessageId: `wa-pending-${crypto.randomUUID().slice(0, 12)}`,
    relatedType: input.relatedType,
    relatedId: input.relatedId,
    recipientPhone: msisdn,
    templateName: input.templateName,
    bodyPreview: body,
    status: "queued",
    provider: "cloud",
  });

  try {
    const response = await fetch(
      `https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: msisdn,
          type: "text",
          text: { preview_url: false, body },
        }),
      }
    );

    const json = (await response.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string };
    };

    if (!response.ok) {
      const error = json.error?.message || `WhatsApp Cloud API HTTP ${response.status}`;
      await markMessageFailed(pending.id, error);
      return {
        status: "failed",
        waMessageId: "",
        logId: pending.id,
        error,
        provider: "cloud",
        waLinkTo: msisdn,
      };
    }

    const waMessageId = json.messages?.[0]?.id || "";
    if (waMessageId) {
      await adoptWaMessageId(pending.id, waMessageId);
    } else {
      await markMessageStatus(pending.id, "sent");
    }

    return {
      status: "sent",
      waMessageId,
      logId: pending.id,
      error: "",
      provider: "cloud",
      waLinkTo: msisdn,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Network error calling the WhatsApp API.";
    await markMessageFailed(pending.id, message);
    return {
      status: "failed",
      waMessageId: "",
      logId: pending.id,
      error: message,
      provider: "cloud",
      waLinkTo: msisdn,
    };
  }
}

/**
 * Records a manual (wa.me) message as queued, tied to its reminder/notice.
 * Returns the log id so the UI can mark it sent after the link is opened.
 */
export async function logQueuedWhatsAppMessage(input: {
  agencyId: string;
  to: string;
  body: string;
  relatedType?: WhatsAppRelatedType;
  relatedId?: string;
  templateName?: string;
}): Promise<string> {
  const msisdn = toWhatsAppMsisdn(input.to);
  const logged = await recordWhatsAppMessage({
    agencyId: input.agencyId,
    direction: "outbound",
    waMessageId: `wa-manual-${crypto.randomUUID().slice(0, 12)}`,
    relatedType: input.relatedType,
    relatedId: input.relatedId,
    recipientPhone: msisdn || input.to,
    templateName: input.templateName,
    bodyPreview: input.body ?? "",
    status: "queued",
    provider: "manual",
  });
  return logged.id;
}

// --- internal row updates -------------------------------------------------

async function markMessageStatus(id: string, status: "sent" | "queued"): Promise<void> {
  await db
    .update(whatsappMessages)
    .set({ status, updatedAt: new Date() })
    .where(eq(whatsappMessages.id, id))
    .catch(() => undefined);
}

async function markMessageFailed(id: string, error: string): Promise<void> {
  await db
    .update(whatsappMessages)
    .set({ status: "failed", error: error.slice(0, 400), updatedAt: new Date() })
    .where(eq(whatsappMessages.id, id))
    .catch(() => undefined);
}

/**
 * Replaces the placeholder id with Meta's real message id so later status
 * callbacks (`delivered`, `read`) can find the row.
 */
async function adoptWaMessageId(id: string, waMessageId: string): Promise<void> {
  await db
    .update(whatsappMessages)
    .set({ waMessageId, status: "sent", updatedAt: new Date() })
    .where(eq(whatsappMessages.id, id))
    .catch(() => undefined);
}
