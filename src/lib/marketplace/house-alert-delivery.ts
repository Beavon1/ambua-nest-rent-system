import crypto from "crypto";
import webpush from "web-push";
import { validateOutboundUrl } from "@/lib/platform-billing-security";
import {
  normalizeAccessToken,
  normalizeGraphApiVersion,
} from "@/lib/whatsapp-access-token";
import { HOUSE_ALERT_DESK_PHONE, houseAlertMessage, houseAlertPushPayload, houseAlertSafeText, type HouseAlertChannel } from "./house-alerts";
import type { HouseAlertPushInput } from "./house-alert-security";

export interface HouseAlertProviderResult {
  kind: "sent" | "failed" | "unconfigured";
  providerId?: string;
  error?: string;
  status?: number;
}

export function houseAlertFailureAllowsFallback(result: HouseAlertProviderResult): boolean {
  if (result.kind === "unconfigured") return true;
  if (result.kind !== "failed") return false;
  return [400, 401, 403, 404, 405, 410, 422].includes(result.status ?? 0);
}

/** One browser receives a notification; another is tried only after a definitive rejection. */
export async function sendHouseAlertPushToFirstAvailable(
  subscriptions: readonly HouseAlertPushInput[],
  send: (subscription: HouseAlertPushInput) => Promise<HouseAlertProviderResult>,
  disable: (subscription: HouseAlertPushInput) => Promise<void> = async () => undefined,
): Promise<HouseAlertProviderResult> {
  let failure: HouseAlertProviderResult | null = null;
  for (const subscription of subscriptions) {
    const result = await send(subscription);
    if (result.kind === "sent") return result;
    if (result.status === 404 || result.status === 410) { await disable(subscription); continue; }
    if (result.kind === "unconfigured") continue;
    if (!houseAlertFailureAllowsFallback(result)) return result;
    failure ??= result;
  }
  return failure ?? { kind: "unconfigured", error: "No active browser subscription" };
}

export function houseAlertPushTopic(id: string): string {
  return crypto.createHash("sha256").update(id).digest("base64url").slice(0, 32);
}

export interface HouseAlertDispatchInput {
  id: string;
  to: string;
  listing: { id: string; listingCode?: string | null; title: string; eldoretArea: string; monthlyRentKes: number };
  token: string;
  manageBase?: string;
}

export function houseAlertVapidConfig(env: NodeJS.ProcessEnv = process.env) {
  const publicKey = env.HOUSE_ALERT_VAPID_PUBLIC_KEY?.trim() || env.VAPID_PUBLIC_KEY?.trim() || "";
  const privateKey = env.HOUSE_ALERT_VAPID_PRIVATE_KEY?.trim() || env.VAPID_PRIVATE_KEY?.trim() || "";
  const subject = env.HOUSE_ALERT_VAPID_SUBJECT?.trim() || env.VAPID_SUBJECT?.trim() || "mailto:management@ambuanestrealty.co.ke";
  return { publicKey, privateKey, subject, configured: Boolean(publicKey && privateKey) };
}

function hookConfig(channel: "whatsapp" | "sms", env: NodeJS.ProcessEnv) {
  if (channel === "whatsapp") return {
    url: env.HOUSE_ALERT_WHATSAPP_WEBHOOK_URL?.trim() || "",
    token: env.HOUSE_ALERT_WHATSAPP_WEBHOOK_TOKEN?.trim() || "",
  };
  const dedicated = env.HOUSE_ALERT_SMS_WEBHOOK_URL?.trim() || env.HOUSE_ALERT_SMS_GATEWAY_URL?.trim() || "";
  if (dedicated) return { url: dedicated, token: env.HOUSE_ALERT_SMS_WEBHOOK_TOKEN?.trim() || env.HOUSE_ALERT_SMS_GATEWAY_TOKEN?.trim() || "" };
  if (env.SMS_GATEWAY_URL?.trim()) return { url: env.SMS_GATEWAY_URL.trim(), token: env.SMS_GATEWAY_TOKEN?.trim() || "" };
  if (env.SCOUT_SMS_GATEWAY_URL?.trim()) return { url: env.SCOUT_SMS_GATEWAY_URL.trim(), token: env.SCOUT_SMS_GATEWAY_TOKEN?.trim() || "" };
  return { url: env.BILLING_REMINDER_SMS_URL?.trim() || "", token: env.BILLING_REMINDER_SMS_TOKEN?.trim() || "" };
}

function cloudConfig(env: NodeJS.ProcessEnv) {
  return {
    // Same normalisation as every other Graph call, so a `Bearer ` prefix or
    // whitespace pasted into the environment cannot be sent to Meta verbatim.
    token: normalizeAccessToken(env.WHATSAPP_CLOUD_ACCESS_TOKEN || env.WHATSAPP_TOKEN),
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID?.trim() || env.WHATSAPP_BUSINESS_PHONE_NUMBER_ID?.trim() || "",
    version: normalizeGraphApiVersion(
      env.WHATSAPP_API_VERSION || env.META_GRAPH_API_VERSION,
      "v21.0"
    ),
    template: env.HOUSE_ALERT_WHATSAPP_TEMPLATE?.trim() || "",
    language: env.HOUSE_ALERT_WHATSAPP_TEMPLATE_LANGUAGE?.trim() || "en",
  };
}

export function houseAlertChannelConfigured(channel: HouseAlertChannel, env: NodeJS.ProcessEnv = process.env): boolean {
  if (channel === "web_push") return houseAlertVapidConfig(env).configured;
  if (hookConfig(channel, env).url) return true;
  if (channel === "whatsapp") {
    const cloud = cloudConfig(env);
    return Boolean(cloud.template && cloud.token && cloud.phoneNumberId);
  }
  return false;
}

function providerId(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 120) : "";
}

function safeError(status: number): string { return `Provider HTTP ${status}`; }

async function responseResult(response: Response): Promise<HouseAlertProviderResult> {
  if (!response.ok) return { kind: "failed", status: response.status, error: safeError(response.status) };
  const data = await response.json().catch(() => ({})) as { id?: unknown; messageId?: unknown; sid?: unknown; messages?: Array<{ id?: unknown }> };
  return { kind: "sent", status: response.status, providerId: providerId(data.id ?? data.messageId ?? data.sid ?? data.messages?.[0]?.id) };
}

function outboundAllowed(url: string, env: NodeJS.ProcessEnv) {
  const extra = [env.MPESA_ALLOWED_OUTBOUND_HOSTS, env.HOUSE_ALERT_WEBHOOK_ALLOWED_HOSTS].filter(Boolean).join(",");
  return validateOutboundUrl(url, { ...env, MPESA_ALLOWED_OUTBOUND_HOSTS: extra });
}

export async function sendHouseAlertHook(channel: "whatsapp" | "sms", input: HouseAlertDispatchInput, fetchImpl: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<HouseAlertProviderResult> {
  const hook = hookConfig(channel, env);
  if (!hook.url) return { kind: "unconfigured", error: "No outbound hook configured" };
  const allowed = outboundAllowed(hook.url, env);
  if (!allowed.ok) return { kind: "failed", error: `Webhook URL rejected: ${allowed.reason}` };
  const message = houseAlertMessage(input.listing, input.token, input.manageBase);
  try {
    const response = await fetchImpl(hook.url, {
      method: "POST", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(12_000),
      headers: { "Content-Type": "application/json", "Idempotency-Key": `house-alert:${input.id}`, ...(hook.token ? { Authorization: `Bearer ${hook.token}` } : {}) },
      body: JSON.stringify({
        event: "house_match", idempotencyKey: `house-alert:${input.id}`, channel, to: `+${input.to}`, message: message.text,
        listingId: input.listing.id, listingCode: input.listing.listingCode || "", listingUrl: message.listingUrl,
        manageUrl: message.manageUrl, deskPhone: HOUSE_ALERT_DESK_PHONE, title: houseAlertSafeText(input.listing.title),
        area: input.listing.eldoretArea, rentKes: input.listing.monthlyRentKes,
      }),
    });
    return responseResult(response);
  } catch { return { kind: "failed", error: "Webhook request failed" }; }
}

/** Proactive WhatsApp must use an approved template when no explicit outbound hook is configured. */
export async function sendHouseAlertWhatsApp(input: HouseAlertDispatchInput, fetchImpl: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<HouseAlertProviderResult> {
  if (hookConfig("whatsapp", env).url) return sendHouseAlertHook("whatsapp", input, fetchImpl, env);
  const cloud = cloudConfig(env);
  if (!cloud.template || !cloud.token || !cloud.phoneNumberId) return { kind: "unconfigured", error: "WhatsApp hook or approved template not configured" };
  const message = houseAlertMessage(input.listing, input.token, input.manageBase);
  const parameters = [houseAlertSafeText(input.listing.title), input.listing.eldoretArea, String(input.listing.monthlyRentKes), message.listingUrl, HOUSE_ALERT_DESK_PHONE, message.manageUrl];
  try {
    const response = await fetchImpl(`https://graph.facebook.com/${encodeURIComponent(cloud.version)}/${encodeURIComponent(cloud.phoneNumberId)}/messages`, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(12_000),
      headers: { Authorization: `Bearer ${cloud.token}`, "Content-Type": "application/json", "Idempotency-Key": `house-alert:${input.id}` },
      body: JSON.stringify({
        messaging_product: "whatsapp", recipient_type: "individual", to: input.to, type: "template",
        template: { name: cloud.template, language: { code: cloud.language }, components: [{ type: "body", parameters: parameters.map((text) => ({ type: "text", text })) }] },
        biz_opaque_callback_data: `house-alert:${input.id}`,
      }),
    });
    return responseResult(response);
  } catch { return { kind: "failed", error: "WhatsApp request failed" }; }
}

export async function sendHouseAlertPush(subscription: HouseAlertPushInput, input: HouseAlertDispatchInput, env: NodeJS.ProcessEnv = process.env): Promise<HouseAlertProviderResult> {
  const vapid = houseAlertVapidConfig(env);
  if (!vapid.configured) return { kind: "unconfigured", error: "Web Push VAPID keys not configured" };
  try {
    const response = await webpush.sendNotification(subscription, JSON.stringify(houseAlertPushPayload(input.listing, input.token, input.manageBase)), {
      vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey }, TTL: 3600, urgency: "normal", timeout: 12_000, topic: houseAlertPushTopic(input.id),
    });
    return { kind: "sent", status: response.statusCode, providerId: "" };
  } catch (error) {
    const status = (error as { statusCode?: number })?.statusCode ?? 0;
    return { kind: "failed", status, error: status ? safeError(status) : "Web Push request failed" };
  }
}
