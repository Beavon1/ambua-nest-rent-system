/**
 * WhatsApp house-hunt intent parser.
 *
 * Turns free text such as "Nataka 1 bedroom Langas 10k" or "two bedroom
 * kapsoya or pioneer under 15,000" into a structured search. Pure & synchronous
 * so it is unit-tested without a database.
 */
import { ELDORET_AREAS, normalizeAreaKey, type EldoretArea, type UnitType } from "./constants";

export interface HouseHuntIntent {
  unitType: UnitType | "";
  areas: EldoretArea[];
  /** 0 = no budget mentioned. */
  maxBudgetKes: number;
  /** True when the text is a greeting / help request with nothing to search. */
  isGreeting: boolean;
  /** `ANR-ELD-…` codes mentioned in the message (availability check). */
  listingCodes: string[];
  /** Anything the parser recognised — handy for the inbound log. */
  signals: string[];
}

const AREA_ALIASES: Record<string, EldoretArea> = {
  cbd: "Town/CBD",
  town: "Town/CBD",
  towncbd: "Town/CBD",
  tao: "Town/CBD",
  eldorettown: "Town/CBD",
  westindies: "West Indies",
  westindie: "West Indies",
  westy: "West Indies",
  elgon: "Elgon View",
  elgonview: "Elgon View",
  kisumurd: "Kisumu Road",
  kisumuroad: "Kisumu Road",
  kisumurdeldoret: "Kisumu Road",
  racecourse: "Racecourse",
  racecource: "Racecourse",
  langas: "Langas",
  langass: "Langas",
  kapsoya: "Kapsoya",
  pioneer: "Pioneer",
  annex: "Annex",
  anex: "Annex",
  kimumu: "Kimumu",
  kahoya: "Kahoya",
  action: "Action",
};

const MULTI_WORD_ALIASES = ["westindies", "westindie", "elgonview", "kisumuroad", "kisumurd", "towncbd", "eldorettown"] as const;

/** Word/number patterns → unit type, most specific first. */
const UNIT_PATTERNS: Array<[RegExp, UnitType]> = [
  [/\b(?:commercial\s*)?(?:shop|shops|stall|duka|kiosk|business\s+space)\b/i, "commercial_shop"],
  [/\b(?:3|three|tatu|four|4|five|5)\s*(?:br|bd|b\/r|bed|beds|bedroom|bedrooms|bedrm)s?\b/i, "3br_plus"],
  [/\b(?:2|two|mbili)\s*(?:br|bd|b\/r|bed|beds|bedroom|bedrooms|bedrm)s?\b/i, "2br"],
  [/\b(?:1|one|moja)\s*(?:br|bd|b\/r|bed|beds|bedroom|bedrooms|bedrm)s?\b/i, "1br"],
  [/\b(?:bedsitter|bedsiter|bed\s*sitter|bedsitters|bs)\b/i, "bedsitter"],
];

const GREETING_RE = /^(hi|hello|hey|habari|niaje|sasa|mambo|jambo|good\s*(morning|afternoon|evening)|hallo|help|menu|start|hujambo)[\s!.?]*$/i;

/**
 * Budget: `10k`, `10K`, `15,000`, `ksh 12000`, `kes 8,500`, `under 20000`,
 * `20000/=`, `budget 10000`. Bare 3-digit numbers are ignored (unit counts,
 * plot numbers).
 */
export function parseBudgetKes(text: string): number {
  const candidates: number[] = [];
  const kPattern = /(?<![\d.,])(\d{1,3}(?:[.,]\d{1,2})?)\s*k\b/gi;
  let match: RegExpExecArray | null;
  while ((match = kPattern.exec(text)) !== null) {
    const value = Number.parseFloat(match[1].replace(",", "."));
    if (Number.isFinite(value)) candidates.push(Math.round(value * 1000));
  }
  const plainPattern = /(?:ksh?s?\.?|kes|shs?\.?|budget|under|below|max(?:imum)?|upto|up to|around|not more than|less than)?\s*(?<![\d,])(\d{1,3}(?:,\d{3})+|\d{4,7})(?![\d,])(?:\s*\/=|\s*(?:ksh?s?|kes|bob|per month|pm|p\.m\.))?/gi;
  while ((match = plainPattern.exec(text)) !== null) {
    const value = Number.parseInt(match[1].replace(/,/g, ""), 10);
    // Ignore phone-number-looking digits (07…/2547…) and years.
    if (!Number.isFinite(value) || value < 1000 || value > 2_000_000) continue;
    if (/^(?:0|254)\d{8,}$/.test(match[1].replace(/,/g, ""))) continue;
    candidates.push(value);
  }
  if (!candidates.length) return 0;
  // Several numbers: the client usually states the ceiling ("10k to 15k").
  return Math.max(...candidates);
}

export function parseUnitType(text: string): UnitType | "" {
  for (const [pattern, unitType] of UNIT_PATTERNS) {
    if (pattern.test(text)) return unitType;
  }
  return "";
}

export function parseAreas(text: string): EldoretArea[] {
  const found: EldoretArea[] = [];
  const lower = text.toLowerCase();
  const compact = normalizeAreaKey(lower);
  const push = (area: EldoretArea) => {
    if (!found.includes(area)) found.push(area);
  };
  for (const area of ELDORET_AREAS) {
    const key = normalizeAreaKey(area);
    const wordRe = new RegExp(`\\b${area.toLowerCase().replace(/[^a-z0-9 /]/g, "").replace(/[ /]+/g, "\\s*/?\\s*")}\\b`, "i");
    const multiWord = /[ /]/.test(area);
    if (wordRe.test(lower) || (multiWord && compact.includes(key))) push(area);
  }
  for (const token of lower.split(/[^a-z]+/)) {
    const alias = AREA_ALIASES[token];
    if (alias) push(alias);
  }
  // Two-word aliases ("west indies", "elgon view", "kisumu rd") after squashing spaces.
  for (const alias of MULTI_WORD_ALIASES) {
    if (compact.includes(alias)) push(AREA_ALIASES[alias]);
  }
  return found;
}

export function parseListingCodes(text: string): string[] {
  const codes = new Set<string>();
  const re = /\bANR[-\s]?ELD[-\s]?(\d{3,6})\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    codes.add(`ANR-ELD-${match[1].padStart(3, "0")}`);
  }
  return [...codes];
}

export function parseHouseHuntIntent(rawText: string): HouseHuntIntent {
  const text = (rawText ?? "").replace(/\s+/g, " ").trim();
  const signals: string[] = [];
  const unitType = parseUnitType(text);
  if (unitType) signals.push(`unit:${unitType}`);
  const areas = parseAreas(text);
  for (const area of areas) signals.push(`area:${area}`);
  const maxBudgetKes = parseBudgetKes(text);
  if (maxBudgetKes) signals.push(`budget:${maxBudgetKes}`);
  const listingCodes = parseListingCodes(text);
  for (const code of listingCodes) signals.push(`code:${code}`);
  const isGreeting = !unitType && !areas.length && !maxBudgetKes && !listingCodes.length && (GREETING_RE.test(text) || text.length === 0);
  return { unitType, areas, maxBudgetKes, isGreeting, listingCodes, signals };
}

/** True when the intent carries at least one searchable criterion. */
export function intentIsSearchable(intent: HouseHuntIntent): boolean {
  return Boolean(intent.unitType || intent.areas.length || intent.maxBudgetKes || intent.listingCodes.length);
}
