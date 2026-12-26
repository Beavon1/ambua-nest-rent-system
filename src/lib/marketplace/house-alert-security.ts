import crypto from "crypto";
import { HOUSE_ALERT_TOKEN_PATTERN } from "./house-alerts";

export function houseAlertTokenHash(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function validHouseAlertToken(token: unknown): token is string {
  return typeof token === "string" && HOUSE_ALERT_TOKEN_PATTERN.test(token);
}

export function houseRequestIdempotencyKey(raw: string, phoneHmac: string): string {
  const key = raw.trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 63);
  return key && phoneHmac ? `${phoneHmac.slice(0, 16)}_${key}` : key;
}

const PUSH_HOSTS = new Set(["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"]);

export function validPushEndpoint(raw: unknown, env: NodeJS.ProcessEnv = process.env): string {
  if (typeof raw !== "string" || raw.length > 2048) return "";
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return "";
    const host = url.hostname.toLowerCase();
    const extra = (env.HOUSE_ALERT_PUSH_ENDPOINT_HOSTS ?? "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
    if (PUSH_HOSTS.has(host) || host.endsWith(".notify.windows.com") || host.endsWith(".push.services.mozilla.com") || host.endsWith(".push.apple.com") || extra.includes(host)) return url.toString();
  } catch { /* invalid URL */ }
  return "";
}

export interface HouseAlertPushInput { endpoint: string; keys: { p256dh: string; auth: string } }

export function normalizeHouseAlertPushSubscription(raw: unknown, env: NodeJS.ProcessEnv = process.env): HouseAlertPushInput | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = validPushEndpoint(value.endpoint, env);
  const p256dh = typeof value.keys?.p256dh === "string" ? value.keys.p256dh.trim().replace(/=+$/, "") : "";
  const auth = typeof value.keys?.auth === "string" ? value.keys.auth.trim().replace(/=+$/, "") : "";
  if (!endpoint || !/^[A-Za-z0-9_-]{87}$/.test(p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(auth)) return null;
  return { endpoint, keys: { p256dh, auth } };
}

export function pushEndpointHash(endpoint: string): string {
  return crypto.createHash("sha256").update(endpoint).digest("hex");
}
