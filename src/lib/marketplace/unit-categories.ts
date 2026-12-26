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

/**
 * Explicit single-room spellings. A "single room" / "single-room" is NOT a
 * bedsitter and NOT a "single bedroom" (1BR): it is deliberately unsupported
 * everywhere (feed chips, request forms, filters) and must normalise to ""
 * so callers reject it instead of silently bucketing it as a bedsitter.
 */
const SINGLE_ROOM_COMPACT: ReadonlySet<string> = new Set([
  "single",
  "singleroom",
  "singlerooms",
  "singlebedsitterroom",
  "oneroom",
  "1room",
  "room",
  "rooms",
  "bedsitterroom",
]);

export function isSingleRoomUnitInput(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const compact = raw.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  return SINGLE_ROOM_COMPACT.has(compact) || /\b(?:single|one|1)[\s_-]*rooms?\b/i.test(raw);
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
  singlebedroom: "1BR",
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
  if (isSingleRoomUnitInput(trimmed)) return "";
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

// ---------------------------------------------------------------------------
// Multi-tag derivation (a listing can be both a bedroom tier AND a compound)
// ---------------------------------------------------------------------------

const BEDROOM_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};

const TAG_ORDER: UnitCategory[] = [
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
];

/**
 * Derives EVERY feed category a listing belongs to, so a multi-feature
 * listing matches each relevant chip:
 *
 *   "3-Bedroom Own Compound at Marura" (ANR-ELD-004) → ["3BR", "OWN_COMPOUND"]
 *
 * Sources, in order: the explicit `unitCategory`, an explicit `tags` /
 * `unitCategories` array when supplied, keywords in title/description
 * (bedroom count, own compound, shop, bedsitter, studio), and finally the
 * legacy storage bucket. Single rooms never appear. The primary stored
 * category is always included first-class; keyword-derived tags are added
 * (never substituted), and a legacy `3br_plus` bucket only contributes 3BR
 * unless the copy actually states 4/5 bedrooms.
 */
export function deriveListingTags(input: {
  title?: string | null;
  description?: string | null;
  unitType?: string | null;
  unitCategory?: string | null;
  tags?: readonly string[] | null;
  unitCategories?: readonly string[] | null;
}): UnitCategory[] {
  const found = new Set<UnitCategory>();
  const add = (cat: UnitCategory | "") => {
    if (cat) found.add(cat);
  };

  add(normalizeUnitCategory(input.unitCategory ?? ""));
  for (const raw of [...(input.tags ?? []), ...(input.unitCategories ?? [])]) {
    add(normalizeUnitCategory(raw));
  }

  const text = `${input.title ?? ""} ${input.description ?? ""}`.toLowerCase();
  if (text) {
    // Bedroom count: "3 bedroom", "3-bedroom", "3br", "three bedroom".
    const numeric = /\b([1-5])\s*[- ]?(?:bedrooms?|br|bed)\b/.exec(text);
    const word = /\b(one|two|three|four|five)\s+bedrooms?\b/.exec(text);
    const count = numeric ? Number(numeric[1]) : word ? BEDROOM_WORDS[word[1]] : 0;
    if (count >= 1 && count <= 5) add(`${count}BR` as UnitCategory);
    if (/\b(own compound|compound|bungalow|standalone|own yard)\b/.test(text)) add("OWN_COMPOUND");
    if (/\b(bedsitter|bedsiter)\b/.test(text)) add("BEDSITTER");
    if (/\bstudio\b/.test(text)) add("STUDIO");
    if (/\b(commercial shop|shop|stall|duka|kiosk|business space)\b/.test(text)) add("SHOP");
  }

  // Legacy storage fallback only when nothing more specific was found, so a
  // stored 3br_plus never invents 4BR/5BR/Own Compound tags on its own.
  if (found.size === 0) add(categoryFromStorageUnitType(input.unitType ?? ""));

  return TAG_ORDER.filter((cat) => found.has(cat));
}

/** True when a listing (in any of its tag forms) belongs to `category`. */
export function listingMatchesCategory(
  input: Parameters<typeof deriveListingTags>[0],
  category: UnitCategory | ""
): boolean {
  if (!category) return true;
  const supplied = input.tags ?? input.unitCategories;
  if (supplied && supplied.some((t) => normalizeUnitCategory(t) === category)) return true;
  return deriveListingTags(input).includes(category);
}
