/**
 * Outbound WhatsApp sending (Cloud API) with delivery-log bookkeeping.
 *
 * Three paths:
 *  - `sendWhatsAppText()` sends a free-form text message. Meta only accepts
 *    these inside the 24-hour customer-service window.
 *  - `sendWhatsAppTemplate()` sends a pre-approved Utility template, which is
 *    the only thing Meta accepts once that window has expired.
 *  - `logQueuedWhatsAppMessage()` records a message that will be sent by hand
 *    (wa.me deep link) so reminders and notices still appear in the delivery
 *    log with a `queued` status.
 *
 * Every path writes a `whatsapp_messages` row first, so a crash after the HTTP
 * call still leaves an audit trail, and Meta's status callbacks can advance the
 * row from `queued` → `sent` → `delivered` → `read`.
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

/** Meta error code for "re-engagement required" (24h window closed). */
export const REENGAGEMENT_ERROR_CODE = 131047;

export interface WhatsAppCloudConfig {
  accessToken: string;
  phoneNumberId: string;
  apiVersion: string;
  configured: boolean;
}

/**
 * Reads the Cloud API credentials.
 *
 * `WHATSAPP_CLOUD_ACCESS_TOKEN` is the canonical name in this codebase;
 * `WHATSAPP_TOKEN` is accepted too because it is what Meta's own dashboard and
 * most tutorials use, so a Render service configured either way works.
 */
export function getWhatsAppCloudConfig(): WhatsAppCloudConfig {
  const accessToken =
    process.env.WHATSAPP_CLOUD_ACCESS_TOKEN?.trim() ||
    process.env.WHATSAPP_TOKEN?.trim() ||
    "";
  const phoneNumberId =
    process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() ||
    process.env.WHATSAPP_BUSINESS_PHONE_NUMBER_ID?.trim() ||
    "";
  const apiVersion =
    process.env.WHATSAPP_API_VERSION?.trim() ||
    process.env.META_GRAPH_API_VERSION?.trim() ||
    "v21.0";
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
  /** Meta's numeric error code (0 when the call succeeded or never happened). */
  errorCode: number;
  provider: "cloud" | "manual";
  waLinkTo: string;
  /** Body actually handed to WhatsApp (text mode). */
  body: string;
}

export interface SendWhatsAppTemplateInput {
  agencyId: string;
  to: string;
  /** Approved template name, e.g. `tenancy_breach_notice`. */
  templateName: string;
  /** Template language code — `en` for Ambua Nest's Utility templates. */
  languageCode?: string;
  /** Ordered `{{1}}`, `{{2}}` … body parameters. */
  bodyParameters: string[];
  relatedType?: WhatsAppRelatedType;
  relatedId?: string;
  /** Rendered text kept in the delivery log so the log stays human-readable. */
  bodyPreview: string;
}

export interface SendWhatsAppTemplateResult {
  status: "queued" | "sent" | "failed";
  waMessageId: string;
  logId: string;
  error: string;
  errorCode: number;
  provider: "cloud" | "manual";
  waLinkTo: string;
  templateName: string;
}

interface GraphError {
  message?: string;
  code?: number;
  error_subcode?: number;
}

interface GraphResponse {
  messages?: Array<{ id?: string }>;
  error?: GraphError;
}

/** Template body parameters must be single-line and short. */
export function sanitizeTemplateParameter(value: string, max = 240): string {
  const cleaned = (value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!cleaned) return "-";
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

function msisdnOrError(to: string): string {
  return toWhatsAppMsisdn(to);
}

/**
 * Sends a plain text message via Meta, or records it as queued when the Cloud
 * API is not configured. Never throws: delivery problems are returned so the
 * caller can keep the business operation going.
 */
export async function sendWhatsAppText(
  input: SendWhatsAppTextInput
): Promise<SendWhatsAppTextResult> {
  const msisdn = msisdnOrError(input.to);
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
      errorCode: 0,
      provider: "manual",
      waLinkTo: "",
      body,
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
      errorCode: 0,
      provider: "manual",
      waLinkTo: msisdn,
      body,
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

    const json = (await response.json().catch(() => ({}))) as GraphResponse;

    if (!response.ok) {
      const error =
        json.error?.message || `WhatsApp Cloud API HTTP ${response.status}`;
      const errorCode = Number(json.error?.code ?? 0);
      await markMessageFailed(pending.id, error);
      return {
        status: "failed",
        waMessageId: "",
        logId: pending.id,
        error,
        errorCode,
        provider: "cloud",
        waLinkTo: msisdn,
        body,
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
      errorCode: 0,
      provider: "cloud",
      waLinkTo: msisdn,
      body,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Network error calling the WhatsApp API.";
    await markMessageFailed(pending.id, message);
    return {
      status: "failed",
      waMessageId: "",
      logId: pending.id,
      error: message,
      errorCode: 0,
      provider: "cloud",
      waLinkTo: msisdn,
      body,
    };
  }
}

/**
 * Sends an approved Utility template. Outside the 24-hour window this is the
 * only delivery Meta permits, so notices and water reminders fall back here.
 */
export async function sendWhatsAppTemplate(
  input: SendWhatsAppTemplateInput
): Promise<SendWhatsAppTemplateResult> {
  const msisdn = msisdnOrError(input.to);
  const config = getWhatsAppCloudConfig();
  const languageCode = input.languageCode?.trim() || "en";
  const parameters = input.bodyParameters.map((value) =>
    sanitizeTemplateParameter(value)
  );
  const preview = input.bodyPreview || `[template:${input.templateName}]`;

  if (!msisdn) {
    const logged = await recordWhatsAppMessage({
      agencyId: input.agencyId,
      direction: "outbound",
      waMessageId: `wa-failed-${crypto.randomUUID().slice(0, 12)}`,
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      recipientPhone: input.to,
      templateName: input.templateName,
      bodyPreview: preview,
      status: "failed",
      error: "Recipient phone is not a valid Kenyan number.",
      provider: "manual",
    });
    return {
      status: "failed",
      waMessageId: "",
      logId: logged.id,
      error: "Recipient phone is not a valid Kenyan number.",
      errorCode: 0,
      provider: "manual",
      waLinkTo: "",
      templateName: input.templateName,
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
      bodyPreview: preview,
      status: "queued",
      error: "WhatsApp Cloud API not configured — send with the wa.me link.",
      provider: "manual",
    });
    return {
      status: "queued",
      waMessageId: "",
      logId: logged.id,
      error: "WhatsApp Cloud API not configured — send with the wa.me link.",
      errorCode: 0,
      provider: "manual",
      waLinkTo: msisdn,
      templateName: input.templateName,
    };
  }

  const pending = await recordWhatsAppMessage({
    agencyId: input.agencyId,
    direction: "outbound",
    waMessageId: `wa-pending-${crypto.randomUUID().slice(0, 12)}`,
    relatedType: input.relatedType,
    relatedId: input.relatedId,
    recipientPhone: msisdn,
    templateName: input.templateName,
    bodyPreview: preview,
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
          type: "template",
          template: {
            name: input.templateName,
            language: { code: languageCode },
            components:
              parameters.length > 0
                ? [
                    {
                      type: "body",
                      parameters: parameters.map((text) => ({
                        type: "text",
                        text,
                      })),
                    },
                  ]
                : [],
          },
        }),
      }
    );

    const json = (await response.json().catch(() => ({}))) as GraphResponse;

    if (!response.ok) {
      const error =
        json.error?.message ||
        `WhatsApp Cloud API template HTTP ${response.status}`;
      const errorCode = Number(json.error?.code ?? 0);
      await markMessageFailed(pending.id, error);
      return {
        status: "failed",
        waMessageId: "",
        logId: pending.id,
        error,
        errorCode,
        provider: "cloud",
        waLinkTo: msisdn,
        templateName: input.templateName,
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
      errorCode: 0,
      provider: "cloud",
      waLinkTo: msisdn,
      templateName: input.templateName,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Network error calling the WhatsApp API.";
    await markMessageFailed(pending.id, message);
    return {
      status: "failed",
      waMessageId: "",
      logId: pending.id,
      error: message,
      errorCode: 0,
      provider: "cloud",
      waLinkTo: msisdn,
      templateName: input.templateName,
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
