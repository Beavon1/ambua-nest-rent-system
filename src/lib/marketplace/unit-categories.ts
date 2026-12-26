/**
 * Expanded unit categories (growth spec §3).
 *
 * Canonical marketplace categories are the uppercase vocabulary:
 * BEDSITTER, STUDIO, 1BR, 2BR, 3BR, 4BR, OWN_COMPOUND, SHOP, OTHER.
 *
 * Backwards compatibility: the legacy `unit_type` storage column still holds
 * the original five lowercase values (`bedsitter`, `1br`, `2br`, `3br_plus`,
 * `commercial_shop`) guarded by the 0020 CHECK constraint, so existing rows,
 * the WhatsApp matcher and the public feed keep working unchanged. New
 * writes store the canonical category in `unit_category` and the closest
 * legacy value in `unit_type` (see `toStorageUnitType`). Single rooms remain
 * deliberately absent from both vocabularies.
 */
import type { UnitType } from "./constants";

export const UNIT_CATEGORIES = [
  "BEDSITTER",
  "STUDIO",
  "1BR",
  "2BR",
  "3BR",
  "4BR",
  "5BR",
  "OWN_COMPOUND",
  "SHOP",
  "OTHER",
] as const;
export type UnitCategory = (typeof UNIT_CATEGORIES)[number];

export const UNIT_CATEGORY_LABELS: Record<UnitCategory, string> = {
  BEDSITTER: "Bedsitter",
  STUDIO: "Studio",
  "1BR": "1 Bedroom",
  "2BR": "2 Bedroom",
  "3BR": "3 Bedroom",
  "4BR": "4 Bedroom",
  "5BR": "5 Bedroom",
  OWN_COMPOUND: "Own Compound",
  SHOP: "Commercial Shop",
  OTHER: "Other",
};

/**
 * Categories surfaced as quick-filter chips on the public /houses feed.
 * Order matches the product spec: All, Bedsitter, 1–5 Bedroom, Own Compound,
 * Commercial Shop. Single-room filters are deliberately absent.
 */
export const FEED_FILTER_CATEGORIES: UnitCategory[] = [
  "BEDSITTER",
  "1BR",
  "2BR",
  "3BR",
  "4BR",
  "5BR",
  "OWN_COMPOUND",
  "SHOP",
];

export function isUnitCategory(value: unknown): value is UnitCategory {
  return typeof value === "string" && (UNIT_CATEGORIES as readonly string[]).includes(value.trim().toUpperCase());
}

const CATEGORY_ALIASES: Record<string, UnitCategory> = {
  bedsitter: "BEDSITTER",
  bedsiter: "BEDSITTER",
  bs: "BEDSITTER",
  studio: "STUDIO",
  studioapartment: "STUDIO",
  "1br": "1BR",
  "1bed": "1BR",
  "1bedroom": "1BR",
  "1bedrooms": "1BR",
  "1b": "1BR",
  onebedroom: "1BR",
  "2br": "2BR",
  "2bed": "2BR",
  "2bedroom": "2BR",
  "2bedrooms": "2BR",
  "2b": "2BR",
  twobedroom: "2BR",
  "3br": "3BR",
  "3bed": "3BR",
  "3bedroom": "3BR",
  "3bedrooms": "3BR",
  "3b": "3BR",
  threebedroom: "3BR",
  "3brplus": "3BR",
  "3br+": "3BR",
  "4br": "4BR",
  "4bed": "4BR",
  "4bedroom": "4BR",
  "4bedrooms": "4BR",
  "4b": "4BR",
  fourbedroom: "4BR",
  "5br": "5BR",
  "5bed": "5BR",
  "5bedroom": "5BR",
  "5bedrooms": "5BR",
  "5b": "5BR",
  fivebedroom: "5BR",
  owncompound: "OWN_COMPOUND",
  compound: "OWN_COMPOUND",
  bungalow: "OWN_COMPOUND",
  standalonehouse: "OWN_COMPOUND",
  shop: "SHOP",
  commercialshop: "SHOP",
  commercial: "SHOP",
  stall: "SHOP",
  duka: "SHOP",
  kiosk: "SHOP",
  businessspace: "SHOP",
  other: "OTHER",
  misc: "OTHER",
  miscellaneous: "OTHER",
};

/**
 * Normalises any user-typed unit reference to a canonical uppercase category,
 * or "" when unrecognised. Case/space/hyphen-insensitive. Single rooms map
 * to "" so callers can reject them explicitly.
 */
export function normalizeUnitCategory(raw: unknown): UnitCategory | "" {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const upper = trimmed.toUpperCase().replace(/[\s-]+/g, "_");
  if ((UNIT_CATEGORIES as readonly string[]).includes(upper)) return upper as UnitCategory;
  const compact = trimmed.toLowerCase().replace(/[^a-z0-9+]/g, "");
  return CATEGORY_ALIASES[compact] ?? "";
}

/**
 * Closest legacy `unit_type` storage value for a canonical category. This is
 * lossy by design (the 0020 CHECK only allows five values); `unit_category`
 * is authoritative for new surfaces. STUDIO shares the bedsitter storage
 * bucket, 4BR and OWN_COMPOUND share `3br_plus`, OTHER falls back to
 * `bedsitter`.
 */
export function toStorageUnitType(category: UnitCategory): UnitType {
  switch (category) {
    case "BEDSITTER":
    case "STUDIO":
    case "OTHER":
      return "bedsitter";
    case "1BR":
      return "1br";
    case "2BR":
      return "2br";
    case "3BR":
    case "4BR":
    case "5BR":
    case "OWN_COMPOUND":
      return "3br_plus";
    case "SHOP":
      return "commercial_shop";
  }
}

/** Canonical category for a legacy storage value (rows predating §3). */
export function categoryFromStorageUnitType(storage: string | null | undefined): UnitCategory | "" {
  switch ((storage ?? "").trim().toLowerCase()) {
    case "bedsitter":
      return "BEDSITTER";
    case "1br":
      return "1BR";
    case "2br":
      return "2BR";
    case "3br_plus":
      return "3BR";
    case "4br":
      return "4BR";
    case "5br":
      return "5BR";
    case "commercial_shop":
      return "SHOP";
    default:
      return normalizeUnitCategory(storage ?? "");
  }
}

/** Display label preferring the canonical category, falling back to legacy. */
export function unitCategoryLabel(
  category: string | null | undefined,
  legacyUnitType?: string | null
): string {
  const canonical = normalizeUnitCategory(category ?? "") || categoryFromStorageUnitType(legacyUnitType ?? "");
  return canonical ? UNIT_CATEGORY_LABELS[canonical] : "";
}
