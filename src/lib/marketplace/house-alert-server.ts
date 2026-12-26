import crypto from "crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db";
import { ensureHouseAlertSchema } from "@/db/bootstrap";
import { houseAlertClients, houseAlertDeliveries, houseAlertPushSubscriptions, houseAlertTokens, houseRequests } from "@/db/schema";
import { normalizeKenyanPhone } from "@/lib/phone";
import { serverPhoneHmac } from "./phone-hmac";
import {
  HOUSE_ALERT_MANAGE_BASE, HOUSE_ALERT_TOKEN_TTL_DAYS,
  houseAlertManageUrl, orderedHouseAlertChannels, tryHouseAlertRegistration, type HouseAlertChannel, type HouseAlertStatus,
} from "./house-alerts";
import { houseAlertChannelUnion } from "./house-alert-sql";
import { houseAlertTokenHash, normalizeHouseAlertPushSubscription, pushEndpointHash, validHouseAlertToken } from "./house-alert-security";
export { houseAlertTokenHash, houseRequestIdempotencyKey, normalizeHouseAlertPushSubscription, pushEndpointHash, validHouseAlertToken, validPushEndpoint } from "./house-alert-security";
export type { HouseAlertPushInput } from "./house-alert-security";

export type AlertDb = Pick<typeof db, "select" | "insert" | "update" | "delete">;

export function houseAlertManageBase(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.HOUSE_ALERT_MANAGE_BASE_URL?.trim() || HOUSE_ALERT_MANAGE_BASE;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return HOUSE_ALERT_MANAGE_BASE;
    return url.toString();
  } catch { return HOUSE_ALERT_MANAGE_BASE; }
}

/** The raw bearer is returned once; only its digest is stored. */
export async function issueHouseAlertToken(clientKey: string, requestId: string | null, executor: AlertDb = db) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = new Date();
  await executor.insert(houseAlertTokens).values({
    tokenHash: houseAlertTokenHash(token), clientKey, requestId,
    expiresAt: new Date(now.getTime() + HOUSE_ALERT_TOKEN_TTL_DAYS * 86_400_000), createdAt: now,
  });
  return { token, manageUrl: houseAlertManageUrl(token, houseAlertManageBase()) };
}

/** Explicit opt-in only. A later explicit opt-in can resume a previously paused/unsubscribed client. */
export async function saveHouseAlertConsent(input: {
  phone: string; requestId: string; channels: HouseAlertChannel[];
}, executor: AlertDb = db) {
  const phone = normalizeKenyanPhone(input.phone);
  const clientKey = serverPhoneHmac(phone);
  if (!phone || !clientKey || !input.channels.length) throw new Error("House alert consent requires a Kenyan phone and a channel.");
  const channels = orderedHouseAlertChannels(input.channels);
  const now = new Date();
  await executor.insert(houseAlertClients).values({ clientKey, phone, status: "active", channels, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: houseAlertClients.clientKey,
      set: {
        phone, status: "active", updatedAt: now,
        // sql.param(channels) inside the helper binds one PostgreSQL text[] parameter.
        channels: houseAlertChannelUnion(houseAlertClients.channels, channels),
      },
    });
  return issueHouseAlertToken(clientKey, input.requestId, executor);
}

export async function replayHouseAlertConsent(request: { id: string; alertOptIn: boolean; alertChannels: string[]; phoneHmac: string; clientPhone: string; requesterPhone?: string }) {
  if (!request.alertOptIn) return null;
  const phone = normalizeKenyanPhone(request.requesterPhone || request.clientPhone);
  const key = request.phoneHmac || serverPhoneHmac(phone);
  if (!key) return null;
  const [client] = await db.select({ clientKey: houseAlertClients.clientKey }).from(houseAlertClients).where(eq(houseAlertClients.clientKey, key)).limit(1);
  if (!client) return saveHouseAlertConsent({ phone, requestId: request.id, channels: orderedHouseAlertChannels(request.alertChannels) });
  return issueHouseAlertToken(key, request.id); // preserve pause/unsubscribe on retry
}

/** Optional registration is retried after a schema repair, but never rolls back a committed request. */
async function optionalConsent<T>(operation: () => Promise<T>) {
  return tryHouseAlertRegistration(async () => {
    try { return await operation(); }
    catch (error) {
      const value = error as { code?: string; cause?: { code?: string } } | null;
      const code = value?.code ?? value?.cause?.code;
      if (!["42P01", "42703", "42P10", "42704"].includes(code ?? "")) throw error;
      await ensureHouseAlertSchema(true);
      return operation();
    }
  });
}

export function saveHouseAlertConsentSafely(input: { phone: string; requestId: string; channels: HouseAlertChannel[] }) {
  return optionalConsent(() => saveHouseAlertConsent(input));
}

export function replayHouseAlertConsentSafely(request: { id: string; alertOptIn: boolean; alertChannels: string[]; phoneHmac: string; clientPhone: string; requesterPhone?: string }) {
  return optionalConsent(() => replayHouseAlertConsent(request));
}

export async function houseAlertTokenClient(token: unknown, executor: AlertDb = db) {
  if (!validHouseAlertToken(token)) return null;
  const [row] = await executor.select({ token: houseAlertTokens, client: houseAlertClients })
    .from(houseAlertTokens).innerJoin(houseAlertClients, eq(houseAlertClients.clientKey, houseAlertTokens.clientKey))
    .where(and(eq(houseAlertTokens.tokenHash, houseAlertTokenHash(token)), gt(houseAlertTokens.expiresAt, new Date())))
    .limit(1);
  return row ?? null;
}

export async function houseAlertPreferences(token: unknown) {
  const row = await houseAlertTokenClient(token);
  if (!row) return null;
  const subscriptions = await db.select({ endpointHash: houseAlertPushSubscriptions.endpointHash }).from(houseAlertPushSubscriptions)
    .where(and(eq(houseAlertPushSubscriptions.clientKey, row.client.clientKey), isNull(houseAlertPushSubscriptions.disabledAt)));
  return { status: row.client.status, channels: orderedHouseAlertChannels(row.client.channels), pushSubscriptions: subscriptions.length };
}

async function applyStatus(clientKey: string, status: HouseAlertStatus, executor: AlertDb) {
  const now = new Date();
  if (status === "unsubscribed") {
    await executor.update(houseAlertDeliveries).set({ status: "cancelled", updatedAt: now, lastError: "Client unsubscribed" })
      .where(and(eq(houseAlertDeliveries.clientKey, clientKey), eq(houseAlertDeliveries.status, "pending")));
    await executor.update(houseAlertPushSubscriptions).set({ disabledAt: now, updatedAt: now })
      .where(and(eq(houseAlertPushSubscriptions.clientKey, clientKey), isNull(houseAlertPushSubscriptions.disabledAt)));
  } else if (status === "active") {
    await executor.update(houseAlertDeliveries).set({ nextAttemptAt: now, updatedAt: now })
      .where(and(eq(houseAlertDeliveries.clientKey, clientKey), eq(houseAlertDeliveries.status, "pending")));
  }
  await executor.update(houseAlertClients).set({ status, updatedAt: now }).where(eq(houseAlertClients.clientKey, clientKey));
}

export async function setHouseAlertStatus(token: unknown, status: HouseAlertStatus) {
  const row = await houseAlertTokenClient(token);
  if (!row) return null;
  await db.transaction(async (tx) => applyStatus(row.client.clientKey, status, tx));
  return houseAlertPreferences(token);
}

/** Used only for an explicit STOP/PAUSE/START reply from a known opted-in client. */
export async function setHouseAlertStatusByPhone(phone: string, status: HouseAlertStatus): Promise<boolean> {
  const key = serverPhoneHmac(phone);
  if (!key) return false;
  const [client] = await db.select({ clientKey: houseAlertClients.clientKey }).from(houseAlertClients).where(eq(houseAlertClients.clientKey, key)).limit(1);
  if (!client) return false;
  await db.transaction(async (tx) => applyStatus(key, status, tx));
  return true;
}

export async function registerHouseAlertPush(token: unknown, raw: unknown) {
  const row = await houseAlertTokenClient(token);
  if (!row) return { ok: false as const, status: 404, error: "Alert link is invalid or expired." };
  if (row.client.status !== "active") return { ok: false as const, status: 409, error: "Resume alerts before enabling Web Push." };
  const subscription = normalizeHouseAlertPushSubscription(raw);
  if (!subscription) return { ok: false as const, status: 400, error: "Invalid browser push subscription." };
  const endpointHash = pushEndpointHash(subscription.endpoint);
  const now = new Date();
  const existing = await db.select({ endpointHash: houseAlertPushSubscriptions.endpointHash }).from(houseAlertPushSubscriptions)
    .where(and(eq(houseAlertPushSubscriptions.clientKey, row.client.clientKey), isNull(houseAlertPushSubscriptions.disabledAt)));
  if (existing.length >= 10 && !existing.some((entry) => entry.endpointHash === endpointHash)) {
    return { ok: false as const, status: 409, error: "This client already has 10 active browsers. Remove one before adding another." };
  }
  await db.transaction(async (tx) => {
    await tx.insert(houseAlertPushSubscriptions).values({
      endpointHash, clientKey: row.client.clientKey, endpoint: subscription.endpoint,
      p256dh: subscription.keys.p256dh, auth: subscription.keys.auth, createdAt: now, updatedAt: now,
    }).onConflictDoUpdate({ target: houseAlertPushSubscriptions.endpointHash, set: {
      clientKey: row.client.clientKey, endpoint: subscription.endpoint, p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth, disabledAt: null, updatedAt: now,
    } });
    await tx.update(houseAlertClients).set({
      channels: houseAlertChannelUnion(houseAlertClients.channels, ["web_push"]), updatedAt: now,
    }).where(eq(houseAlertClients.clientKey, row.client.clientKey));
    await tx.update(houseRequests).set({
      alertChannels: houseAlertChannelUnion(houseRequests.alertChannels, ["web_push"]),
    }).where(and(eq(houseRequests.phoneHmac, row.client.clientKey), eq(houseRequests.alertOptIn, true), eq(houseRequests.status, "open")));
  });
  return { ok: true as const };
}

export async function removeHouseAlertPush(token: unknown, endpoint: unknown) {
  const row = await houseAlertTokenClient(token);
  if (!row) return false;
  if (typeof endpoint !== "string" || !endpoint) return false;
  await db.delete(houseAlertPushSubscriptions).where(and(
    eq(houseAlertPushSubscriptions.endpointHash, pushEndpointHash(endpoint)), eq(houseAlertPushSubscriptions.clientKey, row.client.clientKey),
  ));
  return true;
}
