/**
 * Thin Meta Cloud API sender for the **platform-owned marketplace auto-matcher**.
 *
 * This endpoint intentionally uses the deployment's `WHATSAPP_PHONE_NUMBER_ID`
 * + access token so the existing house-match auto-reply keeps its documented
 * platform-number behaviour. It is NOT a general tenant sender: Scout OTPs,
 * receipts and other agency messages must use `sendWhatsAppText` /
 * `sendWhatsAppTemplate` with an explicit `agencyId`, which resolve that
 * agency's own encrypted credentials. Never throw from this matcher adapter.
 */
import { describeGraphFailure, getWhatsAppCloudConfig } from "@/lib/whatsapp-send";
import type { MatcherSender } from "./matcher";

export const cloudApiSender: MatcherSender = {
  async sendText(to, body) {
    const config = getWhatsAppCloudConfig();
    if (!config.configured) {
      return { ok: false, error: "WhatsApp Cloud API not configured (WHATSAPP_PHONE_NUMBER_ID / token missing)" };
    }
    const msisdn = to.replace(/[^\d]/g, "");
    if (!msisdn) return { ok: false, error: "invalid recipient" };
    try {
      const response = await fetch(`https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`, {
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
          text: { preview_url: true, body: body.slice(0, 4096) },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await response.json().catch(() => ({}))) as {
        messages?: Array<{ id?: string }>;
        error?: { message?: string; code?: number; error_subcode?: number; fbtrace_id?: string };
      };
      if (!response.ok || json.error) {
        const failure = describeGraphFailure({
          context: "WhatsApp text",
          httpStatus: response.status,
          json,
          to: msisdn,
        });
        return { ok: false, error: failure.error };
      }
      return { ok: true, waMessageId: json.messages?.[0]?.id ?? "" };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
};
