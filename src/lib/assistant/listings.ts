import { and, desc, eq, ne, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents, propertyListings } from "@/db/schema";

/**
 * Live public listings for the assistant's prompt and public house-hunter
 * tools.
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

export interface PublicAssistantUnit {
  id: string;
  listingCode: string;
  title: string;
  unitType: string;
  eldoretArea: string;
  monthlyRentKes: number;
  depositKes: number | null;
  viewingFeeKes: number | null;
  availabilityStatus: string;
  deepLink: string;
}

interface LiveUnitRow {
  id: string;
  listingCode: string;
  title: string;
  unitType: string;
  eldoretArea: string;
  monthlyRentKes: number;
  depositKes: number | null;
  viewingFeeKes: number | null;
  availabilityStatus: string;
}

const globalForLiveUnits = globalThis as typeof globalThis & {
  __ambuaNestAssistantLiveUnits?: { at: number; value: string; units: PublicAssistantUnit[] };
};

function toPublicUnit(row: LiveUnitRow): PublicAssistantUnit {
  return {
    id: row.id,
    listingCode: row.listingCode,
    title: row.title,
    unitType: row.unitType,
    eldoretArea: row.eldoretArea,
    monthlyRentKes: row.monthlyRentKes,
    depositKes: row.depositKes && row.depositKes > 0 ? row.depositKes : null,
    viewingFeeKes:
      row.viewingFeeKes && row.viewingFeeKes > 0 ? row.viewingFeeKes : null,
    availabilityStatus: row.availabilityStatus,
    deepLink: `/houses?listing=${encodeURIComponent(row.listingCode)}`,
  };
}

function formatLiveUnits(units: PublicAssistantUnit[]): string {
  return units
    .map(
      (u) =>
        `- Code: ${u.listingCode} | Title: ${u.title} | Type: ${u.unitType} | Area: ${u.eldoretArea} | Rent: KES ${u.monthlyRentKes}/mo | Deposit: ${u.depositKes === null ? "not stated" : `KES ${u.depositKes}`} | Viewing fee: ${u.viewingFeeKes === null ? "charges apply" : `KES ${u.viewingFeeKes}`} | Status: ${u.availabilityStatus} | Link: ${u.deepLink}`
    )
    .join("\n");
}

async function loadPublicUnits(): Promise<PublicAssistantUnit[]> {
  const cached = globalForLiveUnits.__ambuaNestAssistantLiveUnits;
  if (cached && Date.now() - cached.at < LIVE_UNITS_TTL_MS) {
    return cached.units;
  }

  let units: PublicAssistantUnit[] = [];
  try {
    const rows = await withDatabaseReady(async () => {
      return await db
        .select({
          id: propertyListings.id,
          listingCode: propertyListings.listingCode,
          title: propertyListings.title,
          unitType: propertyListings.unitType,
          eldoretArea: propertyListings.eldoretArea,
          monthlyRentKes: propertyListings.monthlyRentKes,
          depositKes: propertyListings.depositKes,
          viewingFeeKes: propertyListings.viewingFeeKes,
          availabilityStatus: propertyListings.availabilityStatus,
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
    });
    units = rows.map(toPublicUnit);
  } catch (error) {
    console.error("[assistant/live-units] lookup failed", error);
    return [];
  }

  globalForLiveUnits.__ambuaNestAssistantLiveUnits = {
    at: Date.now(),
    value: formatLiveUnits(units),
    units,
  };
  return units;
}

/** Structured, cache-backed public listings for the house-hunter tools. */
export async function getPublicAssistantListings(): Promise<PublicAssistantUnit[]> {
  return await loadPublicUnits();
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
  await loadPublicUnits();
  return globalForLiveUnits.__ambuaNestAssistantLiveUnits?.value ?? "";
}
