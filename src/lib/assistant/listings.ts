import { and, desc, eq, ne, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents, propertyListings } from "@/db/schema";

/**
 * Live public listings for the assistant's prompt.
 *
 * This used to be an HTTP `fetch` to `/api/public/listings`. On Render's
 * `WEB_CONCURRENCY=1` plan that loopback request queued behind the very
 * request that issued it, so the widget sat on "typing…" for tens of seconds.
 * The feed is public data, so the assistant reads it straight from PostgreSQL
 * instead: one indexed query, cached in module memory.
 *
 * Cache lifetime is short on purpose — a unit rented a minute ago should not
 * still be pitched as available, but a 60-second window keeps a chatty
 * conversation from re-running the query on every turn.
 */

export const LIVE_UNITS_LIMIT = 25;
export const LIVE_UNITS_TTL_MS = 60_000;

interface LiveUnitRow {
  id: string;
  title: string;
  unitType: string;
  eldoretArea: string;
  monthlyRentKes: number;
}

const globalForLiveUnits = globalThis as typeof globalThis & {
  __ambuaNestAssistantLiveUnits?: { at: number; value: string };
};

function formatLiveUnits(rows: LiveUnitRow[]): string {
  return rows
    .map(
      (u) =>
        `- ID: ${u.id} | Title: ${u.title} | Type: ${u.unitType} | Area: ${u.eldoretArea} | Rent: KES ${u.monthlyRentKes}/mo | Link: /houses/${u.id}`
    )
    .join("\n");
}

/**
 * Live, available, public listings formatted for the model's system prompt.
 * Returns "" when there is nothing to show or the lookup fails — a feed
 * hiccup must never break a chat turn.
 */
export async function getLiveAvailableUnits(): Promise<string> {
  const cached = globalForLiveUnits.__ambuaNestAssistantLiveUnits;
  if (cached && Date.now() - cached.at < LIVE_UNITS_TTL_MS) {
    return cached.value;
  }

  let value = "";
  try {
    value = await withDatabaseReady(async () => {
      const rows = await db
        .select({
          id: propertyListings.id,
          title: propertyListings.title,
          unitType: propertyListings.unitType,
          eldoretArea: propertyListings.eldoretArea,
          monthlyRentKes: propertyListings.monthlyRentKes,
        })
        .from(propertyListings)
        .innerJoin(
          marketplaceAgents,
          eq(marketplaceAgents.id, propertyListings.agentId)
        )
        .where(
          and(
            eq(propertyListings.moderationStatus, "live"),
            eq(propertyListings.availabilityStatus, "available"),
            eq(marketplaceAgents.verificationStatus, "verified"),
            ne(propertyListings.auditStatus, "blocked"),
            // Mirror the public feed's visibility rule exactly.
            sql`COALESCE(NULLIF(${propertyListings.visibilityScope}, ''), 'PUBLIC') = 'PUBLIC'`
          )
        )
        .orderBy(
          desc(propertyListings.lastConfirmedAt),
          desc(propertyListings.createdAt)
        )
        .limit(LIVE_UNITS_LIMIT);

      return formatLiveUnits(rows);
    });
  } catch (error) {
    console.error("[assistant/live-units] lookup failed", error);
    return "";
  }

  globalForLiveUnits.__ambuaNestAssistantLiveUnits = {
    at: Date.now(),
    value,
  };
  return value;
}
