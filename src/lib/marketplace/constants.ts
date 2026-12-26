/**
 * Eldoret Video House-Hunting Marketplace - shared vocabulary.
 *
 * Pure constants: safe to import from client components, API routes and the
 * `tsx --test` suites alike.
 */

/** Unit types the marketplace accepts. Single rooms are deliberately absent. */
export const UNIT_TYPES = ["bedsitter", "1br", "2br", "3br_plus", "commercial_shop"] as const;
export type UnitType = (typeof UNIT_TYPES)[number];

export const UNIT_TYPE_LABELS: Record<UnitType, string> = {
  bedsitter: "Bedsitter",
  "1br": "1 Bedroom",
  "2br": "2 Bedroom",
  "3br_plus": "3 Bedroom+",
  commercial_shop: "Commercial Shop",
};

/** Unit types surfaced in the API meta response (legacy storage buckets). */
export const FEED_UNIT_TYPES: UnitType[] = ["bedsitter", "1br", "2br", "3br_plus", "commercial_shop"];

/** Eldoret estates/neighbourhoods the marketplace covers. */
export const ELDORET_AREAS = [
  "Action",
  "Airport",
  "Annex",
  "Bahati",
  "Block 10",
  "Boma",
  "Chepkanga",
  "Chepkoilel",
  "Cheptiret",
  "Elgon View",
  "Hospital Road",
  "Huruma",
  "Illula",
  "Iten Road",
  "Jamboni",
  "Jerusalem",
  "Kahoya",
  "Kamukunji",
  "Kapseret",
  "Kapsoya",
  "Kaptagat Road",
  "Kimumu",
  "King'ong'o",
  "Kipkaren",
  "Kipkenyo",
  "Kipkorgot",
  "Kiplombe",
  "Kisumu Ndogo",
  "Kisumu Road",
  "Kona",
  "Kuinet",
  "Langas",
  "Maili Nne",
  "Marura",
  "Munyaka",
  "Mwanzo",
  "Naiberi",
  "Ndupawa",
  "Ngurunga",
  "Peris",
  "Pioneer",
  "Racecourse",
  "Rehema",
  "Royalton",
  "Simat",
  "Sinai",
  "Soy",
  "Stage Mpya",
  "Subaru",
  "Sugunanga",
  "Tamasha",
  "Teleview",
  "Town/CBD",
  "West Indies",
  "Ziwa Road",
] as const;
export type EldoretArea = (typeof ELDORET_AREAS)[number];

/** Featured first in house-request and Scout area selectors; remaining areas stay available. */
export const HOUSE_REQUEST_FEATURED_AREAS: readonly EldoretArea[] = [
  "Kapsoya", "Marura", "Ndupawa", "Teleview", "Kisumu Road", "Iten Road", "Pioneer", "Elgon View", "Langas", "Racecourse",
];
export const HOUSE_REQUEST_AREA_OPTIONS: readonly EldoretArea[] = [
  ...HOUSE_REQUEST_FEATURED_AREAS,
  ...ELDORET_AREAS.filter((area) => !HOUSE_REQUEST_FEATURED_AREAS.includes(area)),
];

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

const AREA_ALIASES: Record<string, EldoretArea> = {
  cbd: "Town/CBD",
  town: "Town/CBD",
  towncbd: "Town/CBD",
  eldoretcbd: "Town/CBD",
  eldorettown: "Town/CBD",
  // Common client/agent spellings that must never be stored as free text.
  capsoya: "Kapsoya",
  kapsoyaeldoret: "Kapsoya",
  kapsoiya: "Kapsoya",
  dupawa: "Ndupawa",
  ndupawa: "Ndupawa",
  ndupawaeldoret: "Ndupawa",
  marura: "Marura",
  televeiw: "Teleview",
  televieweldoret: "Teleview",
  racecource: "Racecourse",
  racecouse: "Racecourse",
  westindies: "West Indies",
  westindie: "West Indies",
  elgonview: "Elgon View",
  elgon: "Elgon View",
  kisumurd: "Kisumu Road",
  kisumuroad: "Kisumu Road",
  kisumuroadeldoret: "Kisumu Road",
  kisumurdeldoret: "Kisumu Road",
  kisumu: "Kisumu Road",
  konajunction: "Kona",
  konambaya: "Langas",
  uoe: "Chepkoilel",
  universityofeldoret: "Chepkoilel",
  moiuniversitylaw: "Annex",
  royaltonoasis: "Royalton",
  oasis: "Royalton",
  kaptagat: "Kaptagat Road",
  ziwa: "Ziwa Road",
  iten: "Iten Road",
  itenrd: "Iten Road",
  itenroadeldoret: "Iten Road",
  itenrdeldoret: "Iten Road",
  eldoretairport: "Airport",
  eldoretinternationalairport: "Airport",
  mtrh: "Hospital Road",
};

/** Case/space-insensitive lookup -> canonical area label, or "" when unknown. */
export function canonicalArea(raw: string | null | undefined): EldoretArea | "" {
  const key = normalizeAreaKey(raw ?? "");
  if (!key) return "";
  for (const area of ELDORET_AREAS) {
    if (normalizeAreaKey(area) === key) return area;
  }
  return AREA_ALIASES[key] ?? "";
}

export function normalizeAreaKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Area-selection contract shared by the request form, the Scout filter and the
 * alert matcher.
 *
 * A client's `selectedAreas` is either an explicit list of canonical labels
 * (`["Kapsoya", "Marura", "Ndupawa", "Teleview"]`) or the single sentinel
 * `["all"]` meaning "All Eldoret Areas". The two are mutually exclusive: the
 * chips auto-clear "All Areas" as soon as a specific area is picked, and the
 * "All Areas" chip clears every individual pick.
 */
export const ALL_AREAS_SELECTION = "all";
/** What the UI shows for the `["all"]` selection. */
export const ALL_AREAS_LABEL = "All Eldoret Areas";

const ALL_AREA_KEYS = new Set([
  "all", "allareas", "allarea", "alleldoretareas", "allestates", "allcorridors",
  "anyarea", "anyareas", "anywhere", "any",
]);

/** True for the `["all"]` sentinel in any spelling (`all`, `All Areas`, `Anywhere`…). */
export function isAllAreasSelection(value: unknown): boolean {
  return typeof value === "string" && ALL_AREA_KEYS.has(normalizeAreaKey(value));
}

export interface SelectedAreasParse {
  /** `true` when the sentinel was present — every Eldoret area matches. */
  all: boolean;
  /** Canonical labels, de-duplicated and in input order. */
  areas: EldoretArea[];
  /** Values that are neither the sentinel nor a known area. */
  invalid: string[];
}

/**
 * Parses any `selectedAreas`-shaped input (array entries may also be a single
 * comma-separated string) into the sentinel flag plus canonical labels.
 * Spelling aliases are normalized, so `Capsoya` -> `Kapsoya` and
 * `Dupawa` -> `Ndupawa`.
 */
export function parseSelectedAreas(values: readonly unknown[]): SelectedAreasParse {
  const areas = new Set<EldoretArea>();
  const invalid: string[] = [];
  let all = false;
  for (const value of values) {
    if (typeof value !== "string") {
      if (value !== null && value !== undefined) invalid.push("invalid area");
      continue;
    }
    for (const part of value.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      if (isAllAreasSelection(trimmed)) { all = true; continue; }
      const area = canonicalArea(trimmed);
      if (area) areas.add(area);
      else invalid.push(trimmed);
    }
  }
  return { all, areas: [...areas], invalid };
}

/** True when `area` is covered by an explicit list or by the `["all"]` sentinel. */
export function selectedAreasInclude(selection: readonly unknown[], area: string | null | undefined): boolean {
  const canonical = canonicalArea(area ?? "");
  if (!canonical) return false;
  const parsed = parseSelectedAreas(selection);
  return parsed.all || parsed.areas.includes(canonical);
}

/** Exactly what gets stored on the request record: `["all"]` or canonical labels. */
export function storedSelectedAreas(selection: readonly unknown[]): string[] {
  const parsed = parseSelectedAreas(selection);
  return parsed.all ? [ALL_AREAS_SELECTION] : parsed.areas;
}

/** Compact pill labels for a request card; `["all"]` collapses to one badge. */
export function selectedAreaLabels(selection: readonly unknown[]): string[] {
  const parsed = parseSelectedAreas(selection);
  if (parsed.all) return [ALL_AREAS_LABEL];
  return parsed.areas;
}

/**
 * Additive chip toggle. Tapping an active chip removes it; picking a specific
 * area drops the `all` sentinel; tapping `all` clears every individual pick.
 */
export function toggleAreaSelection(current: readonly string[], area: string): string[] {
  if (isAllAreasSelection(area)) {
    return parseSelectedAreas(current).all ? [] : [ALL_AREAS_SELECTION];
  }
  const picked = storedSelectedAreas(current).filter((value) => !isAllAreasSelection(value));
  return picked.includes(area) ? picked.filter((value) => value !== area) : [...picked, area];
}

/** `true` when the chip group is showing "All Areas" as active. */
export function isAllAreasActive(current: readonly string[]): boolean {
  return parseSelectedAreas(current).all;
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
