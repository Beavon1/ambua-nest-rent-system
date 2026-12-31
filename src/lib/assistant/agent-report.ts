/**
 * Pure decision logic behind `send_agent_report_whatsapp`.
 *
 * The tool executor owns the database and the Graph call; everything that can
 * be decided without either lives here so the two rules that matter are unit
 * testable on their own:
 *
 *   1. RECIPIENT RESOLUTION — a shared-code `/dashboard` admin session has no
 *      personal phone on the identity, so the number is resolved from the
 *      signed-in staff member's own row and then from the workspace's primary
 *      contact. The workspace fallback is only trusted when the branding row
 *      belongs to the same verified `agencyId`; a platform fallback must never
 *      become somebody else's destination (PR #97).
 *   2. FAILURE CLASSIFICATION — Meta's `errorCode` / HTTP status is turned into
 *      a stable reason the model can explain ("outside the 24-hour window",
 *      "no phone on file", "Meta rejected the message") instead of a generic
 *      "technical error".
 */
import {
  REENGAGEMENT_ERROR_CODE,
  type SendWhatsAppTextResult,
} from "@/lib/whatsapp-send";
import { isPlatformPhone } from "@/lib/platform-contact";
import { normalizeKenyanPhone } from "./identity";

/** Structured outcome of `send_agent_report_whatsapp`. */
export type AgentReportDeliveryReason =
  | "sent"
  | "no_phone"
  | "recipient_scope_mismatch"
  | "workspace_lookup_failed"
  | "whatsapp_not_configured"
  | "whatsapp_window_closed"
  | "sandbox_only"
  | "meta_rejected"
  | "invalid_recipient"
  | "empty_body"
  | "send_failed";

export interface AgentReportDestinationInput {
  /** Verified identity phone (WhatsApp sender / OTP). "" for a dashboard session. */
  identityPhone: string;
  /** Signed-in staff member's own number, read from the scoped payload. */
  staffPhone: string;
  /** Workspace/agency primary contact number (already platform-suppressed). */
  workspacePhone: string;
  /** Verified workspace. */
  agencyId: string;
  /** `branding.agencyId` — the workspace the branding row was built for. */
  brandingAgencyId: string;
  /** `branding.isPlatform` — TRUE only for the Ambua Nest workspace itself. */
  brandingIsPlatform: boolean;
}

export interface AgentReportDestination {
  /** Digits-only E.164 (`2547…`) ready for Graph, or "" when unusable. */
  phone: string;
  source: "identity" | "staff" | "workspace" | "";
  reason: "ok" | "no_phone" | "branding_scope_mismatch";
}

/**
 * Resolves the report recipient, strongest credential first:
 *
 *   identity phone → the staff member's own number → the workspace's primary
 *   contact number.
 *
 * The workspace fallback is skipped unless the branding row is the verified
 * workspace's own row. That is the PR #97 guarantee: a seeded platform number
 * can never be substituted for an external agency, and a branding fallback for
 * a different (or missing) workspace can never leak across agencies.
 */
export function resolveAgentReportDestination(
  input: AgentReportDestinationInput
): AgentReportDestination {
  const identityPhone = normalizeKenyanPhone(input.identityPhone);
  if (identityPhone) {
    return { phone: identityPhone, source: "identity", reason: "ok" };
  }

  const staffPhone = normalizeKenyanPhone(input.staffPhone);
  if (staffPhone) {
    return { phone: staffPhone, source: "staff", reason: "ok" };
  }

  // Fail closed: only this workspace's own branding row may supply the
  // fallback number.
  if (!input.agencyId || input.brandingAgencyId !== input.agencyId) {
    return { phone: "", source: "", reason: "branding_scope_mismatch" };
  }

  const workspacePhone = normalizeKenyanPhone(input.workspacePhone);
  if (!workspacePhone) {
    return { phone: "", source: "", reason: "no_phone" };
  }
  // A seeded Ambua Nest number is never a valid destination for another
  // company's report (PR #97), even if it leaked into a branding row.
  if (!input.brandingIsPlatform && isPlatformPhone(workspacePhone)) {
    return { phone: "", source: "", reason: "branding_scope_mismatch" };
  }
  return { phone: workspacePhone, source: "workspace", reason: "ok" };
}

export interface AgentReportDeliveryClassification {
  delivered: boolean;
  reason: AgentReportDeliveryReason;
  /** Admin-facing explanation, safe to hand straight to the model. */
  message: string;
}

const REENGAGEMENT_PATTERN =
  /re-?engagement|24[ -]?hour|outside the (allowed|service) window/i;

/**
 * Turns a `sendWhatsAppText` result into a stable reason + explanation.
 *
 * `queued` is NOT delivery: it is the manual wa.me fallback used when the
 * agency has no connected WhatsApp number, so the admin is told the report was
 * not actually sent and is offered the inline copy instead.
 */
export function classifyAgentReportDelivery(
  send: SendWhatsAppTextResult
): AgentReportDeliveryClassification {
  if (send.status === "sent") {
    return {
      delivered: true,
      reason: "sent",
      message: "The portfolio report was sent to your WhatsApp.",
    };
  }

  // `queued` is only returned on the manual path (no connected WhatsApp
  // number for this agency). It is not delivery.
  if (send.status === "queued") {
    return {
      delivered: false,
      reason: "whatsapp_not_configured",
      message:
        send.error ||
        "This workspace has no connected WhatsApp Business number, so the report was not sent. It can be read inline instead.",
    };
  }

  const detail = send.error || "WhatsApp did not accept the report.";

  /**
   * Sandbox channel: the message never left the building on purpose. This is a
   * deliberate refusal, not a provider fault, and the model is told so plainly.
   */
  if (/sandbox/i.test(detail)) {
    return {
      delivered: false,
      reason: "sandbox_only",
      message:
        "This workspace's WhatsApp channel is set to sandbox only, so live invoices, balances, receipts and reports are deliberately not sent. Switch the channel to live in Settings → Channels when you are ready.",
    };
  }

  // Meta's re-engagement code, or the same rejection described in prose.
  if (send.errorCode === REENGAGEMENT_ERROR_CODE || REENGAGEMENT_PATTERN.test(detail)) {
    return {
      delivered: false,
      reason: "whatsapp_window_closed",
      message:
        "WhatsApp only accepts a free-form report within 24 hours of the last message from that number. The desk can send it as an approved template, or you can read it inline here.",
    };
  }

  if (/not a valid kenyan number/i.test(detail)) {
    return {
      delivered: false,
      reason: "invalid_recipient",
      message:
        "The recipient number on file is not a valid Kenyan mobile number, so WhatsApp could not deliver the report.",
    };
  }

  if (/body is empty/i.test(detail)) {
    return {
      delivered: false,
      reason: "empty_body",
      message: detail,
    };
  }

  if (send.httpStatus && send.httpStatus >= 400) {
    return {
      delivered: false,
      reason: "meta_rejected",
      message: detail,
    };
  }

  return {
    delivered: false,
    reason: "send_failed",
    message: detail,
  };
}
