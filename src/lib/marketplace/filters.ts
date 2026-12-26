/**
 * Listing filters shared by the public feed API, the `/houses` UI and the
 * WhatsApp auto-matcher. Pure functions — no database access.
 */
import {
  canonicalArea,
  isListingCode,
  isUnitType,
  type AvailabilityStatus,
  type EldoretArea,
  type UnitType,
} from "./constants";
import { isManagedBy, type ManagedBy } from "../property-management";
import {
  deriveListingTags,
  isSingleRoomUnitInput,
  normalizeUnitCategory,
  toStorageUnitType,
  type UnitCategory,
} from "./unit-categories";
import { isFreshListing } from "./freshness";
import { isVisibilityScope, type VisibilityScope } from "./visibility";

export interface ListingFilters {
  unitType: UnitType | "";
  /** Zero or more canonical Eldoret areas. Empty = anywhere in Eldoret. */
  areas: EldoretArea[];
  /** 0 = no budget cap. */
  maxRentKes: number;
  /** Exact listing code deep link (`?code=ANR-ELD-001`). */
  code: string;
  /**
   * Canonical deep link (`?listing=ANR-ELD-001` or `?listing=<internal-id>`).
   * `code` is derived from it when it is a listing code; non-code values are
   * matched against the listing id in the SQL layer.
   */
  listingRef: string;
  /** Agent deep link (`?agent=ambuanestrealty`), normalised with `normalizeAgentKey`. */
  agent: string;
  /** `available` (default) | `all` — "all" keeps taken listings in the feed. */
  availability: "available" | "all";
  /** `AGENT` | `LANDLORD` (`?managedBy=`); "" = any. Unknown values are ignored. */
  managedBy: ManagedBy | "";
  /** Canonical uppercase category (`?category=STUDIO`); "" = any. */
  unitCategory: UnitCategory | "";
  /** `?freshOnly=1` — only listings verified within the last 14 days. */
  freshOnly: boolean;
  /** `?sort=freshness` orders by most-recently verified first. */
  sort: "freshness" | "default";
  /** `?visibilityScope=`; "" = the endpoint's default scope set. */
  visibilityScope: VisibilityScope | "";
  limit: number;
  offset: number;
}

export const MAX_FEED_PAGE = 50;
export const DEFAULT_FEED_PAGE = 20;

type SearchParamsLike = {
  get(name: string): string | null;
  getAll?(name: string): string[];
};

function parseIntSafe(raw: string | null, fallback: number): number {
  if (raw === null || raw.trim() === "") return fallback;
  const trimmed = raw.trim();
  const negative = trimmed.startsWith("-");
  const cleaned = trimmed.replace(/[^\d]/g, "");
  if (!cleaned) return fallback;
  const value = Number.parseInt(cleaned, 10) * (negative ? -1 : 1);
  return Number.isFinite(value) ? value : fallback;
}

/** Accepts `1br`, `one bedroom`, `bedsitter`, `shop`, … */
export function normalizeUnitTypeInput(raw: string | null | undefined): UnitType | "" {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value) return "";
  // Single rooms are strictly excluded — never bucket them as bedsitters.
  if (isSingleRoomUnitInput(value)) return "";
  if (isUnitType(value)) return value;
  const compact = value.replace(/[^a-z0-9+]/g, "");
  if (compact === "bedsitter" || compact === "bedsiter" || compact === "bs") return "bedsitter";
  if (/^(1|one)(br|bed|bedroom|bedrooms)$/.test(compact) || compact === "1b") return "1br";
  if (/^(2|two)(br|bed|bedroom|bedrooms)$/.test(compact) || compact === "2b") return "2br";
  if (/^(3|three)(br|bed|bedroom|bedrooms)(plus)?$/.test(compact) || compact === "3brplus" || compact === "3br+") {
    return "3br_plus";
  }
  if (compact === "shop" || compact === "commercialshop" || compact === "commercial" || compact === "stall") {
    return "commercial_shop";
  }
  // Expanded categories collapse onto their legacy storage bucket here;
  // exact category filtering uses `unitCategory` (see parseListingFilters).
  const category = normalizeUnitCategory(raw ?? "");
  return category ? toStorageUnitType(category) : "";
}

/**
 * Parses the public feed query string. Unknown values are dropped rather than
 * rejected so a hand-typed URL still returns a sensible feed.
 */
export function parseListingFilters(params: SearchParamsLike): ListingFilters {
  const unitType = normalizeUnitTypeInput(params.get("type") ?? params.get("unit_type"));

  const areaValues: string[] = [];
  const multi = params.getAll ? params.getAll("area") : [];
  for (const v of multi) areaValues.push(...v.split(","));
  if (!multi.length) {
    const single = params.get("area") ?? params.get("areas") ?? "";
    areaValues.push(...single.split(","));
  }
  const areas: EldoretArea[] = [];
  for (const value of areaValues) {
    const area = canonicalArea(value);
    if (area && !areas.includes(area)) areas.push(area);
  }

  const maxRentKes = Math.max(0, Math.min(5_000_000, parseIntSafe(params.get("max_rent") ?? params.get("maxRent") ?? params.get("budget"), 0)));
  const codeRaw = (params.get("code") ?? "").trim().toUpperCase();
  const listingRefRaw = (params.get("listing") ?? params.get("listingRef") ?? codeRaw).trim();
  const listingRef = isListingCode(listingRefRaw.toUpperCase())
    ? listingRefRaw.toUpperCase()
    : listingRefRaw.slice(0, 80);
  const code = isListingCode(codeRaw) ? codeRaw : isListingCode(listingRef) ? listingRef : "";
  const agent = normalizeAgentKey(params.get("agent") ?? "");
  const availability = (params.get("availability") ?? "").toLowerCase() === "all" ? "all" : "available";
  const managedByRaw = (params.get("managedBy") ?? "").trim().toUpperCase();
  const managedBy: ManagedBy | "" = isManagedBy(managedByRaw) ? managedByRaw : "";
  const unitCategory = normalizeUnitCategory(params.get("category") ?? params.get("unit_category") ?? params.get("unitCategory") ?? "");
  const freshRaw = (params.get("freshOnly") ?? params.get("fresh_only") ?? "").trim().toLowerCase();
  const freshOnly = freshRaw === "1" || freshRaw === "true" || freshRaw === "yes";
  const sort = (params.get("sort") ?? "").trim().toLowerCase() === "freshness" ? "freshness" : "default";
  const visibilityRaw = (params.get("visibilityScope") ?? params.get("visibility_scope") ?? "").trim().toUpperCase();
  const visibilityScope: VisibilityScope | "" = isVisibilityScope(visibilityRaw) ? visibilityRaw : "";
  const limit = Math.max(1, Math.min(MAX_FEED_PAGE, parseIntSafe(params.get("limit"), DEFAULT_FEED_PAGE)));
  const offset = Math.max(0, Math.min(10_000, parseIntSafe(params.get("offset"), 0)));

  return { unitType, areas, maxRentKes, code, listingRef, agent, availability, managedBy, unitCategory, freshOnly, sort, visibilityScope, limit, offset };
}

/**
 * Agent deep-link key. Matches an agent's TikTok handle, agency name or profile
 * id once every non-alphanumeric character is dropped, so `ambuanestrealty`,
 * `Ambua Nest Realty`, `@ambuanestrealty` and `ambua-nest-primary-agent` all
 * resolve. Returns "" when nothing usable is left.
 */
export function normalizeAgentKey(raw: string | null | undefined): string {
  return (raw ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 60);
}

/** The minimum shape the in-memory matcher needs. */
export interface FilterableListing {
  id?: string;
  listingCode: string;
  title?: string;
  description?: string;
  unitType: string;
  eldoretArea: string;
  monthlyRentKes: number;
  availabilityStatus: AvailabilityStatus | string;
  moderationStatus?: string;
  agentVerificationStatus?: string;
  managedBy?: string;
  unitCategory?: string;
  /** Multi-tags derived by `deriveListingTags` (e.g. ["3BR","OWN_COMPOUND"]). */
  listingTags?: readonly string[];
  tags?: readonly string[];
  unitCategories?: readonly string[];
  lastVerifiedAt?: string | Date | null;
  visibilityScope?: string;
}

/**
 * In-memory version of the SQL predicate used by `GET /api/public/listings`.
 * Only live listings from verified agents are ever matched.
 */
export function matchesListingFilters(listing: FilterableListing, filters: Partial<ListingFilters>): boolean {
  if (listing.moderationStatus && listing.moderationStatus !== "live") return false;
  if (listing.agentVerificationStatus && listing.agentVerificationStatus !== "verified") return false;
  if (filters.code && listing.listingCode !== filters.code) return false;
  if (filters.listingRef && listing.listingCode !== filters.listingRef && listing.id !== filters.listingRef) {
    return false;
  }
  if ((filters.availability ?? "available") === "available" && listing.availabilityStatus !== "available") {
    return false;
  }
  if (filters.unitType && listing.unitType !== filters.unitType) return false;
  if (filters.unitCategory) {
    // Multi-tag match: a "3-Bedroom Own Compound" carries BOTH tags, so it
    // appears under the 3 Bedroom chip and the Own Compound chip.
    const tags = deriveListingTags({
      title: listing.title,
      description: listing.description,
      unitType: listing.unitType,
      unitCategory: listing.unitCategory,
      tags: listing.listingTags ?? listing.tags,
      unitCategories: listing.unitCategories,
    });
    if (!tags.includes(filters.unitCategory)) return false;
  }
  if (filters.freshOnly && !isFreshListing(listing.lastVerifiedAt ?? null)) return false;
  if (filters.visibilityScope && listing.visibilityScope && listing.visibilityScope.trim().toUpperCase() !== filters.visibilityScope) return false;
  if (filters.managedBy && listing.managedBy && listing.managedBy !== filters.managedBy) return false;
  if (filters.areas && filters.areas.length > 0) {
    const area = canonicalArea(listing.eldoretArea);
    if (!area || !filters.areas.includes(area)) return false;
  }
  if (filters.maxRentKes && filters.maxRentKes > 0 && listing.monthlyRentKes > filters.maxRentKes) return false;
  return true;
}

export function filterListings<T extends FilterableListing>(listings: T[], filters: Partial<ListingFilters>): T[] {
  return listings.filter((listing) => matchesListingFilters(listing, filters));
}

/** `https://www.ambuanestrealty.co.ke/houses?type=1br&area=Langas&max_rent=10000` */
export function buildHousesUrl(
  base: string,
  filters: Partial<Pick<ListingFilters, "unitType" | "areas" | "maxRentKes" | "code" | "listingRef" | "unitCategory" | "freshOnly" | "sort">>
): string {
  const url = new URL("/houses", base.endsWith("/") ? base : `${base}/`);
  if (filters.listingRef) url.searchParams.set("listing", filters.listingRef);
  else if (filters.code) url.searchParams.set("code", filters.code);
  if (filters.unitCategory) url.searchParams.set("category", filters.unitCategory);
  else if (filters.unitType) url.searchParams.set("type", filters.unitType);
  if (filters.areas && filters.areas.length) url.searchParams.set("area", filters.areas.join(","));
  if (filters.maxRentKes && filters.maxRentKes > 0) url.searchParams.set("max_rent", String(filters.maxRentKes));
  if (filters.freshOnly) url.searchParams.set("freshOnly", "1");
  if (filters.sort === "freshness") url.searchParams.set("sort", "freshness");
  return url.toString();
}
