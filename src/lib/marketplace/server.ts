/**
 * Marketplace data access (server only).
 *
 * Everything that touches PostgreSQL for the video marketplace lives here so
 * the API routes stay thin and the pure modules stay testable.
 */
import crypto from "crypto";
import { and, asc, desc, eq, gte, inArray, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  houseRequests,
  marketplaceAgents,
  propertyListings,
  whatsappInboundLog,
  type MarketplaceAgentRow,
  type PropertyListingRow,
} from "@/db/schema";
import type { ActorContext } from "@/lib/rbac";
import { formatListingCode, LISTING_CODE_PREFIX, type EldoretArea } from "./constants";
import { extractApproximateLandmark } from "./location";
import { normalizeAgentKey, type ListingFilters } from "./filters";
import type { HouseHuntIntent } from "./intent-parser";
import type { InboundTextMessage, MatchOutcome, MatchedListing, MatcherStore } from "./matcher";
import type { MarketplaceActor } from "./policy";
import { tiktokEmbedUrl, tiktokProfileUrl } from "./tiktok";
import { DEFAULT_MANAGED_BY, isManagedBy, type ManagedBy } from "../property-management";
import { computeFreshness, freshnessCutoff, type Freshness } from "./freshness";
import { categoryFromStorageUnitType, deriveListingTags, toStorageUnitType, type UnitCategory } from "./unit-categories";
import { normalizeVisibilityScope, type VisibilityScope } from "./visibility";
import { deriveMediaKind } from "./video-first";
import { redactDiscoverContacts } from "./dto";
import { serverPhoneHmac } from "./phone-hmac";
import { sanitizePublicListingText } from "./listing-copy";
import { getActiveViewingFlags, type ViewingFlag } from "./viewing-bookings-server";

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString("hex")}`;
}

/**
 * Title/description keywords for each canonical category. The feed filter
 * matches these so a listing like "3-Bedroom Own Compound at Marura" appears
 * under both the "3 Bedroom" and "Own Compound" chips even when the stored
 * `unit_category` holds only one value. Single-room keywords are deliberately
 * absent.
 */
const CATEGORY_SEARCH_KEYWORDS: Record<string, string[]> = {
  BEDSITTER: ["bedsitter", "bedsiter"],
  STUDIO: ["studio"],
  "1BR": ["1 bedroom", "1 br", "one bedroom", "single bedroom"],
  "2BR": ["2 bedroom", "2 br", "two bedroom"],
  "3BR": ["3 bedroom", "3 br", "three bedroom"],
  "4BR": ["4 bedroom", "4 br", "four bedroom"],
  "5BR": ["5 bedroom", "5 br", "five bedroom"],
  OWN_COMPOUND: ["own compound", "compound", "bungalow", "standalone", "own yard"],
  SHOP: ["shop", "commercial", "stall", "duka", "kiosk", "business space"],
  OTHER: [],
};

// ----------------------------------------------------------------------------
// Actors
// ----------------------------------------------------------------------------

/** TRUE for the platform owner's own admin session (owner login or shared code, never staff). */
export async function isPlatformOwnerActor(actor: ActorContext): Promise<boolean> {
  if (!actor.authenticated || actor.role !== "admin" || !actor.agencyId) return false;
  if (actor.userId || (actor.staffRole && actor.staffRole !== "agency_owner")) return false;
  const [row] = await db
    .select({ isPlatformOwner: agencies.isPlatformOwner })
    .from(agencies)
    .where(eq(agencies.id, actor.agencyId))
    .limit(1);
  return Boolean(row?.isPlatformOwner);
}

/** The agent profile bound to this session (workspace + staff login). */
export async function findAgentForActor(actor: ActorContext): Promise<MarketplaceAgentRow | null> {
  if (!actor.authenticated || !actor.agencyId) return null;
  if (actor.role === "scout_only") {
    if (!actor.userId) return null;
    const [scout] = await db
      .select()
      .from(marketplaceAgents)
      .where(and(eq(marketplaceAgents.id, actor.userId), eq(marketplaceAgents.agencyId, actor.agencyId)))
      .limit(1);
    return scout?.accountType === "scout_only" ? scout : null;
  }
  if (actor.role !== "admin") return null;
  const [row] = await db
    .select()
    .from(marketplaceAgents)
    .where(and(eq(marketplaceAgents.agencyId, actor.agencyId), eq(marketplaceAgents.userId, actor.userId ?? "")))
    .limit(1);
  return row ?? null;
}

export interface ResolvedMarketplaceActor extends MarketplaceActor {
  agent: MarketplaceAgentRow | null;
}

export async function resolveMarketplaceActor(actor: ActorContext): Promise<ResolvedMarketplaceActor> {
  const [agent, isPlatformAdmin] = await Promise.all([findAgentForActor(actor), isPlatformOwnerActor(actor)]);
  return { agent, agentId: agent?.id ?? "", isPlatformAdmin };
}

// ----------------------------------------------------------------------------
// Listing codes
// ----------------------------------------------------------------------------

/** Next `ANR-ELD-NNN`. Callers retry on a unique violation (two agents at once). */
export async function nextListingCode(): Promise<string> {
  const result = await db.execute(sql`
    SELECT COALESCE(MAX(NULLIF(regexp_replace(listing_code, '^ANR-ELD-', ''), '')::INTEGER), 0) AS max_seq
    FROM property_listings
    WHERE listing_code LIKE ${`${LISTING_CODE_PREFIX}%`}
  `);
  const row = (result.rows?.[0] ?? {}) as { max_seq?: number | string };
  const next = Number(row.max_seq ?? 0) + 1;
  return formatListingCode(next);
}

export function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: string }).code === "23505");
}

// ----------------------------------------------------------------------------
// Public DTOs
// ----------------------------------------------------------------------------

export interface PublicListing {
  id: string;
  listingCode: string;
  title: string;
  description: string;
  unitType: string;
  eldoretArea: string;
  monthlyRentKes: number;
  depositKes: number;
  /**
   * Optional upfront viewing fee in KES. The feed always states that viewing
   * fee charges apply; this is the figure when the agent published one.
   */
  viewingFeeKes: number | null;
  /** Approximate landmark parsed from the public caption ("near Tamasha"), or "". */
  landmark: string;
  videoUrl: string;
  /** `VIDEO` when a walkthrough exists, else `IMAGE` (migration 0026). */
  mediaKind: "VIDEO" | "IMAGE";
  /** Canonical TikTok video URL when the walkthrough is a TikTok post (else null). */
  tiktokVideoUrl: string | null;
  /** Mirror of `tiktokVideoUrl` under the spec name `tiktok_url`. */
  tiktokUrl: string | null;
  /** Canonical uppercase category (BEDSITTER, STUDIO, 1BR, …). */
  unitCategory: string;
  /**
   * Every feed category this listing matches, derived from the stored
   * category + title/description ("3-Bedroom Own Compound" → ["3BR",
   * "OWN_COMPOUND"]). The feed chips and `?category=` filter match against
   * this list, never against `unitCategory` alone.
   */
  listingTags: UnitCategory[];
  /** Only PUBLIC listings ever appear in the public feed. */
  visibilityScope: VisibilityScope;
  lastVerifiedAt: string;
  freshness: Freshness;
  /** Numeric TikTok post id; the feed renders TikTok's embed player for it. */
  tiktokVideoId: string | null;
  /** Ready-to-use embed iframe src, or null. */
  tiktokEmbedUrl: string | null;
  thumbnailUrl: string;
  photoUrls: string[];
  amenities: string[];
  availabilityStatus: string;
  /**
   * Temporary "Booked for Viewing" hold (migration 0029): true while an
   * uncompleted viewing booking is within its 48-hour window. Distinct from
   * `availabilityStatus` — the listing stays `available` so backup inquiries
   * remain open, and the flag clears itself on expiry/cancel/viewed.
   */
  viewingBookedForViewing: boolean;
  /** ISO expiry of the current primary hold, or null when not flagged. */
  viewingBookedUntil: string | null;
  /** Active backup inquiries queued behind the primary hold. */
  viewingBackupCount: number;
  /** `AGENT` | `LANDLORD` — rendered as the "Managed by …" badge. */
  managedBy: ManagedBy;
  /** Public audit badge data; flags are deliberately not exposed to tenants. */
  auditStatus: "clean" | "flagged_review" | "blocked" | string;
  riskScore: number;
  auditedAt: string | null;
  county: string;
  city: string;
  lastConfirmedAt: string;
  viewsCount: number;
  /** Public TikTok-style page-view counter shown on catalog cards. */
  viewCount: number;
  /** ISO timestamp when the listing was most recently marked taken, or null. */
  takenAt: string | null;
  /** ISO timestamp when the listing was last flipped back to available from taken, or null. */
  reopenedAt: string | null;
  createdAt: string;
  agent: {
    id: string;
    name: string;
    agencyName: string;
    /** `254…` */
    phone: string;
    whatsappPhone: string;
    /** TikTok username without `@` (null when not connected). */
    tiktokHandle: string | null;
    /** `https://www.tiktok.com/@handle` or null. */
    tiktokProfileUrl: string | null;
    /** Average of approved reviews (0 until the first review is published). */
    ratingAvg: number;
    reviewCount: number;
    verified: true;
  };
}

type ListingWithAgent = {
  listing: PropertyListingRow;
  agent: Pick<
    MarketplaceAgentRow,
    "id" | "fullName" | "agencyName" | "phone" | "whatsappPhone" | "verificationStatus" | "tiktokHandle" | "ratingAvg" | "reviewCount"
  >;
};

export function toPublicListing(row: ListingWithAgent, viewingFlag?: ViewingFlag): PublicListing {
  const { listing, agent } = row;
  const tiktokVideoId = listing.tiktokVideoId || null;
  const handle = agent.tiktokHandle || null;
  return {
    id: listing.id,
    listingCode: listing.listingCode,
    title: sanitizePublicListingText(listing.title),
    description: sanitizePublicListingText(listing.description),
    unitType: listing.unitType,
    eldoretArea: listing.eldoretArea,
    monthlyRentKes: listing.monthlyRentKes,
    depositKes: listing.depositKes,
    // Public by design: no agent-private field ever rides along with the fee.
    viewingFeeKes: typeof listing.viewingFeeKes === "number" && listing.viewingFeeKes > 0 ? listing.viewingFeeKes : null,
    landmark: sanitizePublicListingText(extractApproximateLandmark(listing.title, listing.description)),
    videoUrl: listing.videoUrl,
    mediaKind: listing.mediaKind === "VIDEO" || listing.mediaKind === "IMAGE"
      ? listing.mediaKind
      : deriveMediaKind({ videoUrl: listing.videoUrl, tiktokVideoId, tiktokVideoUrl: listing.tiktokVideoUrl }),
    tiktokVideoUrl: listing.tiktokVideoUrl || null,
    tiktokUrl: listing.tiktokUrl || listing.tiktokVideoUrl || null,
    unitCategory: listing.unitCategory || categoryFromStorageUnitType(listing.unitType),
    listingTags: deriveListingTags({
      title: listing.title,
      description: listing.description,
      unitType: listing.unitType,
      unitCategory: listing.unitCategory,
    }),
    visibilityScope: normalizeVisibilityScope(listing.visibilityScope),
    lastVerifiedAt: (listing.lastVerifiedAt ?? listing.lastConfirmedAt).toISOString(),
    freshness: computeFreshness(listing.lastVerifiedAt ?? listing.lastConfirmedAt),
    tiktokVideoId,
    tiktokEmbedUrl: tiktokVideoId ? tiktokEmbedUrl(tiktokVideoId) : null,
    thumbnailUrl: listing.thumbnailUrl,
    photoUrls: Array.isArray(listing.photoUrls) ? listing.photoUrls : [],
    amenities: Array.isArray(listing.amenities) ? listing.amenities.map((amenity) => typeof amenity === "string" ? sanitizePublicListingText(amenity) : amenity) : [],
    availabilityStatus: listing.availabilityStatus,
    viewingBookedForViewing: Boolean(viewingFlag?.booked),
    viewingBookedUntil: viewingFlag?.bookedUntil ?? null,
    viewingBackupCount: viewingFlag?.backupCount ?? 0,
    managedBy: isManagedBy(listing.managedBy) ? listing.managedBy : DEFAULT_MANAGED_BY,
    auditStatus: listing.auditStatus,
    riskScore: listing.riskScore,
    auditedAt: listing.auditedAt ? listing.auditedAt.toISOString() : null,
    county: listing.county,
    city: listing.city,
    lastConfirmedAt: listing.lastConfirmedAt.toISOString(),
    viewsCount: listing.viewsCount,
    viewCount: typeof listing.viewCount === "number" ? listing.viewCount : 0,
    takenAt: listing.takenAt ? listing.takenAt.toISOString() : null,
    reopenedAt: listing.reopenedAt ? listing.reopenedAt.toISOString() : null,
    createdAt: listing.createdAt.toISOString(),
    agent: {
      id: agent.id,
      name: agent.fullName,
      agencyName: agent.agencyName,
      // Per-listing overrides are used for the Call / WhatsApp actions. Raw
      // numbers are never copied into Open Graph metadata by /houses.
      phone: listing.callPhone || agent.phone,
      whatsappPhone: listing.whatsappPhone || agent.whatsappPhone || agent.phone,
      tiktokHandle: handle,
      tiktokProfileUrl: handle ? tiktokProfileUrl(handle) : null,
      ratingAvg: Number(agent.ratingAvg) || 0,
      reviewCount: Number(agent.reviewCount) || 0,
      verified: true,
    },
  };
}

const agentPublicColumns = {
  id: marketplaceAgents.id,
  fullName: marketplaceAgents.fullName,
  agencyName: marketplaceAgents.agencyName,
  phone: marketplaceAgents.phone,
  whatsappPhone: marketplaceAgents.whatsappPhone,
  verificationStatus: marketplaceAgents.verificationStatus,
  tiktokHandle: marketplaceAgents.tiktokHandle,
  ratingAvg: marketplaceAgents.ratingAvg,
  reviewCount: marketplaceAgents.reviewCount,
};

/** Alphanumeric-only comparison so `?agent=ambuanestrealty` matches "Ambua Nest Realty". */
function agentKeyMatches(key: string) {
  const squash = (column: typeof marketplaceAgents.agencyName | typeof marketplaceAgents.tiktokHandle | typeof marketplaceAgents.id) =>
    sql`regexp_replace(lower(${column}), '[^a-z0-9]', '', 'g')`;
  return sql`(${squash(marketplaceAgents.agencyName)} = ${key} OR ${squash(marketplaceAgents.tiktokHandle)} = ${key} OR ${squash(marketplaceAgents.id)} = ${key})`;
}

function listingWhere(filters: Partial<ListingFilters>, opts: { scoutDiscover?: boolean } = {}) {
  const conditions = [
    eq(propertyListings.moderationStatus, "live"),
    eq(marketplaceAgents.verificationStatus, "verified"),
    sql`${propertyListings.auditStatus} <> 'blocked'`,
  ];
  if (opts.scoutDiscover) {
    conditions.push(sql`COALESCE(NULLIF(${propertyListings.visibilityScope}, ''), 'PUBLIC') IN ('PUBLIC', 'VERIFIED_SCOUTS')`);
  } else {
    conditions.push(sql`COALESCE(NULLIF(${propertyListings.visibilityScope}, ''), 'PUBLIC') = 'PUBLIC'`);
  }
  if (filters.code) conditions.push(eq(propertyListings.listingCode, filters.code));
  else if (filters.listingRef) conditions.push(eq(propertyListings.id, filters.listingRef));
  const agentKey = normalizeAgentKey(filters.agent ?? "");
  if (agentKey) conditions.push(agentKeyMatches(agentKey));
  // Deep links (?listing= / ?code=) keep taken listings visible so the page
  // can show their status plus similar units instead of an empty feed. The
  // public feed now also keeps TAKEN listings visible (stamped + dimmed) so
  // prospective tenants can see what's on the market; RESERVED stays hidden
  // because it signals a tenant is actively in process.
  if ((filters.availability ?? "available") === "available" && !filters.code && !filters.listingRef) {
    conditions.push(sql`${propertyListings.availabilityStatus} IN ('available', 'taken')`);
  }
  if (filters.unitType) conditions.push(eq(propertyListings.unitType, filters.unitType));
  if (filters.unitCategory) {
    // Match the stored unit_category, the legacy unit_type fallback, and — so
    // that multi-feature listings like "3-Bedroom Own Compound at Marura"
    // appear under both "3 Bedroom" and "Own Compound" filters — also scan
    // the title and description for the category's keywords.
    const categoryKeywords = CATEGORY_SEARCH_KEYWORDS[filters.unitCategory] ?? [];
    if (categoryKeywords.length) {
      const keywordClauses = categoryKeywords.map(
        (kw) => sql`(lower(${propertyListings.title}) LIKE ${`%${kw}%`} OR lower(${propertyListings.description}) LIKE ${`%${kw}%`})`
      );
      conditions.push(
        or(
          eq(propertyListings.unitCategory, filters.unitCategory),
          and(
            eq(propertyListings.unitCategory, ""),
            eq(propertyListings.unitType, toStorageUnitType(filters.unitCategory))
          ),
          ...keywordClauses
        )!
      );
    } else {
      conditions.push(
        or(
          eq(propertyListings.unitCategory, filters.unitCategory),
          and(
            eq(propertyListings.unitCategory, ""),
            eq(propertyListings.unitType, toStorageUnitType(filters.unitCategory))
          )
        )!
      );
    }
  }
  if (filters.freshOnly) {
    conditions.push(gte(propertyListings.lastVerifiedAt, freshnessCutoff()));
  }
  if (filters.managedBy) conditions.push(eq(propertyListings.managedBy, filters.managedBy));
  if (filters.areas && filters.areas.length) conditions.push(inArray(propertyListings.eldoretArea, filters.areas as string[]));
  if (filters.maxRentKes && filters.maxRentKes > 0) conditions.push(lte(propertyListings.monthlyRentKes, filters.maxRentKes));
  return and(...conditions);
}

function publicWhere(filters: Partial<ListingFilters>) {
  return listingWhere(filters);
}

/** Public feed: live listings from verified agents, newest confirmation first. */
export async function listPublicListings(filters: ListingFilters): Promise<{ items: PublicListing[]; total: number }> {
  const where = publicWhere(filters);
  const freshnessFirst = filters.sort === "freshness";
  const rows = await db
    .select({ listing: propertyListings, agent: agentPublicColumns })
    .from(propertyListings)
    .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
    .where(where)
    .orderBy(
      sql`CASE WHEN ${propertyListings.availabilityStatus} = 'available' THEN 0 ELSE 1 END`,
      ...(freshnessFirst
        ? [desc(propertyListings.lastVerifiedAt), desc(propertyListings.lastConfirmedAt)]
        : [desc(propertyListings.lastConfirmedAt)]),
      desc(propertyListings.createdAt)
    )
    .limit(filters.limit)
    .offset(filters.offset);
  const [count] = await db
    .select({ total: sql<number>`COUNT(*)::int` })
    .from(propertyListings)
    .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
    .where(where);
  const viewingFlags = await getActiveViewingFlags(rows.map((row) => row.listing.id)).catch((err) => {
    console.error("[viewing-flags] public list flag lookup failed", err);
    return new Map<string, ViewingFlag>();
  });
  return { items: rows.map((row) => toPublicListing(row, viewingFlags.get(row.listing.id))), total: Number(count?.total ?? 0) };
}

export async function getPublicListingByCode(code: string): Promise<PublicListing | null> {
  const [row] = await db
    .select({ listing: propertyListings, agent: agentPublicColumns })
    .from(propertyListings)
    .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
    .where(publicWhere({ code, availability: "all" }))
    .limit(1);
  if (!row) return null;
  const flags = await getActiveViewingFlags([row.listing.id]).catch(() => new Map<string, ViewingFlag>());
  return toPublicListing(row, flags.get(row.listing.id));
}

/**
 * Deep-link resolver for `?listing=<id>`: accepts a listing code
 * (`ANR-ELD-001`) or the internal listing id. Taken/reserved listings are
 * returned (availability "all") so the page can show their status; archived
 * or unknown refs return null and the page renders the taken/archived
 * notice with similar-unit and House Request actions.
 */
export async function getPublicListingByRef(ref: string): Promise<PublicListing | null> {
  const trimmed = ref.trim();
  if (!trimmed) return null;
  if (/^ANR-ELD-\d{3,6}$/i.test(trimmed)) return getPublicListingByCode(trimmed.toUpperCase());
  const [row] = await db
    .select({ listing: propertyListings, agent: agentPublicColumns })
    .from(propertyListings)
    .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
    .where(publicWhere({ listingRef: trimmed, availability: "all" }))
    .limit(1);
  if (!row) return null;
  const flags = await getActiveViewingFlags([row.listing.id]).catch(() => new Map<string, ViewingFlag>());
  return toPublicListing(row, flags.get(row.listing.id));
}

// ---------------------------------------------------------------------------
// Verified-scout discover feed (VERIFIED_SCOUTS + PUBLIC, contacts redacted)
// ---------------------------------------------------------------------------

export type ScoutDiscoverListing = Omit<PublicListing, "agent"> & {
  agent: Omit<PublicListing["agent"], "phone" | "whatsappPhone">;
};

/** Public DTO with every raw phone stripped — owner/landlord contacts stay private. */
export function toDiscoverListing(row: ListingWithAgent, viewingFlag?: ViewingFlag): ScoutDiscoverListing {
  return redactDiscoverContacts(toPublicListing(row, viewingFlag)) as ScoutDiscoverListing;
}

export async function listScoutDiscoverListings(
  filters: ListingFilters
): Promise<{ items: ScoutDiscoverListing[]; total: number }> {
  const where = listingWhere(filters, { scoutDiscover: true });
  const freshnessFirst = filters.sort === "freshness";
  const rows = await db
    .select({ listing: propertyListings, agent: agentPublicColumns })
    .from(propertyListings)
    .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
    .where(where)
    .orderBy(
      sql`CASE WHEN ${propertyListings.availabilityStatus} = 'available' THEN 0 ELSE 1 END`,
      ...(freshnessFirst
        ? [desc(propertyListings.lastVerifiedAt), desc(propertyListings.lastConfirmedAt)]
        : [desc(propertyListings.lastConfirmedAt)]),
      desc(propertyListings.createdAt)
    )
    .limit(filters.limit)
    .offset(filters.offset);
  const [count] = await db
    .select({ total: sql<number>`COUNT(*)::int` })
    .from(propertyListings)
    .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
    .where(where);
  const viewingFlags = await getActiveViewingFlags(rows.map((row) => row.listing.id)).catch(() => new Map<string, ViewingFlag>());
  return { items: rows.map((row) => toDiscoverListing(row, viewingFlags.get(row.listing.id))), total: Number(count?.total ?? 0) };
}

export async function getScoutDiscoverListingByCode(code: string): Promise<ScoutDiscoverListing | null> {
  const [row] = await db
    .select({ listing: propertyListings, agent: agentPublicColumns })
    .from(propertyListings)
    .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
    .where(listingWhere({ code, availability: "all" }, { scoutDiscover: true }))
    .limit(1);
  if (!row) return null;
  const flags = await getActiveViewingFlags([row.listing.id]).catch(() => new Map<string, ViewingFlag>());
  return toDiscoverListing(row, flags.get(row.listing.id));
}

/**
 * Public profile card for `?agent=` deep links (verified agents only). Used for
 * the page title / Open Graph tags; never exposes phone numbers.
 */
export async function getPublicAgentSummary(
  agentKey: string
): Promise<{ name: string; agencyName: string; tiktokHandle: string | null; liveListings: number; thumbnailUrl: string } | null> {
  const key = normalizeAgentKey(agentKey);
  if (!key) return null;
  const [agent] = await db
    .select({ fullName: marketplaceAgents.fullName, agencyName: marketplaceAgents.agencyName, tiktokHandle: marketplaceAgents.tiktokHandle, id: marketplaceAgents.id })
    .from(marketplaceAgents)
    .where(and(eq(marketplaceAgents.verificationStatus, "verified"), agentKeyMatches(key)))
    .limit(1);
  if (!agent) return null;
  const [stats] = await db
    .select({
      liveListings: sql<number>`COUNT(*)::int`,
      thumbnailUrl: sql<string>`COALESCE(MAX(NULLIF(${propertyListings.thumbnailUrl}, '')), '')`,
    })
    .from(propertyListings)
    .where(and(
      eq(propertyListings.agentId, agent.id),
      eq(propertyListings.moderationStatus, "live"),
      eq(propertyListings.availabilityStatus, "available"),
      sql`${propertyListings.auditStatus} <> 'blocked'`
    ));
  return {
    name: agent.fullName,
    agencyName: agent.agencyName,
    tiktokHandle: agent.tiktokHandle || null,
    liveListings: Number(stats?.liveListings ?? 0),
    thumbnailUrl: stats?.thumbnailUrl ?? "",
  };
}

export async function bumpListingViews(code: string): Promise<void> {
  await db
    .update(propertyListings)
    .set({ viewsCount: sql`${propertyListings.viewsCount} + 1` })
    .where(eq(propertyListings.listingCode, code));
}

/**
 * In-memory dedup cache for the public view counter. Keys are
 * `${listingCode}:${visitorKey}` (the visitor key is a hashed combination of
 * IP + user-agent from the calling route). Entries expire after 60 minutes.
 */
const PUBLIC_VIEW_DEDUP = new Map<string, number>();
const PUBLIC_VIEW_DEDUP_TTL_MS = 60 * 60 * 1000;

/** Basic bot/crawler detection by user-agent. */
const BOT_UA_PATTERN = /bot|crawl|spider|slurp|wget|curl|httpclient|python-requests|axios|go-http-client|java\/|ruby|php/i;

export interface PublicViewContext {
  userAgent?: string | null;
  ipAddress?: string | null;
}

export function isBotVisitor(ctx: PublicViewContext): boolean {
  if (!ctx.userAgent) return false;
  return BOT_UA_PATTERN.test(ctx.userAgent);
}

export function deriveVisitorKey(ctx: PublicViewContext): string {
  // Combine IP + UA into a short opaque key. We do NOT store the raw IP or UA;
  // the key is only used to deduplicate within a 60-minute window.
  const raw = `${ctx.ipAddress ?? ""}|${ctx.userAgent ?? ""}`;
  let hash = 0;
  for (let i = 0; i < raw.length; i++) {
    hash = ((hash << 5) - hash + raw.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

/**
 * Increment the public view counter once per visitor per 60-minute window.
 * Returns `true` when the counter was actually bumped, `false` when the
 * visitor was deduplicated or filtered as a bot.
 */
export async function bumpPublicViewCount(code: string, visitorKey: string): Promise<boolean> {
  const cacheKey = `${code}:${visitorKey}`;
  const now = Date.now();
  const last = PUBLIC_VIEW_DEDUP.get(cacheKey);
  if (last && now - last < PUBLIC_VIEW_DEDUP_TTL_MS) return false;
  PUBLIC_VIEW_DEDUP.set(cacheKey, now);
  // Periodic sweep to keep the map bounded in long-running servers.
  if (PUBLIC_VIEW_DEDUP.size > 50_000) {
    const cutoff = now - PUBLIC_VIEW_DEDUP_TTL_MS;
    for (const [key, ts] of PUBLIC_VIEW_DEDUP) {
      if (ts < cutoff) PUBLIC_VIEW_DEDUP.delete(key);
    }
  }
  await db
    .update(propertyListings)
    .set({ viewCount: sql`${propertyListings.viewCount} + 1` })
    .where(eq(propertyListings.listingCode, code));
  return true;
}

// ----------------------------------------------------------------------------
// WhatsApp matcher store (PostgreSQL)
// ----------------------------------------------------------------------------

function toMatched(row: ListingWithAgent): MatchedListing {
  return {
    id: row.listing.id,
    listingCode: row.listing.listingCode,
    title: sanitizePublicListingText(row.listing.title),
    unitType: row.listing.unitType,
    eldoretArea: row.listing.eldoretArea,
    monthlyRentKes: row.listing.monthlyRentKes,
    depositKes: row.listing.depositKes,
    availabilityStatus: row.listing.availabilityStatus,
    agentName: row.agent.agencyName || row.agent.fullName,
    agentPhone: row.agent.phone,
    lastConfirmedAt: row.listing.lastConfirmedAt,
  };
}

export const pgMatcherStore: MatcherStore = {
  async claimMessage(message: InboundTextMessage): Promise<boolean> {
    const inserted = await db
      .insert(whatsappInboundLog)
      .values({
        messageId: message.messageId,
        fromPhone: message.fromPhone,
        rawText: message.text,
        parsedIntent: {},
        matchedListingIds: [],
        replyStatus: "pending",
      })
      .onConflictDoNothing({ target: whatsappInboundLog.messageId })
      .returning({ messageId: whatsappInboundLog.messageId });
    return inserted.length > 0;
  },

  async findMatches(filters: Partial<ListingFilters>, limit: number): Promise<MatchedListing[]> {
    const rows = await db
      .select({ listing: propertyListings, agent: agentPublicColumns })
      .from(propertyListings)
      .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
      .where(publicWhere(filters))
      .orderBy(desc(propertyListings.lastConfirmedAt), asc(propertyListings.monthlyRentKes))
      .limit(Math.max(1, Math.min(10, limit)));
    return rows.map(toMatched);
  },

  async recordOutcome(messageId: string, outcome: MatchOutcome): Promise<void> {
    await db
      .update(whatsappInboundLog)
      .set({
        parsedIntent: {
          unitType: outcome.intent.unitType,
          areas: outcome.intent.areas,
          maxBudgetKes: outcome.intent.maxBudgetKes,
          listingCodes: outcome.intent.listingCodes,
          kind: outcome.kind,
        },
        matchedListingIds: outcome.matchedListingIds,
        replyStatus: outcome.replyStatus,
        replyError: outcome.replyError.slice(0, 500),
        repliedAt: outcome.replyStatus === "sent" ? new Date() : null,
      })
      .where(eq(whatsappInboundLog.messageId, messageId));
  },

  async createHouseRequest(input: { clientPhone: string; clientName: string; intent: HouseHuntIntent; rawText: string }): Promise<void> {
    // One open request per phone per day keeps the queue readable.
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [existing] = await db
      .select({ id: houseRequests.id })
      .from(houseRequests)
      .where(and(eq(houseRequests.clientPhone, input.clientPhone), eq(houseRequests.status, "open"), gte(houseRequests.createdAt, since)))
      .limit(1);
    if (existing) return;
    await db.insert(houseRequests).values({
      id: newId("hreq"),
      clientName: input.clientName.slice(0, 120),
      clientPhone: input.clientPhone,
      phoneHmac: serverPhoneHmac(input.clientPhone),
      unitType: input.intent.unitType,
      unitCategory: categoryFromStorageUnitType(input.intent.unitType),
      estate: input.intent.areas[0] ?? "",
      budgetKes: input.intent.maxBudgetKes,
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
      preferredAreas: input.intent.areas as EldoretArea[],
      maxBudgetKes: input.intent.maxBudgetKes,
      notes: input.rawText.slice(0, 1000),
      source: "whatsapp",
      status: "open",
    });
  },
};
