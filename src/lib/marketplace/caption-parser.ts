/**
 * Smart TikTok caption parser + Web Share Target helpers for the Eldoret
 * video marketplace.
 *
 * Pure module (no I/O, no `process.env`, no DB imports): it turns a TikTok
 * oEmbed title/caption — or the text a phone shares into the portal PWA —
 * into structured listing fields the Scout Portal (`/scout`) and the Agent
 * Workspace (`/marketplace`) can pre-fill before the Anti-Scam Audit Gate
 * sees the listing at publish time.
 *
 * What it extracts:
 *  - unit type (bedsitter/studio, 1/2/3-bedroom, commercial shop/stall)
 *  - monthly rent in KES ("15k", "15,000", "KES 15000", "15000/=") while
 *    ignoring amounts that are labelled as the deposit
 *  - the Eldoret estate/corridor named in the caption and an approximate
 *    landmark ("near Tamasha", "near Kona Junction", …) — never an exact
 *    plot or building name the caption did not state as a landmark
 *  - the deposit and the optional viewing fee, only when the caption labels
 *    them ("15k deposit", "viewing fee 500", "viewing 300"); an unmentioned
 *    viewing fee stays `null`, so the listing keeps showing the plain
 *    "Viewing fee charges apply" notice without a fixed figure
 *
 * The parser never invents values: anything the caption does not state comes
 * back `null`/`""` and is reported in `missingFields` so the forms can ask
 * for it in plain English instead of guessing.
 */
import {
  canonicalArea,
  ELDORET_AREAS,
  type EldoretArea,
  type UnitType,
} from "./constants";
import { MAX_VIEWING_FEE_KES } from "./listing-copy";
import {
  ELDORET_CORRIDORS,
  extractApproximateLandmark,
  isCompleteApproximateLocation,
} from "./location";
import { parseTikTokVideoLink } from "./tiktok";
import { TIKTOK_IMPORT_BUTTON } from "./tiktok-import-contract";

/**
 * One-click button next to the TikTok URL field (both listing forms).
 * Kept as an alias of the import button label: the same tap now imports the
 * clean MP4 *and* fills the caption fields, so the two names cannot drift.
 */
export const CAPTION_AUTOFILL_BUTTON = TIKTOK_IMPORT_BUTTON;
/** Banner shown after a caption auto-fill, before the user reviews + publishes. */
export const CAPTION_AUTOFILL_BANNER = "Auto-filled from your TikTok caption — review and tap Publish";

/** Plain-English labels for the fields a published listing cannot do without. */
export const CAPTION_MISSING_TITLE_LABEL = "Title / caption";
export const CAPTION_MISSING_RENT_LABEL = "Monthly rent (KES)";
export const CAPTION_MISSING_ESTATE_LABEL = "Estate / approximate landmark";

/** Highest monthly rent the listing schema accepts (KES/month). */
const MAX_MONTHLY_RENT_KES = 2_000_000;
/** Lowest monthly rent the listing schema accepts (KES/month). */
const MIN_MONTHLY_RENT_KES = 1000;

export interface ParsedTikTokCaption {
  /** Suggested listing title (cleaned caption, max 140 chars, "" when unknown). */
  title: string;
  /** Cleaned caption text (URLs/hashtags/phones removed), "" when unknown. */
  caption: string;
  unitType: UnitType | null;
  monthlyRentKes: number | null;
  /** Deposit in KES, only when the caption labels an amount as the deposit. */
  depositKes: number | null;
  /**
   * Optional viewing fee in KES, only when the caption mentions one
   * ("viewing fee 500", "viewing 300", "500 viewing fee"). `null` means the
   * caption never mentioned a figure, so the form stays blank and the public
   * listing shows "Viewing fee charges apply" without a figure.
   */
  viewingFeeKes: number | null;
  /** Estate/corridor as named in the caption ("" when the caption names none). */
  estate: string;
  /**
   * Canonical `eldoretArea` the forms can select, or "" when the detected
   * estate (e.g. Chepkoilel, Maili Nne, a corridor) has no canonical estate —
   * the form then keeps its current selection and the title still carries
   * the detected place for the audit gate.
   */
  eldoretArea: EldoretArea | "";
  /** Approximate landmark ("near Tamasha"), or "" when none is named. */
  landmark: string;
  /** Required fields the caption could not supply, as plain-English labels. */
  missingFields: string[];
}

const EMPTY_PARSED: ParsedTikTokCaption = {
  title: "",
  caption: "",
  unitType: null,
  monthlyRentKes: null,
  depositKes: null,
  viewingFeeKes: null,
  estate: "",
  eldoretArea: "",
  landmark: "",
  missingFields: [],
};

/** TRUE when the parse found at least one usable listing signal. */
export function hasCaptionSignal(parsed: ParsedTikTokCaption): boolean {
  return Boolean(
    parsed.title ||
      parsed.unitType ||
      parsed.monthlyRentKes != null ||
      parsed.depositKes != null ||
      parsed.viewingFeeKes != null ||
      parsed.estate ||
      parsed.landmark
  );
}

// ---------------------------------------------------------------------------
// Text cleanup
// ---------------------------------------------------------------------------

const URL_IN_TEXT = /https?:\/\/[^\s<>"']+|(?:(?:www\.|m\.)?tiktok\.com|vm\.tiktok\.com|vt\.tiktok\.com)\/[^\s<>"']+/gi;
/** Compact Kenyan mobile numbers (07xx… / +2547…) and any 9+ digit run. */
const PHONE_IN_TEXT = /(?<!\d)(?:\+?254|0)[17]\d{8}(?!\d)|(?<!\d)(?:\+254|0)[17]\d{2}[\s-]\d{3}[\s-]\d{3}(?!\d)|\b\d{9,}\b/g;

/** Remove URLs and phone numbers so they can never be mistaken for rent. */
function stripUrlsAndPhones(text: string): string {
  return text.replace(URL_IN_TEXT, " ").replace(PHONE_IN_TEXT, " ");
}

/**
 * Caption text safe to suggest as a public title/description: share
 * boilerplate ("Check out …'s video!"), URLs, hashtags and phone numbers
 * removed, whitespace collapsed. Amounts and place names are kept.
 */
export function cleanTikTokCaptionText(raw: string | null | undefined): string {
  let value = String(raw ?? "");
  value = value.replace(/^\s*check out\b[^!?\n]{0,80}[!?\n]+\s*/i, " ");
  value = stripUrlsAndPhones(value);
  value = value.replace(/#\S+/g, " ");
  value = value.replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, " ");
  return value.trim().replace(/^[\s,.;:!?·|/\-]+/, "").replace(/[\s,.;:!?·|/\-]+$/, "");
}

function truncateAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace >= 20 ? cut.slice(0, lastSpace) : cut).trim();
}

// ---------------------------------------------------------------------------
// Amounts: rent vs deposit vs viewing fee
// ---------------------------------------------------------------------------

interface AmountHit {
  value: number;
  index: number;
  end: number;
}

const AMOUNT_PATTERN = /\b(?:kes|ksh)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/gi;

function amountHits(text: string): AmountHit[] {
  const hits: AmountHit[] = [];
  for (const match of text.matchAll(AMOUNT_PATTERN)) {
    const digits = match[1].replace(/,/g, "");
    if (!digits) continue;
    const numeric = Number(digits);
    if (!Number.isFinite(numeric) || numeric <= 0) continue;
    const value = Math.round(match[2] ? numeric * 1000 : numeric);
    const lead = match[0].length - match[0].trimStart().length;
    const trail = match[0].length - match[0].trimEnd().length;
    hits.push({ value, index: match.index + lead, end: match.index + match[0].length - trail });
  }
  return hits;
}

const VIEWING_BEFORE = /(?:viewing\s*(?:fee\s*)?|view\s+fee\s*)(?:is|of|:|=)?\s*(?:kes|ksh)?\s*$/i;
const VIEWING_AFTER = /^\s*(?:viewing\s+fee|viewing)\b/i;
const DEPOSIT_BEFORE = /(?:deposit\s*)(?:is|of|:|=)?\s*(?:kes|ksh)?\s*$/i;
const DEPOSIT_AFTER = /^\s*(?:deposit)\b/i;
const RENT_BEFORE = /(?:rent|monthly)\s*(?:is|of|:|=)?\s*(?:kes|ksh)?\s*$/i;

/** TRUE when the label right after an amount actually introduces the NEXT amount. */
function labelOwnsNextAmount(after: string, pattern: RegExp): boolean {
  const match = pattern.exec(after);
  if (!match) return false;
  return /^\s*(?:kes|ksh)?\s*\d/i.test(after.slice(match[0].length));
}
/** "15000/=", "15k/month", "15k per month", "15k pm", "15k rent". */
const RENT_AFTER = /^\s*(?:\/=|\/\s*(?:month|mo)\b|per\s+month\b|pm\b|monthly\b|rent\b)/i;

interface ClassifiedAmounts {
  rent: number | null;
  deposit: number | null;
  viewingFee: number | null;
}

function classifyAmounts(text: string): ClassifiedAmounts {
  const hits = amountHits(text);
  let rent: number | null = null;
  let explicitRent: number | null = null;
  let deposit: number | null = null;
  let viewingFee: number | null = null;

  for (const hit of hits) {
    const before = text.slice(Math.max(0, hit.index - 48), hit.index);
    const after = text.slice(hit.end, hit.end + 32);

    if (
      viewingFee == null &&
      hit.value <= MAX_VIEWING_FEE_KES &&
      (VIEWING_BEFORE.test(before) || (VIEWING_AFTER.test(after) && !labelOwnsNextAmount(after, VIEWING_AFTER)))
    ) {
      viewingFee = hit.value;
      continue;
    }
    if (
      deposit == null &&
      hit.value >= MIN_MONTHLY_RENT_KES &&
      (DEPOSIT_BEFORE.test(before) || (DEPOSIT_AFTER.test(after) && !labelOwnsNextAmount(after, DEPOSIT_AFTER)))
    ) {
      deposit = hit.value;
      continue;
    }
    // Rent candidates must be plausible monthly rents; deposit/viewing hits
    // above already claimed their labelled amounts, and phone fragments or
    // bedroom counts never reach this range.
    if (hit.value < MIN_MONTHLY_RENT_KES || hit.value > MAX_MONTHLY_RENT_KES) continue;
    const isExplicitRent = RENT_BEFORE.test(before) || RENT_AFTER.test(after);
    if (isExplicitRent && explicitRent == null) explicitRent = hit.value;
    if (rent == null) rent = hit.value;
  }

  return { rent: explicitRent ?? rent, deposit, viewingFee };
}

// ---------------------------------------------------------------------------
// Unit type
// ---------------------------------------------------------------------------

const BED_3_PLUS = /\b(?:3|three|4|four|5|five)\s*-?\s*(?:bedrooms?|beds?|br|bd)\b/i;
const BED_2 = /\b(?:2|two)\s*-?\s*(?:bedrooms?|beds?|br|bd)\b/i;
const BED_1 = /\b(?:1|one)\s*-?\s*(?:bedrooms?|beds?|br|bd)\b/i;
const BEDSITTER = /\bbed\s*sitter\b|\bstudio\b/i;

function detectUnitType(text: string): UnitType | null {
  if (BEDSITTER.test(text)) return "bedsitter";
  if (BED_3_PLUS.test(text)) return "3br_plus";
  if (BED_2.test(text)) return "2br";
  if (BED_1.test(text)) return "1br";
  // A bare "shop"/"stall" only counts when no bedsitter/bedroom count claimed
  // the caption above (e.g. "commercial shop in Pioneer", "stall to let").
  // Single rooms are deliberately never mapped to a unit type.
  if (/\b(?:shop|stall)\b/i.test(text)) return "commercial_shop";
  return null;
}

// ---------------------------------------------------------------------------
// Estate / corridor
// ---------------------------------------------------------------------------

interface EstateAlias {
  label: string;
  alias: string;
}

const EXTRA_ESTATE_LABELS = ["Chepkoilel", "Maili Nne", "Huruma", "Sosiani"] as const;

const ESTATE_ALIASES: EstateAlias[] = [
  ...ELDORET_AREAS.map((label) => ({ label, alias: label })),
  ...ELDORET_CORRIDORS.map((label) => ({ label, alias: label })),
  ...EXTRA_ESTATE_LABELS.map((label) => ({ label, alias: label })),
  { label: "Kisumu Road", alias: "Kisumu Rd" },
  { label: "Uganda Road", alias: "Uganda Rd" },
  { label: "Kapsabet Road", alias: "Kapsabet Rd" },
  { label: "Nakuru Road", alias: "Nakuru Rd" },
  { label: "Nyahururu Road", alias: "Nyahururu Rd" },
  { label: "Webuye Road", alias: "Webuye Rd" },
  { label: "Airport Road", alias: "Airport Rd" },
  { label: "Maili Nne", alias: "Mailinne" },
  { label: "Racecourse", alias: "Race Course" },
  { label: "Town/CBD", alias: "CBD" },
  { label: "Town/CBD", alias: "Eldoret Town" },
  { label: "Town/CBD", alias: "Town Centre" },
  { label: "Town/CBD", alias: "Town Center" },
  { label: "Town/CBD", alias: "Town / CBD" },
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whole-word, separator-tolerant pattern for an alias ("kisumuroad",
 * "west  indies", "town / cbd" all match), so "Action" cannot match inside
 * "transaction".
 */
function aliasPattern(alias: string): RegExp {
  const body = alias
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(escapeRegExp)
    .join("[^a-z0-9]*");
  return new RegExp(`(^|[^a-z0-9])(${body})([^a-z0-9]|$)`, "i");
}

const COMPILED_ESTATE_ALIASES = ESTATE_ALIASES.map((entry) => ({ ...entry, pattern: aliasPattern(entry.alias) }));

/**
 * The estate/corridor the caption names first (canonical label), or "".
 * Position wins over list order so "along Kisumu Road … in Kapsoya" reports
 * Kisumu Road, and longer aliases win ties at the same position.
 */
export function findCaptionEstate(text: string | null | undefined): string {
  const value = String(text ?? "");
  if (!value.trim()) return "";
  let best: { label: string; index: number; length: number } | null = null;
  for (const entry of COMPILED_ESTATE_ALIASES) {
    const match = entry.pattern.exec(value);
    if (!match) continue;
    const index = match.index + match[1].length;
    const length = match[2].length;
    if (!best || index < best.index || (index === best.index && length > best.length)) {
      best = { label: entry.label, index, length };
    }
  }
  return best?.label ?? "";
}

// ---------------------------------------------------------------------------
// Approximate landmark
// ---------------------------------------------------------------------------

function titleCaseWord(word: string): string {
  if (/^[a-z][a-z'-]*$/.test(word)) return word.charAt(0).toUpperCase() + word.slice(1);
  return word;
}

/**
 * `near <landmark>` named in the caption, or "". Amounts that follow the
 * landmark in the same breath ("near Unit Homes 15k plus 15k deposit") are
 * cut off, and exact plot/building names are never invented — only a
 * landmark the caption itself introduces (or a well-known public one) is
 * returned.
 */
export function cleanCaptionLandmark(text: string | null | undefined): string {
  const found = extractApproximateLandmark(text ?? "");
  if (!found) return "";
  const core = found.replace(/^near\s+/i, "").trim();
  const words: string[] = [];
  for (const word of core.split(/\s+/).filter(Boolean)) {
    if (/^\d/.test(word) || /^#/.test(word) || /^(?:kes|ksh)$/i.test(word)) break;
    if (/^(?:plus|and|or|with|deposit|viewing)$/i.test(word)) break;
    words.push(word.replace(/[.,;:!?]+$/, ""));
  }
  const cleaned = words.map(titleCaseWord).join(" ").trim();
  return cleaned ? `near ${cleaned}` : "";
}

// ---------------------------------------------------------------------------
// Main parser
// ---------------------------------------------------------------------------

function missingFor(parsed: Omit<ParsedTikTokCaption, "missingFields">): string[] {
  const missing: string[] = [];
  if (!parsed.title.trim()) missing.push(CAPTION_MISSING_TITLE_LABEL);
  if (parsed.monthlyRentKes == null) missing.push(CAPTION_MISSING_RENT_LABEL);
  if (!parsed.estate && !parsed.landmark && !isCompleteApproximateLocation(parsed.title, parsed.caption)) {
    missing.push(CAPTION_MISSING_ESTATE_LABEL);
  }
  return missing;
}

/**
 * Extract structured listing fields from a TikTok caption (oEmbed `title`,
 * shared text, or both). Multiple sources are joined so a field mentioned in
 * either one is found; the first source wins for amounts by position.
 */
export function parseTikTokCaption(...sources: Array<string | null | undefined>): ParsedTikTokCaption {
  const joined = sources
    .filter((source): source is string => typeof source === "string" && source.trim() !== "")
    .join("\n");
  if (!joined.trim()) return { ...EMPTY_PARSED, missingFields: [...missingFor(EMPTY_PARSED)] };

  const detectionText = stripUrlsAndPhones(joined);
  const caption = cleanTikTokCaptionText(joined).slice(0, 2000);
  const firstLine = joined.split("\n").map((line) => cleanTikTokCaptionText(line)).find((line) => line.length >= 4) ?? caption;
  const title = truncateAtWord(firstLine || caption, 140);

  const amounts = classifyAmounts(detectionText);
  const estate = findCaptionEstate(detectionText);
  const landmark = cleanCaptionLandmark(detectionText);

  const parsed: Omit<ParsedTikTokCaption, "missingFields"> = {
    title,
    caption,
    unitType: detectUnitType(detectionText),
    monthlyRentKes: amounts.rent,
    depositKes: amounts.deposit,
    viewingFeeKes: amounts.viewingFee,
    estate,
    eldoretArea: estate ? canonicalArea(estate) : "",
    landmark,
  };
  return { ...parsed, missingFields: missingFor(parsed) };
}

/** Alias kept short for call sites that parse a single caption string. */
export const parseTikTokCaptionText = (caption: string | null | undefined): ParsedTikTokCaption =>
  parseTikTokCaption(caption);

/**
 * Merge two parses (oEmbed caption first, shared text second): the primary
 * value wins whenever it is set, the secondary only fills gaps.
 */
export function mergeParsedCaptions(primary: ParsedTikTokCaption, secondary: ParsedTikTokCaption): ParsedTikTokCaption {
  const estate = primary.estate || secondary.estate;
  const merged: Omit<ParsedTikTokCaption, "missingFields"> = {
    title: primary.title || secondary.title,
    caption: primary.caption || secondary.caption,
    unitType: primary.unitType ?? secondary.unitType,
    monthlyRentKes: primary.monthlyRentKes ?? secondary.monthlyRentKes,
    depositKes: primary.depositKes ?? secondary.depositKes,
    viewingFeeKes: primary.viewingFeeKes ?? secondary.viewingFeeKes,
    estate,
    eldoretArea: estate
      ? canonicalArea(estate) || (primary.estate === estate ? primary.eldoretArea : secondary.eldoretArea)
      : primary.eldoretArea || secondary.eldoretArea,
    landmark: primary.landmark || secondary.landmark,
  };
  return { ...merged, missingFields: missingFor(merged) };
}

// ---------------------------------------------------------------------------
// Share Target helpers: find the TikTok link inside shared text / params
// ---------------------------------------------------------------------------

const TIKTOK_URL_IN_TEXT = /(?:https?:\/\/)?(?:(?:www\.|m\.)?tiktok\.com|vm\.tiktok\.com|vt\.tiktok\.com)\/[^\s<>"']+/gi;

/**
 * First TikTok video link inside free text (a TikTok share message, a pasted
 * paragraph, a `text`/`url` share param), "" when the text carries none.
 * Candidates that parse as TikTok videos win; otherwise the first TikTok
 * link found is returned so the form can show it for correction.
 */
export function extractTikTokUrlFromText(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const candidates: string[] = [];
  for (const match of raw.matchAll(TIKTOK_URL_IN_TEXT)) {
    const candidate = match[0].replace(/[.,!?;:)\]}]+$/, "");
    if (candidate && !candidates.includes(candidate)) candidates.push(candidate);
  }
  for (const candidate of candidates) {
    const withScheme = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
    if (parseTikTokVideoLink(withScheme).kind !== "invalid") return withScheme;
  }
  const first = candidates[0] ?? "";
  return first && !/^https?:\/\//i.test(first) ? `https://${first}` : first;
}

export interface TikTokShareParams {
  /** TRUE when the URL carries share params (`shared=1`, `url`, `text`, `title`). */
  isShared: boolean;
  /** TikTok link extracted from the shared params, "" when none was shared. */
  tiktokUrl: string;
  /** Shared caption text (`text` param, falling back to `title`). */
  sharedText: string;
  /** Shared title param, "" when absent. */
  sharedTitle: string;
}

function toSearchParams(
  input: URLSearchParams | Record<string, string | null | undefined> | string
): URLSearchParams {
  if (input instanceof URLSearchParams) return input;
  if (typeof input === "string") {
    const queryStart = input.indexOf("?");
    const query = queryStart >= 0 ? input.slice(queryStart + 1) : input;
    try {
      return new URLSearchParams(query);
    } catch {
      return new URLSearchParams();
    }
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === "string" && value !== "") params.set(key, value);
  }
  return params;
}

/**
 * Read the Web Share Target params (`?shared=1&title=…&text=…&url=…`) the
 * installed PWA receives from TikTok's Share sheet, plus the plain
 * `?url=&text=` links a user can build by hand. The TikTok link is pulled
 * out of whichever param carries it.
 */
export function parseTikTokShareParams(
  input: URLSearchParams | Record<string, string | null | undefined> | string
): TikTokShareParams {
  const params = toSearchParams(input);
  const urlParam = params.get("url") ?? "";
  const textParam = params.get("text") ?? "";
  const titleParam = params.get("title") ?? "";
  const tiktokUrl =
    extractTikTokUrlFromText(urlParam) ||
    extractTikTokUrlFromText(textParam) ||
    extractTikTokUrlFromText(titleParam);
  return {
    isShared: params.has("shared") || Boolean(urlParam || textParam || titleParam),
    tiktokUrl,
    sharedText: (textParam || titleParam).slice(0, 4000),
    sharedTitle: titleParam.slice(0, 500),
  };
}

// ---------------------------------------------------------------------------
// Auto-fill patch: parsed caption → form fields, never overwriting edits
// ---------------------------------------------------------------------------

/** Current form values the patch builder compares against (strings allowed). */
export interface CaptionAutoFillCurrent {
  title?: string | null;
  description?: string | null;
  unitType?: string | null;
  eldoretArea?: string | null;
  monthlyRentKes?: number | string | null;
  depositKes?: number | string | null;
  viewingFeeKes?: number | string | null;
}

/**
 * Fields to change in the form. A key is present only when the caption
 * supplied a value AND the user has not touched that field AND the field is
 * still empty (selects, which always hold a default, only respect the
 * touched rule). `missingFields` lists what is still missing afterwards.
 */
export interface CaptionAutoFillPatch {
  title?: string;
  description?: string;
  unitType?: UnitType;
  /** Canonical estate the select can hold; absent for unlisted estates. */
  eldoretArea?: EldoretArea;
  monthlyRentKes?: number;
  depositKes?: number;
  viewingFeeKes?: number;
  /** Detected estate/corridor as written in the caption ("" when none). */
  estate: string;
  /** Detected approximate landmark ("near Tamasha"), or "". */
  landmark: string;
  missingFields: string[];
}

function isEmptyText(value: string | null | undefined): boolean {
  return !String(value ?? "").trim();
}

function numericValue(value: number | string | null | undefined): number {
  if (value == null || value === "") return Number.NaN;
  return Number(value);
}

function isEmptyAmount(value: number | string | null | undefined, zeroIsEmpty: boolean): boolean {
  if (value == null || (typeof value === "string" && !value.trim())) return true;
  const numeric = numericValue(value);
  return !Number.isFinite(numeric) || (zeroIsEmpty && numeric <= 0);
}

/**
 * Decide which parsed fields may pre-fill a form. `touched` holds the field
 * names the user has already edited (same keys as `CaptionAutoFillCurrent`);
 * those — and fields the user already filled — are never overwritten, which
 * is what keeps the manual link-paste flow safe to auto-fill.
 */
export function buildCaptionAutoFillPatch(
  parsed: ParsedTikTokCaption,
  current: CaptionAutoFillCurrent,
  touched: Iterable<string> = []
): CaptionAutoFillPatch {
  const touchedSet = new Set(touched);
  const patch: CaptionAutoFillPatch = {
    estate: parsed.estate,
    landmark: parsed.landmark,
    missingFields: [],
  };

  if (!touchedSet.has("title") && isEmptyText(current.title) && parsed.title) patch.title = parsed.title;
  if (!touchedSet.has("unitType") && parsed.unitType) patch.unitType = parsed.unitType;
  if (!touchedSet.has("eldoretArea") && parsed.eldoretArea) patch.eldoretArea = parsed.eldoretArea;
  if (!touchedSet.has("monthlyRentKes") && isEmptyAmount(current.monthlyRentKes, true) && parsed.monthlyRentKes != null) {
    patch.monthlyRentKes = parsed.monthlyRentKes;
  }
  if (!touchedSet.has("depositKes") && isEmptyAmount(current.depositKes, true) && parsed.depositKes != null) {
    patch.depositKes = parsed.depositKes;
  }
  if (!touchedSet.has("viewingFeeKes") && isEmptyAmount(current.viewingFeeKes, false) && parsed.viewingFeeKes != null) {
    patch.viewingFeeKes = parsed.viewingFeeKes;
  }

  const effectiveTitle = patch.title ?? String(current.title ?? "");
  if (
    !touchedSet.has("description") &&
    isEmptyText(current.description) &&
    parsed.caption &&
    parsed.caption !== effectiveTitle.trim()
  ) {
    patch.description = parsed.caption.slice(0, 2000);
  }

  const effectiveRent = patch.monthlyRentKes ?? numericValue(current.monthlyRentKes);
  const hasLocation = Boolean(
    patch.eldoretArea ||
      current.eldoretArea ||
      parsed.estate ||
      parsed.landmark ||
      isCompleteApproximateLocation(effectiveTitle)
  );
  const missing: string[] = [];
  if (!effectiveTitle.trim()) missing.push(CAPTION_MISSING_TITLE_LABEL);
  if (!Number.isFinite(effectiveRent) || effectiveRent < MIN_MONTHLY_RENT_KES) missing.push(CAPTION_MISSING_RENT_LABEL);
  if (!hasLocation) missing.push(CAPTION_MISSING_ESTATE_LABEL);
  patch.missingFields = missing;
  return patch;
}

