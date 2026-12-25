/**
 * Eldoret Video House-Hunting Marketplace — shared vocabulary.
 *
 * Pure constants: safe to import from client components, API routes and the
 * `tsx --test` suites alike.
 */

/** Unit types the marketplace accepts. Single rooms are deliberately absent. */
export const UNIT_TYPES = ["bedsitter", "1br", "2br", "3br_plus", "commercial_shop"] as const;
export type UnitType = (typeof UNIT_TYPES)[number];

export const UNIT_TYPE_LABELS: Record<UnitType, string> = {
  bedsitter: "Bedsitter",
  "1br": "1-Bedroom",
  "2br": "2-Bedroom",
  "3br_plus": "3-Bedroom+",
  commercial_shop: "Commercial Shop",
};

/** Unit types surfaced as quick filters on the public feed. */
export const FEED_UNIT_TYPES: UnitType[] = ["bedsitter", "1br", "2br", "commercial_shop"];

/** Eldoret estates/neighbourhoods the marketplace covers. */
export const ELDORET_AREAS = [
  "Pioneer",
  "Langas",
  "Kapsoya",
  "Racecourse",
  "West Indies",
  "Annex",
  "Elgon View",
  "Kisumu Road",
  "Kimumu",
  "Kahoya",
  "Action",
  "Town/CBD",
] as const;
export type EldoretArea = (typeof ELDORET_AREAS)[number];

export const AVAILABILITY_STATUSES = ["available", "reserved", "taken"] as const;
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

export const VERIFICATION_STATUSES = ["pending", "verified", "suspended"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const MODERATION_STATUSES = ["pending", "live", "rejected", "archived"] as const;
export type ModerationStatus = (typeof MODERATION_STATUSES)[number];

export const HOUSE_REQUEST_STATUSES = ["open", "matched", "closed"] as const;
export type HouseRequestStatus = (typeof HOUSE_REQUEST_STATUSES)[number];

/** Public marketing site that hosts the `/houses` feed. */
export const PUBLIC_SITE_URL = "https://www.ambuanestrealty.co.ke";
/** Agency console. */
export const PORTAL_SITE_URL = "https://portal.ambuanestrealty.co.ke";

/** Verified primary agency profile (seeded by migration 0020). */
export const PRIMARY_AGENT_ID = "ambua-nest-primary-agent";
export const PRIMARY_AGENT_PHONE = "254722712935";

export const LISTING_CODE_PREFIX = "ANR-ELD-";

export function isUnitType(value: unknown): value is UnitType {
  return typeof value === "string" && (UNIT_TYPES as readonly string[]).includes(value);
}

export function isEldoretArea(value: unknown): value is EldoretArea {
  return typeof value === "string" && (ELDORET_AREAS as readonly string[]).includes(value);
}

/** Case/space-insensitive lookup → canonical area label, or "" when unknown. */
export function canonicalArea(raw: string | null | undefined): EldoretArea | "" {
  const key = normalizeAreaKey(raw ?? "");
  if (!key) return "";
  for (const area of ELDORET_AREAS) {
    if (normalizeAreaKey(area) === key) return area;
  }
  if (key === "cbd" || key === "town" || key === "towncbd" || key === "eldorettown") return "Town/CBD";
  if (key === "westindies" || key === "westindie") return "West Indies";
  if (key === "elgonview" || key === "elgon") return "Elgon View";
  if (key === "kisumurd" || key === "kisumuroad") return "Kisumu Road";
  return "";
}

export function normalizeAreaKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** `ANR-ELD-001`, `ANR-ELD-042`, `ANR-ELD-1234` (never shorter than 3 digits). */
export function formatListingCode(sequence: number): string {
  const n = Math.max(1, Math.floor(sequence));
  return `${LISTING_CODE_PREFIX}${String(n).padStart(3, "0")}`;
}

export function isListingCode(value: unknown): value is string {
  return typeof value === "string" && /^ANR-ELD-\d{3,6}$/.test(value);
}

export function formatKesShort(amount: number): string {
  return `KES ${Math.round(amount).toLocaleString("en-KE")}`;
}
