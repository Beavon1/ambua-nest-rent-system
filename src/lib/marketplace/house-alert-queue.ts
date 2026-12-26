import crypto from "crypto";
import { and, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { houseAlertClients, houseAlertDeliveries, houseAlertListingEvents, houseRequests, marketplaceAgents, propertyListings } from "@/db/schema";
import {
  matchesHouseAlertRequest, orderedHouseAlertChannels, publicHouseAlertListing,
  type HouseAlertChannel, type HouseAlertListing,
} from "./house-alerts";

function newEventId() { return `hae_${crypto.randomBytes(16).toString("hex")}`; }
function newDeliveryId() { return `had_${crypto.randomBytes(16).toString("hex")}`; }

export async function getHouseAlertListing(listingId: string): Promise<HouseAlertListing | null> {
  const [row] = await db.select({ listing: propertyListings, verification: marketplaceAgents.verificationStatus }).from(propertyListings)
    .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId)).where(eq(propertyListings.id, listingId)).limit(1);
  return row ? { ...row.listing, agentVerificationStatus: row.verification } : null;
}

/** Processes one outbox event under a row lock; replay is a no-op. */
export async function processHouseAlertEvent(eventId: string): Promise<number> {
  return db.transaction(async (tx) => {
    const [event] = await tx.select().from(houseAlertListingEvents).where(eq(houseAlertListingEvents.id, eventId)).for("update", { skipLocked: true }).limit(1);
    if (!event || event.processedAt) return 0;
    const [row] = await tx.select({ listing: propertyListings, verification: marketplaceAgents.verificationStatus }).from(propertyListings)
      .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId)).where(eq(propertyListings.id, event.listingId)).limit(1);
    const now = new Date();
    if (!row || !publicHouseAlertListing({ ...row.listing, agentVerificationStatus: row.verification })) {
      await tx.update(houseAlertListingEvents).set({ processedAt: now, lastError: "" }).where(eq(houseAlertListingEvents.id, event.id));
      return 0;
    }
    const requests = await tx.select({ request: houseRequests }).from(houseRequests)
      .innerJoin(houseAlertClients, eq(houseAlertClients.clientKey, houseRequests.phoneHmac))
      .where(and(
        eq(houseRequests.alertOptIn, true), eq(houseRequests.status, "open"), eq(houseAlertClients.status, "active"),
        lte(houseRequests.createdAt, event.eventAt), or(isNull(houseRequests.expiresAt), gt(houseRequests.expiresAt, now)),
      )).orderBy(desc(houseRequests.createdAt));
    const grouped = new Map<string, { requestId: string; channels: HouseAlertChannel[] }>();
    const listing = { ...row.listing, agentVerificationStatus: row.verification };
    for (const { request } of requests) {
      if (!request.phoneHmac || !matchesHouseAlertRequest(listing, request, now)) continue;
      const channels = orderedHouseAlertChannels(request.alertChannels);
      if (!channels.length) continue;
      const previous = grouped.get(request.phoneHmac);
      grouped.set(request.phoneHmac, {
        requestId: previous?.requestId ?? request.id,
        channels: orderedHouseAlertChannels([...(previous?.channels ?? []), ...channels]),
      });
    }
    let queued = 0;
    for (const [clientKey, match] of grouped) {
      const rows = await tx.insert(houseAlertDeliveries).values({
        id: newDeliveryId(), clientKey, listingId: event.listingId, requestId: match.requestId,
        eventAt: event.eventAt, channels: match.channels, createdAt: now, updatedAt: now, nextAttemptAt: now,
      }).onConflictDoUpdate({
        target: [houseAlertDeliveries.clientKey, houseAlertDeliveries.listingId],
        set: {
          requestId: match.requestId, eventAt: event.eventAt, status: "pending", attempts: 0,
          channels: match.channels,
          nextAttemptAt: now, lockedUntil: null, lastError: "", updatedAt: now,
        },
        setWhere: sql`${houseAlertDeliveries.status} IN ('pending', 'failed') AND ${houseAlertDeliveries.eventAt} < ${event.eventAt}`,
      }).returning({ id: houseAlertDeliveries.id });
      queued += rows.length;
    }
    await tx.update(houseAlertListingEvents).set({ processedAt: now, lastError: "" }).where(eq(houseAlertListingEvents.id, event.id));
    return queued;
  });
}

/** Route hook: process the trigger event immediately; a manual fallback keeps older databases safe. */
export async function enqueueHouseAlertMatches(listingId: string): Promise<number> {
  const [latest] = await db.select().from(houseAlertListingEvents).where(eq(houseAlertListingEvents.listingId, listingId))
    .orderBy(desc(houseAlertListingEvents.eventAt)).limit(1);
  if (latest && (!latest.processedAt || latest.eventAt.getTime() > Date.now() - 10_000)) {
    return latest.processedAt ? 0 : processHouseAlertEvent(latest.id);
  }
  const listing = await getHouseAlertListing(listingId);
  if (!listing || !publicHouseAlertListing(listing)) return 0;
  const [event] = await db.insert(houseAlertListingEvents).values({ id: newEventId(), listingId }).returning({ id: houseAlertListingEvents.id });
  return processHouseAlertEvent(event.id);
}

/** Publication must not fail if matching is temporarily unavailable; the trigger/cron retries it. */
export async function queueHouseAlertMatchesSafely(listingId: string): Promise<void> {
  try { await enqueueHouseAlertMatches(listingId); }
  catch (error) { console.error("[house-alerts] matching deferred to outbox:", error instanceof Error ? error.message : "database error"); }
}

export async function processPendingHouseAlertEvents(limit = 25) {
  const now = new Date();
  const events = await db.select({ id: houseAlertListingEvents.id }).from(houseAlertListingEvents)
    .where(and(isNull(houseAlertListingEvents.processedAt), lte(houseAlertListingEvents.nextAttemptAt, now)))
    .orderBy(houseAlertListingEvents.eventAt).limit(limit);
  let queued = 0;
  let processed = 0;
  for (const event of events) {
    try { queued += await processHouseAlertEvent(event.id); processed += 1; }
    catch {
      await db.update(houseAlertListingEvents).set({
        attempts: sql`${houseAlertListingEvents.attempts} + 1`, nextAttemptAt: new Date(Date.now() + 60_000), lastError: "Matching failed; retry scheduled",
      }).where(eq(houseAlertListingEvents.id, event.id));
    }
  }
  return { processed, queued };
}
