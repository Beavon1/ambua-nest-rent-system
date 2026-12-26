import { and, desc, eq, gt, isNull, lte, or } from "drizzle-orm";
import { db } from "@/db";
import {
  houseAlertClients, houseAlertDeliveries, houseAlertPushSubscriptions, houseRequests, marketplaceAgents, propertyListings,
  type HouseAlertClientRow, type HouseAlertDeliveryRow,
} from "@/db/schema";
import { eatDateISO } from "@/lib/time-eat";
import {
  HOUSE_ALERT_DEFAULT_COOLDOWN_MINUTES, HOUSE_ALERT_DEFAULT_DAILY_LIMIT, HOUSE_ALERT_MAX_ATTEMPTS,
  houseAlertRetryAt, matchesHouseAlertRequest, nextHouseAlertSlot, orderedHouseAlertChannels, publicHouseAlertListing,
  type HouseAlertChannel, type HouseAlertListing,
} from "./house-alerts";
import { houseAlertManageBase, issueHouseAlertToken } from "./house-alert-server";
import { pushEndpointHash } from "./house-alert-security";
import { houseAlertChannelConfigured, houseAlertFailureAllowsFallback, sendHouseAlertHook, sendHouseAlertPush, sendHouseAlertPushToFirstAvailable, sendHouseAlertWhatsApp, type HouseAlertProviderResult } from "./house-alert-delivery";
import { processPendingHouseAlertEvents } from "./house-alert-queue";

const LEASE_MS = 2 * 60_000;
const UNCONFIGURED_RETRY_MS = 60 * 60_000;

function positive(value: string | undefined, fallback: number, max: number) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

export function houseAlertRatePolicy(env: NodeJS.ProcessEnv = process.env) {
  return {
    cooldownMinutes: positive(env.HOUSE_ALERT_RATE_LIMIT_MINUTES, HOUSE_ALERT_DEFAULT_COOLDOWN_MINUTES, 1440),
    dailyLimit: positive(env.HOUSE_ALERT_DAILY_LIMIT, HOUSE_ALERT_DEFAULT_DAILY_LIMIT, 100),
  };
}

interface Claimed { job: HouseAlertDeliveryRow; client: HouseAlertClientRow; listing: HouseAlertListing; channels: HouseAlertChannel[] }

async function activeMatches(clientKey: string, listing: HouseAlertListing, eventAt: Date, now: Date, executor: Pick<typeof db, "select"> = db) {
  const requests = await executor.select().from(houseRequests).where(and(
    eq(houseRequests.phoneHmac, clientKey), eq(houseRequests.alertOptIn, true), eq(houseRequests.status, "open"),
    lte(houseRequests.createdAt, eventAt), or(isNull(houseRequests.expiresAt), gt(houseRequests.expiresAt, now)),
  ));
  return requests.filter((request) => matchesHouseAlertRequest(listing, request, now));
}

async function claimHouseAlertDelivery(id: string): Promise<Claimed | null> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [job] = await tx.select().from(houseAlertDeliveries).where(and(
      eq(houseAlertDeliveries.id, id), eq(houseAlertDeliveries.status, "pending"), lte(houseAlertDeliveries.nextAttemptAt, now),
      or(isNull(houseAlertDeliveries.lockedUntil), lte(houseAlertDeliveries.lockedUntil, now)),
    )).for("update", { skipLocked: true }).limit(1);
    if (!job) return null;
    const [client] = await tx.select().from(houseAlertClients).where(eq(houseAlertClients.clientKey, job.clientKey)).for("update").limit(1);
    if (!client || client.status === "unsubscribed") {
      await tx.update(houseAlertDeliveries).set({ status: "cancelled", lastError: "Client unsubscribed", updatedAt: now }).where(eq(houseAlertDeliveries.id, job.id));
      return null;
    }
    if (client.status !== "active") {
      await tx.update(houseAlertDeliveries).set({ nextAttemptAt: new Date(now.getTime() + UNCONFIGURED_RETRY_MS), updatedAt: now }).where(eq(houseAlertDeliveries.id, job.id));
      return null;
    }
    const [row] = await tx.select({ listing: propertyListings, verification: marketplaceAgents.verificationStatus }).from(propertyListings)
      .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId)).where(eq(propertyListings.id, job.listingId)).limit(1);
    if (!row || !publicHouseAlertListing({ ...row.listing, agentVerificationStatus: row.verification })) {
      await tx.update(houseAlertDeliveries).set({ status: "cancelled", lastError: "Listing is no longer public and available", updatedAt: now }).where(eq(houseAlertDeliveries.id, job.id));
      return null;
    }
    const listing = { ...row.listing, agentVerificationStatus: row.verification };
    const requests = await activeMatches(client.clientKey, listing, job.eventAt, now, tx);
    if (!requests.length) {
      await tx.update(houseAlertDeliveries).set({ status: "cancelled", lastError: "No active matching request", updatedAt: now }).where(eq(houseAlertDeliveries.id, job.id));
      return null;
    }
    const channels = orderedHouseAlertChannels(requests.flatMap((request) => request.alertChannels));
    if (!channels.length) {
      await tx.update(houseAlertDeliveries).set({ status: "cancelled", lastError: "No opted-in channel", updatedAt: now }).where(eq(houseAlertDeliveries.id, job.id));
      return null;
    }
    const slot = nextHouseAlertSlot(client, now, houseAlertRatePolicy());
    if (slot) {
      await tx.update(houseAlertDeliveries).set({ nextAttemptAt: slot, updatedAt: now }).where(eq(houseAlertDeliveries.id, job.id));
      return null;
    }
    const lease = new Date(now.getTime() + LEASE_MS);
    await tx.update(houseAlertClients).set({ dispatchLeaseUntil: lease, updatedAt: now }).where(eq(houseAlertClients.clientKey, client.clientKey));
    await tx.update(houseAlertDeliveries).set({ lockedUntil: lease, channels, updatedAt: now }).where(eq(houseAlertDeliveries.id, job.id));
    return { job: { ...job, lockedUntil: lease, channels }, client, listing, channels };
  });
}

async function canStillSend(job: HouseAlertDeliveryRow): Promise<"active" | "paused" | "cancelled"> {
  const [client] = await db.select({ status: houseAlertClients.status }).from(houseAlertClients).where(eq(houseAlertClients.clientKey, job.clientKey)).limit(1);
  if (!client || client.status === "unsubscribed") return "cancelled";
  if (client.status !== "active") return "paused";
  const [row] = await db.select({ listing: propertyListings, verification: marketplaceAgents.verificationStatus }).from(propertyListings)
    .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId)).where(eq(propertyListings.id, job.listingId)).limit(1);
  return row && publicHouseAlertListing({ ...row.listing, agentVerificationStatus: row.verification }) ? "active" : "cancelled";
}

async function clearLease(job: HouseAlertDeliveryRow) {
  if (!job.lockedUntil) return;
  await db.update(houseAlertClients).set({ dispatchLeaseUntil: null, updatedAt: new Date() })
    .where(and(eq(houseAlertClients.clientKey, job.clientKey), eq(houseAlertClients.dispatchLeaseUntil, job.lockedUntil)));
}

async function settle(job: HouseAlertDeliveryRow, result: { status: "sent" | "pending" | "failed" | "cancelled"; channel?: HouseAlertChannel; providerId?: string; error?: string; next?: Date; attempts?: number }) {
  const now = new Date();
  await db.transaction(async (tx) => {
    const [updated] = await tx.update(houseAlertDeliveries).set({
      status: result.status, sentChannel: result.channel ?? "", providerId: result.providerId ?? "", lastError: result.error ?? "",
      attempts: result.attempts ?? job.attempts, nextAttemptAt: result.next ?? now, lockedUntil: null,
      sentAt: result.status === "sent" ? now : null, updatedAt: now,
    }).where(and(eq(houseAlertDeliveries.id, job.id), eq(houseAlertDeliveries.status, "pending"))).returning({ id: houseAlertDeliveries.id });
    if (!updated) return;
    if (result.status === "sent") {
      const [client] = await tx.select().from(houseAlertClients).where(eq(houseAlertClients.clientKey, job.clientKey)).for("update").limit(1);
      if (client) {
        const day = eatDateISO(now);
        await tx.update(houseAlertClients).set({
          lastSentAt: now, sentDay: day, sentCount: client.sentDay === day ? client.sentCount + 1 : 1,
          dispatchLeaseUntil: null, updatedAt: now,
        }).where(eq(houseAlertClients.clientKey, job.clientKey));
      }
    } else if (job.lockedUntil) {
      await tx.update(houseAlertClients).set({ dispatchLeaseUntil: null, updatedAt: now })
        .where(and(eq(houseAlertClients.clientKey, job.clientKey), eq(houseAlertClients.dispatchLeaseUntil, job.lockedUntil)));
    }
  });
}

async function sendPush(claimed: Claimed, token: string): Promise<HouseAlertProviderResult> {
  if (!houseAlertChannelConfigured("web_push")) return { kind: "unconfigured", error: "Web Push VAPID keys not configured" };
  const subscriptions = await db.select().from(houseAlertPushSubscriptions).where(and(
    eq(houseAlertPushSubscriptions.clientKey, claimed.client.clientKey), isNull(houseAlertPushSubscriptions.disabledAt),
  )).orderBy(houseAlertPushSubscriptions.createdAt, houseAlertPushSubscriptions.endpointHash).limit(10);
  if (!subscriptions.length) return { kind: "unconfigured", error: "No active browser subscription" };
  const input = { id: claimed.job.id, to: claimed.client.phone, listing: claimed.listing as { id: string; title: string; eldoretArea: string; monthlyRentKes: number }, token, manageBase: houseAlertManageBase() };
  return sendHouseAlertPushToFirstAvailable(
    subscriptions.map((subscription) => ({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } })),
    (subscription) => sendHouseAlertPush(subscription, input),
    async (subscription) => { await db.update(houseAlertPushSubscriptions).set({ disabledAt: new Date(), updatedAt: new Date() }).where(eq(houseAlertPushSubscriptions.endpointHash, pushEndpointHash(subscription.endpoint))); },
  );
}

async function dispatchHouseAlert(claimed: Claimed): Promise<"sent" | "failed" | "deferred" | "cancelled"> {
  const { job, client, listing } = claimed;
  const token = await issueHouseAlertToken(client.clientKey, job.requestId);
  const input = { id: job.id, to: client.phone, listing: listing as { id: string; title: string; eldoretArea: string; monthlyRentKes: number }, token: token.token, manageBase: houseAlertManageBase() };
  let failures = 0;
  let unavailable = 0;
  let lastError = "";
  for (const channel of claimed.channels) {
    const state = await canStillSend(job);
    if (state !== "active") {
      if (state === "paused") await settle(job, { status: "pending", next: new Date(Date.now() + UNCONFIGURED_RETRY_MS) });
      else await settle(job, { status: "cancelled", error: "Client or listing is no longer active" });
      return state === "paused" ? "deferred" : "cancelled";
    }
    let result: HouseAlertProviderResult;
    if (channel === "web_push") result = await sendPush(claimed, token.token);
    else if (channel === "whatsapp") result = await sendHouseAlertWhatsApp(input);
    else result = await sendHouseAlertHook("sms", input);
    if (result.kind === "sent") {
      await settle(job, { status: "sent", channel, providerId: result.providerId, attempts: job.attempts + 1 });
      return "sent";
    }
    if (result.kind === "unconfigured") unavailable += 1;
    else failures += 1;
    lastError = result.error ?? "Delivery failed";
    if (result.kind === "failed" && !houseAlertFailureAllowsFallback(result)) break;
  }
  if (failures === 0 && unavailable > 0) {
    await settle(job, { status: "pending", next: new Date(Date.now() + UNCONFIGURED_RETRY_MS), error: lastError || "No configured delivery channel" });
    return "deferred";
  }
  const attempts = job.attempts + 1;
  await settle(job, {
    status: attempts >= HOUSE_ALERT_MAX_ATTEMPTS ? "failed" : "pending", attempts, error: lastError || "Delivery failed",
    next: houseAlertRetryAt(attempts),
  });
  return attempts >= HOUSE_ALERT_MAX_ATTEMPTS ? "failed" : "deferred";
}

export async function runHouseAlertWorker(limit = 25) {
  const capped = Math.max(1, Math.min(50, Math.floor(limit) || 25));
  const events = await processPendingHouseAlertEvents(capped);
  const now = new Date();
  const jobs = await db.select({ id: houseAlertDeliveries.id }).from(houseAlertDeliveries).where(and(
    eq(houseAlertDeliveries.status, "pending"), lte(houseAlertDeliveries.nextAttemptAt, now),
    or(isNull(houseAlertDeliveries.lockedUntil), lte(houseAlertDeliveries.lockedUntil, now)),
  )).orderBy(houseAlertDeliveries.nextAttemptAt, desc(houseAlertDeliveries.createdAt)).limit(capped);
  const result = { events: events.processed, queued: events.queued, sent: 0, failed: 0, deferred: 0, cancelled: 0 };
  for (const candidate of jobs) {
    let claimed: Claimed | null = null;
    try {
      claimed = await claimHouseAlertDelivery(candidate.id);
      if (!claimed) { result.deferred += 1; continue; }
      const outcome = await dispatchHouseAlert(claimed);
      result[outcome] += 1;
    } catch (error) {
      if (claimed) await clearLease(claimed.job).catch(() => undefined);
      await db.update(houseAlertDeliveries).set({ lockedUntil: null, nextAttemptAt: new Date(Date.now() + 60_000), lastError: "Worker retry scheduled", updatedAt: new Date() })
        .where(and(eq(houseAlertDeliveries.id, candidate.id), eq(houseAlertDeliveries.status, "pending"))).catch(() => undefined);
      console.error("[house-alerts] worker retry scheduled:", error instanceof Error ? error.message : "unknown error");
      result.deferred += 1;
    }
  }
  return result;
}
