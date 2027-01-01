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
import {
  resolveWhatsAppConfig,
  type ResolvedWhatsAppConfig,
} from "./whatsapp-connection";
import {
  accessTokenFingerprint,
  auditAccessToken,
  normalizeAccessToken,
  normalizeGraphApiVersion,
} from "./whatsapp-access-token";
import {
  sandboxBlocksLiveSend,
  type WhatsAppSendKind,
} from "./whatsapp-channels";
import { readOptOutState } from "./whatsapp-automation";
import {
  enqueueOutbound,
  markOutboundSending,
  queueKindFromRelated,
  settleOutbound,
} from "./whatsapp-queue";

/** Meta error code for "re-engagement required" (24h window closed). */
export const REENGAGEMENT_ERROR_CODE = 131047;

/**
 * Error string used when a sandbox-only channel refuses a live send. It is a
 * stable token, not prose, so the tool layer can map it to a structured
 * `sandbox_only` delivery reason for the model and the audit log.
 */
export const SANDBOX_SEND_BLOCKED = "sandbox_only";
export const SANDBOX_SEND_BLOCKED_REASON =
  "This workspace's WhatsApp channel is sandbox-only, so live invoices, balances, receipts and reports were not sent.";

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
  const accessToken = normalizeAccessToken(
    process.env.WHATSAPP_CLOUD_ACCESS_TOKEN || process.env.WHATSAPP_TOKEN
  );
  const phoneNumberId =
    process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() ||
    process.env.WHATSAPP_BUSINESS_PHONE_NUMBER_ID?.trim() ||
    "";
  const apiVersion = normalizeGraphApiVersion(
    process.env.WHATSAPP_API_VERSION || process.env.META_GRAPH_API_VERSION,
    "v21.0"
  );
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
  /**
   * Optional log/queue preview. Sensitive one-time codes can supply a redacted
   * preview while the actual body is sent only to Meta.
   */
  bodyPreview?: string;
  /** Internal retry handle: settle this row instead of enqueueing a duplicate. */
  queueId?: string;
  /** One-time secrets must not become retryable queue payloads. */
  skipQueue?: boolean;
  relatedType?: WhatsAppRelatedType;
  relatedId?: string;
  templateName?: string;
  /**
   * TRUE only for the one-line "you have been unsubscribed" confirmation:
   * the recipient has just opted out, so the normal suppression guard must not
   * swallow the message that tells them it worked.
   */
  allowOptOutReply?: boolean;
  /**
   * What this message is. `invoice`, `balance`, `receipt`, `report` and `otp`
   * are refused on a sandbox-only channel (`sandboxBlocksLiveSend`).
   */
  kind?: WhatsAppSendKind;
}

export interface SendWhatsAppTextResult {
  status: "queued" | "sent" | "failed";
  waMessageId: string;
  logId: string;
  error: string;
  /** Meta's numeric error code (0 when the call succeeded or never happened). */
  errorCode: number;
  /** Graph HTTP status on a cloud failure (0 when no HTTP response). */
  httpStatus?: number;
  /** Meta support trace id on a cloud failure. */
  fbtraceId?: string;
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
  /**
   * Meta Authentication templates: when set, a `button` component with
   * `sub_type: "url"` and index 0 carries the code as the copy-code parameter.
   * Required whenever the approved template includes a copy-code button.
   */
  copyCodeButton?: { code: string };
  relatedType?: WhatsAppRelatedType;
  relatedId?: string;
  /** Rendered text kept in the delivery log so the log stays human-readable. */
  bodyPreview: string;
  /** Internal retry handle: settle this row instead of enqueueing a duplicate. */
  queueId?: string;
  /** One-time secrets must not become retryable queue payloads. */
  skipQueue?: boolean;
  /** See `SendWhatsAppTextInput.kind`; defaults to `notice`. */
  kind?: WhatsAppSendKind;
}

export interface SendWhatsAppTemplateResult {
  status: "queued" | "sent" | "failed";
  waMessageId: string;
  logId: string;
  error: string;
  errorCode: number;
  /** Graph HTTP status on a cloud failure (0 when no HTTP response). */
  httpStatus?: number;
  /** Meta support trace id on a cloud failure. */
  fbtraceId?: string;
  provider: "cloud" | "manual";
  waLinkTo: string;
  templateName: string;
}

interface GraphError {
  message?: string;
  code?: number;
  error_subcode?: number;
  error_user_msg?: string;
  fbtrace_id?: string;
  /** Meta's structured detail payload, e.g. `error_data.details`. */
  error_data?: { details?: string };
}

interface GraphResponse {
  messages?: Array<{ id?: string }>;
  error?: GraphError;
}

/**
 * Builds a full, operator-readable description of a failed Graph send and logs
 * it. Keeps the HTTP status, `error.code`, `error.error_subcode`,
 * `error.error_data.details`, `error.message` and `fbtrace_id` (Meta's support
 * handle). Never drops the error silently. The phone is masked to its last four
 * digits in logs.
 */
export function describeGraphFailure(input: {
  context: string;
  httpStatus: number;
  json: GraphResponse;
  to: string;
}): { error: string; errorCode: number; httpStatus: number; fbtraceId: string } {
  const graph = input.json.error ?? {};
  const code = Number(graph.code ?? 0);
  const subcode = Number(graph.error_subcode ?? 0);
  const message = graph.message || input.json.error?.error_user_msg || "";
  const details = graph.error_data?.details ?? "";
  const fbtraceId = graph.fbtrace_id ?? "";
  const error = [
    `${input.context} HTTP ${input.httpStatus}`,
    code ? `code ${code}` : "",
    subcode ? `subcode ${subcode}` : "",
    details ? `details ${details}` : "",
    message || "no error message from Graph",
    fbtraceId ? `fbtrace_id ${fbtraceId}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  console.error("[whatsapp] Graph API send failed", {
    context: input.context,
    httpStatus: input.httpStatus,
    errorCode: code,
    errorSubcode: subcode,
    errorDetails: details,
    errorMessage: message,
    fbtrace_id: fbtraceId,
    toLast4: input.to.slice(-4),
  });
  return { error: error.slice(0, 400), errorCode: code, httpStatus: input.httpStatus, fbtraceId };
}

/**
 * Success telemetry shared by text and template sends. It deliberately contains
 * no access token (and no token-bearing config object): support can compare the
 * credential store, Meta phone number and a truncated fingerprint without
 * exposing the secret. Field names mirror the token audit used by template sync.
 */
function logWhatsAppSendSuccess(
  context: "text" | "template",
  config: ResolvedWhatsAppConfig
): void {
  const token = normalizeAccessToken(config.accessToken);
  const audit = auditAccessToken(token, `send-${context}`);
  console.info(`[whatsapp] ${context} send succeeded`, {
    tokenSource: config.tokenSource,
    phoneNumberId: config.phoneNumberId,
    fingerprint: accessTokenFingerprint(token),
    length: audit.length,
    shape: audit.shape,
  });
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

/** Meta's hard limit for a WhatsApp text message. */
export const WHATSAPP_TEXT_LIMIT = 4096;

/**
 * Leaving headroom under `WHATSAPP_TEXT_LIMIT`: the report header and the
 * per-plot breakdown can grow, and a body that lands exactly on the limit is
 * rejected by Graph.
 */
const SAFE_TEXT_LIMIT = 4000;

/**
 * Cleans a free-form WhatsApp text body so Graph never answers
 * `(#100) Invalid parameter`:
 *
 *  - strips NUL and the other C0/C1 control characters Meta refuses (newline
 *    and tab are kept — they are valid message formatting);
 *  - normalises Windows line endings and collapses 3+ blank lines;
 *  - trims and caps the result well under the 4096-character limit.
 *
 * Pure and exported so the assistant tool layer can apply exactly the same
 * rule before it builds its delivery payload.
 */
export function sanitizeWhatsAppTextBody(
  body: string | null | undefined,
  max: number = SAFE_TEXT_LIMIT
): string {
  const cleaned = (body ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/**
 * Graph API v21+ text payload. Kept in one place so every send path sends the
 * exact shape Meta expects: `messaging_product`, `recipient_type`, `type` and
 * `text.body` (with link preview off).
 */
export function buildTextMessagePayload(
  msisdn: string,
  body: string
): Record<string, unknown> {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: msisdn,
    type: "text",
    text: { preview_url: false, body },
  };
}

// ---------------------------------------------------------------------------
// Interactive messages (Zuri menus): reply buttons + list rows
// ---------------------------------------------------------------------------

export interface WhatsAppInteractiveButton {
  /** Stable reply id (≤256 chars), echoed back on the inbound webhook. */
  id: string;
  /** ≤20 chars (Meta limit). */
  title: string;
}

export interface WhatsAppInteractiveListRow {
  id: string;
  /** ≤20 chars (Meta limit). */
  title: string;
  /** ≤72 chars (Meta limit). */
  description?: string;
}

export interface WhatsAppInteractiveListSection {
  title: string;
  rows: WhatsAppInteractiveListRow[];
}

function cleanButtonTitle(title: string): string {
  return (title ?? "").replace(/\s+/g, " ").trim().slice(0, 20);
}

/**
 * Graph API v21+ interactive reply-buttons payload (max 3 buttons). Pure and
 * exported so the menu shape can be unit-tested without a network call.
 */
export function buildInteractiveButtonsPayload(input: {
  msisdn: string;
  bodyText: string;
  buttons: WhatsAppInteractiveButton[];
  footerText?: string;
}): Record<string, unknown> {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: input.msisdn,
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: sanitizeWhatsAppTextBody(input.bodyText, 1024) },
      ...(input.footerText?.trim()
        ? { footer: { text: input.footerText.trim().slice(0, 60) } }
        : {}),
      action: {
        buttons: input.buttons.slice(0, 3).map((button) => ({
          type: "reply",
          reply: {
            id: (button.id ?? "").trim().slice(0, 256),
            title: cleanButtonTitle(button.title) || "OK",
          },
        })),
      },
    },
  };
}

/**
 * Graph API v21+ interactive list payload (max 10 rows across sections).
 * Used for the four-option Platform Owner menu, where reply buttons (max 3)
 * are not enough. Pure and exported for tests.
 */
export function buildInteractiveListPayload(input: {
  msisdn: string;
  bodyText: string;
  buttonText: string;
  sections: WhatsAppInteractiveListSection[];
  footerText?: string;
}): Record<string, unknown> {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: input.msisdn,
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: sanitizeWhatsAppTextBody(input.bodyText, 1024) },
      ...(input.footerText?.trim()
        ? { footer: { text: input.footerText.trim().slice(0, 60) } }
        : {}),
      action: {
        button: (input.buttonText ?? "Options").trim().slice(0, 20) || "Options",
        sections: input.sections.map((section) => ({
          title: (section.title ?? "").trim().slice(0, 24),
          rows: section.rows.slice(0, 10).map((row) => ({
            id: (row.id ?? "").trim().slice(0, 256),
            title: cleanButtonTitle(row.title) || "Option",
            ...(row.description?.trim()
              ? { description: row.description.trim().slice(0, 72) }
              : {}),
          })),
        })),
      },
    },
  };
}

export interface SendWhatsAppInteractiveInput {
  agencyId: string;
  to: string;
  /** Fallback/preview body (also the numbered menu shown in the log). */
  body: string;
  /** Pre-built Graph payload from `buildInteractive*Payload`. */
  payload: Record<string, unknown>;
  relatedType?: WhatsAppRelatedType;
  relatedId?: string;
  allowOptOutReply?: boolean;
  kind?: WhatsAppSendKind;
}

/**
 * Sends one interactive message on the agency's own channel, mirroring
 * `sendWhatsAppText`: queue + delivery log first, sandbox/opt-out gates,
 * agency-scoped credentials, Graph failures described (never a raw token).
 * Never throws.
 */
export async function sendWhatsAppInteractive(
  input: SendWhatsAppInteractiveInput
): Promise<SendWhatsAppTextResult> {
  const msisdn = toWhatsAppMsisdn(input.to);
  const config = await resolveWhatsAppConfig(input.agencyId);
  const body = sanitizeWhatsAppTextBody(input.body);
  const preview = body;
  const queueId = (
    await enqueueOutbound({
      agencyId: input.agencyId,
      kind: queueKindFromRelated(input.relatedType),
      recipientPhone: msisdn || input.to,
      bodyPreview: preview,
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      credentialSource: config.source,
    })
  ).id;
  await markOutboundSending(input.agencyId, queueId);

  const fail = async (
    status: "failed" | "queued" | "suppressed",
    error: string,
    provider: "cloud" | "manual"
  ): Promise<SendWhatsAppTextResult> => {
    const logged = await recordWhatsAppMessage({
      agencyId: input.agencyId,
      direction: "outbound",
      waMessageId: `wa-${status === "queued" ? "manual" : "interactive-failed"}-${crypto.randomUUID().slice(0, 12)}`,
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      recipientPhone: msisdn || input.to,
      bodyPreview: preview,
      status: status === "suppressed" ? "failed" : status,
      error,
      provider,
    });
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: status === "suppressed" ? "failed" : status,
      error,
      credentialSource: config.source,
    });
    return {
      status: status === "suppressed" ? "failed" : status,
      waMessageId: "",
      logId: logged.id,
      error,
      errorCode: 0,
      provider,
      waLinkTo: msisdn,
      body,
    };
  };

  if (!msisdn) {
    return fail("failed", "Recipient phone is not a valid Kenyan number.", "manual");
  }
  if (!body) {
    return fail("failed", "The message body is empty.", "manual");
  }
  if (
    sandboxBlocksLiveSend({
      isSandboxOnly: config.sandboxOnly,
      kind: input.kind ?? "chat",
    })
  ) {
    return fail("failed", `${SANDBOX_SEND_BLOCKED}: ${SANDBOX_SEND_BLOCKED_REASON}`, "manual");
  }
  const optOut = input.allowOptOutReply
    ? { optedOut: false, reason: "" }
    : await readOptOutState(input.agencyId, msisdn);
  if (optOut.optedOut) {
    return fail(
      "failed",
      "This recipient opted out of automated WhatsApp messages from this agency.",
      "manual"
    );
  }
  if (!config.configured) {
    return fail(
      "queued",
      config.reason ||
        "This agency has not connected its own WhatsApp Business number — send with the wa.me link.",
      "manual"
    );
  }

  const pending = await recordWhatsAppMessage({
    agencyId: input.agencyId,
    direction: "outbound",
    waMessageId: `wa-pending-${crypto.randomUUID().slice(0, 12)}`,
    relatedType: input.relatedType,
    relatedId: input.relatedId,
    recipientPhone: msisdn,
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
        body: JSON.stringify(input.payload),
      }
    );
    const json = (await response.json().catch(() => ({}))) as GraphResponse;
    if (!response.ok || json.error) {
      const failure = describeGraphFailure({
        context: "WhatsApp interactive",
        httpStatus: response.status,
        json,
        to: msisdn,
      });
      await markMessageFailed(pending.id, failure.error);
      await settleOutbound({
        id: queueId,
        agencyId: input.agencyId,
        status: "failed",
        error: failure.error,
        credentialSource: config.source,
      });
      return {
        status: "failed",
        waMessageId: "",
        logId: pending.id,
        error: failure.error,
        errorCode: failure.errorCode,
        httpStatus: failure.httpStatus,
        fbtraceId: failure.fbtraceId,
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
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "sent",
      waMessageId,
      credentialSource: config.source,
    });
    logWhatsAppSendSuccess("text", config);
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
      error instanceof Error ? error.message : "Network error calling the WhatsApp API.";
    await markMessageFailed(pending.id, message);
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "failed",
      error: message,
      credentialSource: config.source,
    });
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
  /**
   * STRICT TENANT ISOLATION: credentials come from this agency's own WhatsApp
   * connection. Only the platform owner's workspace may use the deployment
   * token — an external agency never borrows Ambua Nest's number.
   */
  const config = await resolveWhatsAppConfig(input.agencyId);
  /**
   * Clean the body before it is logged or handed to Graph. Meta rejects a text
   * carrying NUL/control characters (or one past the 4096 limit) with
   * `(#100) Invalid parameter`, which is exactly what Render logged.
   */
  const body = sanitizeWhatsAppTextBody(input.body);
  const preview =
    input.bodyPreview === undefined
      ? body
      : sanitizeWhatsAppTextBody(input.bodyPreview);
  const queueId = input.skipQueue
    ? ""
    : input.queueId?.trim() ||
      (
        await enqueueOutbound({
          agencyId: input.agencyId,
          kind: queueKindFromRelated(input.relatedType),
          recipientPhone: msisdn || input.to,
          bodyPreview: preview,
          templateName: input.templateName,
          relatedType: input.relatedType,
          relatedId: input.relatedId,
          credentialSource: config.source,
        })
      ).id;
  // From this point the row is visibly in flight. If the process dies, the
  // existing reapStuckSending housekeeping can recover it to `failed`.
  await markOutboundSending(input.agencyId, queueId);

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
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "failed",
      error: "Recipient phone is not a valid Kenyan number.",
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

  // An empty body is another `(#100) Invalid parameter` waiting to happen, so
  // fail before the HTTP call instead of paying for Meta's rejection.
  if (!body) {
    const reason = "The message body is empty.";
    const logged = await recordWhatsAppMessage({
      agencyId: input.agencyId,
      direction: "outbound",
      waMessageId: `wa-failed-${crypto.randomUUID().slice(0, 12)}`,
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      recipientPhone: msisdn,
      templateName: input.templateName,
      bodyPreview: "",
      status: "failed",
      error: reason,
      provider: "manual",
    });
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "failed",
      error: reason,
    });
    return {
      status: "failed",
      waMessageId: "",
      logId: logged.id,
      error: reason,
      errorCode: 0,
      provider: "manual",
      waLinkTo: msisdn,
      body,
    };
  }

  /**
   * SANDBOX GATE: a sandbox-only channel may answer questions, but it must
   * never deliver a live invoice, balance, receipt, report or OTP. Nothing is
   * handed to Meta; the attempt is logged as suppressed so the operator can see
   * exactly what was withheld.
   */
  if (
    sandboxBlocksLiveSend({
      isSandboxOnly: config.sandboxOnly,
      kind: input.kind ?? "chat",
    })
  ) {
    const logged = await recordWhatsAppMessage({
      agencyId: input.agencyId,
      direction: "outbound",
      waMessageId: `wa-sandbox-${crypto.randomUUID().slice(0, 12)}`,
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      recipientPhone: msisdn,
      templateName: input.templateName,
      bodyPreview: preview,
      status: "failed",
      error: `${SANDBOX_SEND_BLOCKED}: ${SANDBOX_SEND_BLOCKED_REASON}`,
      provider: "manual",
    });
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "suppressed",
      error: SANDBOX_SEND_BLOCKED,
      credentialSource: config.source,
    });
    return {
      status: "failed",
      waMessageId: "",
      logId: logged.id,
      error: SANDBOX_SEND_BLOCKED_REASON,
      errorCode: 0,
      provider: "manual",
      waLinkTo: "",
      body,
    };
  }

  // Opt-out is honoured on every outbound path, before any HTTP call.
  const optOut = input.allowOptOutReply
    ? { optedOut: false, reason: "" }
    : await readOptOutState(input.agencyId, msisdn);
  if (optOut.optedOut) {
    const reason =
      "This recipient opted out of automated WhatsApp messages from this agency.";
    const logged = await recordWhatsAppMessage({
      agencyId: input.agencyId,
      direction: "outbound",
      waMessageId: `wa-suppressed-${crypto.randomUUID().slice(0, 12)}`,
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      recipientPhone: msisdn,
      templateName: input.templateName,
      bodyPreview: preview,
      status: "failed",
      error: reason,
      provider: "manual",
    });
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "suppressed",
      error: reason,
      credentialSource: config.source,
    });
    return {
      status: "failed",
      waMessageId: "",
      logId: logged.id,
      error: reason,
      errorCode: 0,
      provider: "manual",
      waLinkTo: "",
      body,
    };
  }

  if (!config.configured) {
    const reason =
      config.reason ||
      "This agency has not connected its own WhatsApp Business number — send with the wa.me link.";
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
      error: reason,
      provider: "manual",
    });
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "queued",
      error: reason,
      credentialSource: config.source,
    });
    return {
      status: "queued",
      waMessageId: "",
      logId: logged.id,
      error: reason,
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
        body: JSON.stringify(buildTextMessagePayload(msisdn, body)),
      }
    );

    const json = (await response.json().catch(() => ({}))) as GraphResponse;

    if (!response.ok || json.error) {
      const failure = describeGraphFailure({
        context: "WhatsApp text",
        httpStatus: response.status,
        json,
        to: msisdn,
      });
      await markMessageFailed(pending.id, failure.error);
      await settleOutbound({
        id: queueId,
        agencyId: input.agencyId,
        status: "failed",
        error: failure.error,
        credentialSource: config.source,
      });
      return {
        status: "failed",
        waMessageId: "",
        logId: pending.id,
        error: failure.error,
        errorCode: failure.errorCode,
        httpStatus: failure.httpStatus,
        fbtraceId: failure.fbtraceId,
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

    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "sent",
      waMessageId,
      credentialSource: config.source,
    });
    logWhatsAppSendSuccess("text", config);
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
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "failed",
      error: message,
      credentialSource: config.source,
    });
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
 * Template components. Body parameters are always first. An Authentication
 * template's copy-code button is a `url` button at index 0 whose single text
 * parameter is the code (Meta's copy_code shape).
 */
export function buildTemplateComponents(
  parameters: string[],
  copyCodeButton?: { code: string }
): Array<Record<string, unknown>> {
  const components: Array<Record<string, unknown>> = [];
  if (parameters.length > 0) {
    components.push({
      type: "body",
      parameters: parameters.map((text) => ({ type: "text", text })),
    });
  }
  if (copyCodeButton) {
    components.push({
      type: "button",
      sub_type: "url",
      index: "0",
      parameters: [{ type: "text", text: sanitizeTemplateParameter(copyCodeButton.code, 15) }],
    });
  }
  return components;
}

/**
 * Sends an approved Utility template. Outside the 24-hour window this is the
 * only delivery Meta permits, so notices and water reminders fall back here.
 */
export async function sendWhatsAppTemplate(
  input: SendWhatsAppTemplateInput
): Promise<SendWhatsAppTemplateResult> {
  const msisdn = msisdnOrError(input.to);
  /** Templates travel on the agency's own WABA — same isolation rule as text. */
  const config = await resolveWhatsAppConfig(input.agencyId);
  const languageCode = input.languageCode?.trim() || "en";
  const parameters = input.bodyParameters.map((value) =>
    sanitizeTemplateParameter(value)
  );
  const preview =
    sanitizeWhatsAppTextBody(input.bodyPreview) ||
    `[template:${input.templateName}]`;
  const queueId = input.skipQueue
    ? ""
    : input.queueId?.trim() ||
      (
        await enqueueOutbound({
          agencyId: input.agencyId,
          kind: queueKindFromRelated(input.relatedType),
          recipientPhone: msisdn || input.to,
          bodyPreview: preview,
          templateName: input.templateName,
          relatedType: input.relatedType,
          relatedId: input.relatedId,
          credentialSource: config.source,
        })
      ).id;
  await markOutboundSending(input.agencyId, queueId);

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
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "failed",
      error: "Recipient phone is not a valid Kenyan number.",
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

  // Sandbox gate — templates carry receipts, reminders and breach notices, so
  // the same refusal applies before anything reaches Meta.
  if (
    sandboxBlocksLiveSend({
      isSandboxOnly: config.sandboxOnly,
      kind: input.kind ?? "notice",
    })
  ) {
    const logged = await recordWhatsAppMessage({
      agencyId: input.agencyId,
      direction: "outbound",
      waMessageId: `wa-sandbox-${crypto.randomUUID().slice(0, 12)}`,
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      recipientPhone: msisdn,
      templateName: input.templateName,
      bodyPreview: preview,
      status: "failed",
      error: `${SANDBOX_SEND_BLOCKED}: ${SANDBOX_SEND_BLOCKED_REASON}`,
      provider: "manual",
    });
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "suppressed",
      error: SANDBOX_SEND_BLOCKED,
      credentialSource: config.source,
    });
    return {
      status: "failed",
      waMessageId: "",
      logId: logged.id,
      error: SANDBOX_SEND_BLOCKED_REASON,
      errorCode: 0,
      provider: "manual",
      waLinkTo: "",
      templateName: input.templateName,
    };
  }

  const optOut = await readOptOutState(input.agencyId, msisdn);
  if (optOut.optedOut) {
    const reason =
      "This recipient opted out of automated WhatsApp messages from this agency.";
    const logged = await recordWhatsAppMessage({
      agencyId: input.agencyId,
      direction: "outbound",
      waMessageId: `wa-suppressed-${crypto.randomUUID().slice(0, 12)}`,
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      recipientPhone: msisdn,
      templateName: input.templateName,
      bodyPreview: preview,
      status: "failed",
      error: reason,
      provider: "manual",
    });
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "suppressed",
      error: reason,
      credentialSource: config.source,
    });
    return {
      status: "failed",
      waMessageId: "",
      logId: logged.id,
      error: reason,
      errorCode: 0,
      provider: "manual",
      waLinkTo: "",
      templateName: input.templateName,
    };
  }

  if (!config.configured) {
    const reason =
      config.reason ||
      "This agency has not connected its own WhatsApp Business number — send with the wa.me link.";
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
      error: reason,
      provider: "manual",
    });
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "queued",
      error: reason,
      credentialSource: config.source,
    });
    return {
      status: "queued",
      waMessageId: "",
      logId: logged.id,
      error: reason,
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
            components: buildTemplateComponents(parameters, input.copyCodeButton),
          },
        }),
      }
    );

    const json = (await response.json().catch(() => ({}))) as GraphResponse;

    if (!response.ok || json.error) {
      const failure = describeGraphFailure({
        context: `WhatsApp template ${input.templateName}`,
        httpStatus: response.status,
        json,
        to: msisdn,
      });
      await markMessageFailed(pending.id, failure.error);
      await settleOutbound({
        id: queueId,
        agencyId: input.agencyId,
        status: "failed",
        error: failure.error,
        credentialSource: config.source,
      });
      return {
        status: "failed",
        waMessageId: "",
        logId: pending.id,
        error: failure.error,
        errorCode: failure.errorCode,
        httpStatus: failure.httpStatus,
        fbtraceId: failure.fbtraceId,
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

    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "sent",
      waMessageId,
      credentialSource: config.source,
    });
    logWhatsAppSendSuccess("template", config);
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
    await settleOutbound({
      id: queueId,
      agencyId: input.agencyId,
      status: "failed",
      error: message,
      credentialSource: config.source,
    });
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
    bodyPreview: sanitizeWhatsAppTextBody(input.body),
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
