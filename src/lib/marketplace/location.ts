/**
 * Approximate Eldoret locations — pure helpers shared by the public feed, the
 * static www bundle's payload, the Scout/Agent listing forms and the Anti-Scam
 * Audit Gate.
 *
 * Real Eldoret house-hunters never publish the exact plot or apartment name:
 * they share the road/estate and a nearby landmark ("1 bedroom to let along
 * Kisumu Road near Tamasha", "near Ndupawa"). Naming a landmark is what keeps a
 * viewing fee from being paid against a fictional gate, so those captions are
 * treated as *complete* locations and rendered as
 * `1-Bedroom · Kisumu Road (near Tamasha)`.
 *
 * Nothing here touches the database or `process.env`: it is safe to import from
 * client components, API routes and the `tsx --test` suites alike.
 */
import { ELDORET_AREAS, normalizeAreaKey } from "./constants";

/** Roads/corridors house-hunters use instead of an exact plot. */
export const ELDORET_CORRIDORS = [
  "Kisumu Road",
  "Uganda Road",
  "Kapsabet Road",
  "Nakuru Road",
  "Nyahururu Road",
  "Webuye Road",
  "Airport Road",
] as const;

/**
 * Landmarks Eldoret house-hunters name in captions ("near Tamasha",
 * "near Ndupawa", "near Unit Homes", "near Kona Junction"). These are public
 * meeting points, never a landlord's exact plot or apartment name.
 */
export const ELDORET_LANDMARKS = [
  "Tamasha",
  "Ndupawa",
  "Unit Homes",
  "Kona Junction",
  "Sosiani",
  "Moi University",
  "MTRH",
  "West Market",
  "Zion Mall",
  "Rupa's Mall",
  "Langas Stage",
] as const;

/** Words that introduce an approximate landmark in a caption. */
const LANDMARK_LEAD = String.raw`(?:near|opposite|beside|next to|behind|adjacent to|close to)`;

const LANDMARK_LEAD_PATTERN = new RegExp(String.raw`\b${LANDMARK_LEAD}\b\s+([^,.;:!?()\[\]|/·\n]{2,60})`, "i");

/** Trailing filler that must not become part of the landmark label. */
const LANDMARK_TRAILING = /\s+(?:and|or|with|for|at|in|to|near|opposite|plus|too)\s*$/i;

/** Words that make a location vague on their own — the city is not an area. */
const CITY_ONLY_LOCATIONS = new Set([
  "eldoret",
  "eldoretcity",
  "eldorettown",
  "town",
  "towncbd",
  "cbd",
  "city",
  "uasingishu",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function squash(value: string | null | undefined): string {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Whole-word pattern for an alias, so "Action" cannot match "transaction" and
 * "Unit Homes" matches "near unit homes". Spaces/punctuation inside an alias are
 * deliberately tolerant ("west  indies", "town / cbd").
 */
function aliasPattern(alias: string): RegExp {
  const body = alias
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(escapeRegExp)
    .join("[^a-z0-9]*");
  return new RegExp(`(^|[^a-z0-9])${body}([^a-z0-9]|$)`, "i");
}

interface LocationAlias {
  key: string;
  label: string;
  pattern: RegExp;
  /** Landmarks/corridors are approximate; canonical estates are exact areas. */
  kind: "estate" | "approximate";
}

const LOCATION_ALIASES: LocationAlias[] = [
  ...ELDORET_AREAS.map((label) => ({ label, key: normalizeAreaKey(label), pattern: aliasPattern(label), kind: "estate" as const })),
  ...ELDORET_CORRIDORS.map((label) => ({ label, key: normalizeAreaKey(label), pattern: aliasPattern(label), kind: "approximate" as const })),
  ...ELDORET_LANDMARKS.map((label) => ({ label, key: normalizeAreaKey(label), pattern: aliasPattern(label), kind: "approximate" as const })),
];

/**
 * The first Uasin Gishu estate, road or landmark named in `text` (canonical
 * label), or "" when the text names none. Long aliases also match their
 * squashed form ("kisumuroad"), which is how people type on a phone.
 */
export function findEldoretLocationAlias(text: string | null | undefined): string {
  const value = String(text ?? "").trim();
  if (!value) return "";
  const squashedText = squash(value);
  for (const alias of LOCATION_ALIASES) {
    if (alias.pattern.test(value)) return alias.label;
    if (alias.key.length >= 8 && squashedText.includes(alias.key)) return alias.label;
  }
  return "";
}

/** TRUE when the text is one of the vague city-only strings ("Eldoret", "CBD"). */
export function isVagueCityOnlyLocation(text: string | null | undefined): boolean {
  const key = squash(text);
  return !key || CITY_ONLY_LOCATIONS.has(key);
}

/**
 * TRUE when the caption/location already names a Uasin Gishu estate, corridor
 * or approximate landmark. Exact plot or building names are never required.
 */
export function isCompleteApproximateLocation(...parts: Array<string | null | undefined>): boolean {
  return Boolean(findEldoretLocationAlias(parts.filter(Boolean).join(" ")));
}

function tidyLandmark(raw: string): string {
  let value = raw.replace(/\s+/g, " ").trim();
  // Cut at a clause boundary so "near Tamasha or Ndupawa" → "Tamasha".
  const boundary = value.search(/\s+(?:and|or|with)\s+|[,;·|]/i);
  if (boundary > 0) value = value.slice(0, boundary);
  while (LANDMARK_TRAILING.test(value)) value = value.replace(LANDMARK_TRAILING, "").trim();
  value = value.replace(/^the\s+/i, "").replace(/[\s,.;:!?-]+$/, "");
  const words = value.split(" ").filter(Boolean);
  if (words.length > 4) value = words.slice(0, 4).join(" ");
  return value;
}

/**
 * Approximate landmark found in a caption/description, normalised to
 * `near <landmark>` ("" when the caption names none). The lead word is
 * normalised on purpose: the feed always says "near", never "exactly at".
 */
export function extractApproximateLandmark(...sources: Array<string | null | undefined>): string {
  for (const source of sources) {
    const text = String(source ?? "");
    if (!text.trim()) continue;
    const match = LANDMARK_LEAD_PATTERN.exec(text);
    if (match) {
      const landmark = tidyLandmark(match[1]);
      if (landmark && !CITY_ONLY_LOCATIONS.has(squash(landmark))) return `near ${landmark}`;
    }
    // A caption can also just name the landmark ("Tamasha 1BR with balcony").
    for (const known of ELDORET_LANDMARKS) {
      if (aliasPattern(known).test(text)) return `near ${known}`;
    }
  }
  return "";
}

/**
 * Public location label: `1-Bedroom · Kisumu Road (near Tamasha)`.
 * The landmark is omitted when the area already contains it.
 */
export function formatListingLocation(unitLabel: string, area: string, landmark = ""): string {
  const base = [unitLabel, area]
    .map((part) => String(part ?? "").trim())
    .filter(Boolean)
    .join(" · ");
  const mark = String(landmark ?? "").trim();
  if (!mark) return base;
  const core = squash(mark.replace(new RegExp(String.raw`^${LANDMARK_LEAD}\b\s*`, "i"), ""));
  if (core && squash(base).includes(core)) return base;
  return base ? `${base} (${mark})` : mark;
}
