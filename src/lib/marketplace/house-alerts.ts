/** Client house-match alerts: shared, browser-safe vocabulary and matching rules. */
import {
  canonicalArea, formatKesShort, parseSelectedAreas, selectedAreasInclude, type EldoretArea,
} from "./constants";
import { buildListingShareUrl } from "./share";
import { deriveListingTags, isSingleRoomUnitInput, normalizeUnitCategory, type UnitCategory } from "./unit-categories";
import { eatDateISO } from "../time-eat";
import { sanitizePublicListingText } from "./listing-copy";

export const HOUSE_ALERT_CHANNELS = ["web_push", "whatsapp", "sms"] as const;
export type HouseAlertChannel = (typeof HOUSE_ALERT_CHANNELS)[number];
export const HOUSE_ALERT_CHANNEL_LABELS: Record<HouseAlertChannel, string> = {
  web_push: "Web Push",
  whatsapp: "WhatsApp",
  sms: "SMS",
};

/** The exact public request vocabulary; Studio/Other remain valid for legacy, non-alert requests only. */
export const HOUSE_ALERT_UNIT_TAGS = ["BEDSITTER", "1BR", "2BR", "3BR", "4BR", "5BR", "OWN_COMPOUND", "SHOP"] as const;
export type HouseAlertUnitTag = (typeof HOUSE_ALERT_UNIT_TAGS)[number];
export const HOUSE_ALERT_UNIT_LABELS: Record<HouseAlertUnitTag, string> = {
  BEDSITTER: "Bedsitter", "1BR": "1 Bedroom", "2BR": "2 Bedroom", "3BR": "3 Bedroom",
  "4BR": "4 Bedroom", "5BR": "5 Bedroom", OWN_COMPOUND: "Own Compound", SHOP: "Commercial Shop",
};

export const HOUSE_ALERT_STATUSES = ["active", "paused", "unsubscribed"] as const;
export type HouseAlertStatus = (typeof HOUSE_ALERT_STATUSES)[number];
export const HOUSE_ALERT_DESK_PHONE = "0722712935";
export const HOUSE_ALERT_MANAGE_BASE = "https://portal.ambuanestrealty.co.ke/houses";
export const HOUSE_ALERT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,100}$/;
export const HOUSE_ALERT_TOKEN_TTL_DAYS = 365;
export const HOUSE_ALERT_DEFAULT_COOLDOWN_MINUTES = 60;
export const HOUSE_ALERT_DEFAULT_DAILY_LIMIT = 5;
export const HOUSE_ALERT_MAX_ATTEMPTS = 3;
export const HOUSE_ALERT_MAX_AREAS = 60;

export function houseAlertCommandStatus(text: string): HouseAlertStatus | null {
  const value = text.trim().replace(/[.!?,;:"']+$/g, "").replace(/\s+/g, " ").toUpperCase();
  if (["STOP", "STOP ALL", "UNSUBSCRIBE", "CANCEL"].includes(value)) return "unsubscribed";
  if (["PAUSE", "PAUSE ALERTS"].includes(value)) return "paused";
  if (["START", "RESUME", "RESUME ALERTS"].includes(value)) return "active";
  return null;
}

export interface HouseAlertPreferences {
  alertOptIn: boolean;
  alertChannels: HouseAlertChannel[];
  alertUnitTags: HouseAlertUnitTag[];
}

/** Registration is optional: a provider or database error must never undo a house request. */
export async function tryHouseAlertRegistration<T>(operation: () => Promise<T>, report: (code: string) => void = (code) => {
  console.error("[house-alerts] Registration deferred:", code);
}): Promise<T | null> {
  try { return await operation(); }
  catch (error) {
    const value = error as { code?: unknown; cause?: { code?: unknown } } | null;
    const code = value?.code ?? value?.cause?.code;
    report(typeof code === "string" && /^[A-Z0-9]{2,8}$/.test(code) ? code : "registration_unavailable");
    return null;
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function normalizeHouseAlertChannel(value: unknown): HouseAlertChannel | "" {
  if (typeof value !== "string") return "";
  const compact = value.trim().toLowerCase().replace(/[^a-z]/g, "");
  if (compact === "webpush" || compact === "push") return "web_push";
  if (compact === "whatsapp") return "whatsapp";
  if (compact === "sms") return "sms";
  return "";
}

export function orderedHouseAlertChannels(values: readonly unknown[]): HouseAlertChannel[] {
  const normalized = new Set(values.map(normalizeHouseAlertChannel).filter(Boolean));
  return HOUSE_ALERT_CHANNELS.filter((channel) => normalized.has(channel));
}

export function normalizeHouseAlertTag(value: unknown): HouseAlertUnitTag | "" {
  const category = normalizeUnitCategory(value);
  return (HOUSE_ALERT_UNIT_TAGS as readonly string[]).includes(category) ? category as HouseAlertUnitTag : "";
}

export function containsSingleRoom(values: readonly unknown[]): boolean {
  return values.some(isSingleRoomUnitInput);
}

function field(input: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) if (input[key] !== undefined) return input[key];
  return undefined;
}

export function houseAlertInputFields(input: unknown): Record<string, unknown> {
  const outer = record(input);
  const nested = record(outer.alerts ?? outer.alertPreferences ?? outer.alertsPreferences);
  return {
    optIn: field(outer, ["alertOptIn", "alertsOptIn", "optIn"]),
    nestedOptIn: field(nested, ["optIn", "enabled", "subscribe"]),
    channels: field(outer, ["alertChannels", "channels"]),
    nestedChannels: field(nested, ["channels", "alertChannels"]),
    tags: field(outer, ["unitTags", "alertUnitTags", "listingTags", "preferredUnitTags"]),
    nestedTags: field(nested, ["unitTags", "listingTags", "tags"]),
    corridors: field(outer, ["preferredCorridors", "corridors"]),
    nestedCorridors: field(nested, ["preferredCorridors", "corridors", "preferredAreas"]),
    selectedAreas: field(outer, ["selectedAreas", "preferredAreas"]),
    nestedSelectedAreas: field(nested, ["selectedAreas", "preferredAreas"]),
  };
}

export function houseAlertOptInRequested(input: unknown): boolean {
  const fields = houseAlertInputFields(input);
  const explicit = fields.optIn !== undefined ? fields.optIn : fields.nestedOptIn;
  if (explicit === false) return false;
  if (explicit === true) return true;
  const channels = fields.channels !== undefined ? fields.channels : fields.nestedChannels;
  return Array.isArray(channels) && channels.length > 0;
}

/** Unknown and single-room tags are never silently dropped; duplicate/alias tags are de-duplicated. */
export function normalizeHouseAlertTags(values: unknown): { ok: true; tags: HouseAlertUnitTag[] } | { ok: false; error: string } {
  if (values === undefined) return { ok: true, tags: [] };
  if (!Array.isArray(values) || values.length > 12) return { ok: false, error: "Unit tags must be a list of up to 12 allowed tags." };
  const tags = new Set<HouseAlertUnitTag>();
  for (const value of values) {
    if (isSingleRoomUnitInput(value)) return { ok: false, error: "Single rooms are not supported. Choose Bedsitter, 1–5 Bedroom, Own Compound or Commercial Shop." };
    const tag = normalizeHouseAlertTag(value);
    if (!tag) return { ok: false, error: "Choose Bedsitter, 1–5 Bedroom, Own Compound or Commercial Shop only." };
    tags.add(tag);
  }
  return { ok: true, tags: HOUSE_ALERT_UNIT_TAGS.filter((tag) => tags.has(tag)) };
}

/** Normalizes explicit opt-in and criteria; an explicit false always wins over a channel list. */
export function normalizeHouseAlertPreferences(input: unknown, fallback: {
  unitCategory?: unknown;
  unitType?: unknown;
  preferredAreas?: readonly unknown[];
  /** `true` when the client picked "All Eldoret Areas" (`selectedAreas: ["all"]`). */
  allAreas?: boolean;
  budget?: number;
} = {}): { ok: true; data: HouseAlertPreferences } | { ok: false; error: string } {
  const fields = houseAlertInputFields(input);
  const explicit = fields.optIn !== undefined ? fields.optIn : fields.nestedOptIn;
  if (explicit !== undefined && typeof explicit !== "boolean") return { ok: false, error: "alertOptIn must be true or false." };
  const rawChannels = fields.channels !== undefined ? fields.channels : fields.nestedChannels;
  if (rawChannels !== undefined && (!Array.isArray(rawChannels) || rawChannels.length > 12)) {
    return { ok: false, error: "Alert channels must be a list of Web Push, WhatsApp and/or SMS." };
  }
  const channels: HouseAlertChannel[] = [];
  for (const raw of (rawChannels as unknown[] | undefined) ?? []) {
    const channel = normalizeHouseAlertChannel(raw);
    if (!channel) return { ok: false, error: "Choose Web Push, WhatsApp or SMS for house alerts." };
    channels.push(channel);
  }
  const alertChannels = orderedHouseAlertChannels(channels);
  const alertOptIn = explicit === false ? false : explicit === true || alertChannels.length > 0;
  if (alertOptIn && !alertChannels.length) return { ok: false, error: "Choose at least one alert channel: Web Push, WhatsApp or SMS." };

  const explicitTags = fields.tags !== undefined ? fields.tags : fields.nestedTags;
  const tagResult = normalizeHouseAlertTags(explicitTags);
  if (!tagResult.ok) return tagResult;
  const alertUnitTags = tagResult.tags.length ? tagResult.tags : (() => {
    const raw = fallback.unitCategory || fallback.unitType;
    if (isSingleRoomUnitInput(raw)) return [];
    const tag = normalizeHouseAlertTag(raw);
    return tag ? [tag] : [];
  })();
  if (alertOptIn && !alertUnitTags.length) return { ok: false, error: "Choose at least one allowed unit tag for alerts: Bedsitter, 1–5 Bedroom, Own Compound or Commercial Shop." };
  if (alertOptIn && !fallback.allAreas && !(fallback.preferredAreas ?? []).some((area) => typeof area === "string" && canonicalArea(area))) {
    return { ok: false, error: "Choose at least one preferred Eldoret area or corridor for alerts." };
  }
  if (alertOptIn && (!Number.isInteger(fallback.budget) || (fallback.budget ?? 0) <= 0 || (fallback.budget ?? 0) > 2_000_000)) {
    return { ok: false, error: "Enter a maximum monthly budget between KES 1 and KES 2,000,000 for alerts." };
  }
  return { ok: true, data: { alertOptIn, alertChannels: alertOptIn ? alertChannels : [], alertUnitTags } };
}

/**
 * Combines preferredAreas/estate, the optional preferredCorridors alias and the
 * `selectedAreas` contract (canonical labels or the `["all"]` sentinel) without
 * losing canonical labels.
 *
 * `all` is `true` when the client picked "All Eldoret Areas"; `areas` then
 * carries only explicit picks and the caller stores `["all"]`.
 */
export function normalizeHouseAlertAreas(
  input: unknown,
  existing: readonly unknown[] = []
): { areas: EldoretArea[]; all: boolean; invalid: string[] } {
  const fields = houseAlertInputFields(input);
  const extra = fields.corridors !== undefined ? fields.corridors : fields.nestedCorridors;
  const selection = fields.selectedAreas !== undefined
    ? fields.selectedAreas
    : fields.nestedSelectedAreas !== undefined ? fields.nestedSelectedAreas : undefined;
  const selectionIsAuthoritative = Array.isArray(selection)
    ? selection.some((value) => typeof value === "string" && value.trim())
    : typeof selection === "string" && Boolean(selection.trim());
  // The chip group's exact state wins over any stale legacy `area`/`estate`
  // value that rode along in the same payload.
  const candidates = selectionIsAuthoritative ? [] : [...existing];
  let invalidExtra = false;
  if (extra !== undefined) {
    if (Array.isArray(extra)) {
      if (extra.length > HOUSE_ALERT_MAX_AREAS) invalidExtra = true;
      candidates.push(...extra.slice(0, HOUSE_ALERT_MAX_AREAS));
    } else if (typeof extra === "string") candidates.push(extra);
    else invalidExtra = true;
  }
  if (selection !== undefined) {
    if (Array.isArray(selection)) {
      if (selection.length > HOUSE_ALERT_MAX_AREAS) invalidExtra = true;
      else candidates.push(...selection);
    } else if (typeof selection === "string") candidates.push(selection);
    else invalidExtra = true;
  }
  const parsed = parseSelectedAreas(candidates);
  const invalid = invalidExtra ? ["invalid corridor list", ...parsed.invalid] : parsed.invalid;
  return { areas: parsed.areas, all: parsed.all, invalid };
}

/** `true` when the request's area selection covers the listing's canonical area. */
export function houseAlertAreaMatches(selection: readonly unknown[], listingArea: string | null | undefined): boolean {
  return selectedAreasInclude(selection, listingArea);
}

export interface HouseAlertListing {
  id?: string;
  listingCode?: string;
  title?: string | null;
  description?: string | null;
  unitType?: string | null;
  unitCategory?: string | null;
  listingTags?: readonly string[] | null;
  eldoretArea?: string | null;
  monthlyRentKes?: number | null;
  availabilityStatus?: string | null;
  moderationStatus?: string | null;
  visibilityScope?: string | null;
  auditStatus?: string | null;
  agentVerificationStatus?: string | null;
}

export interface HouseAlertRequest {
  alertOptIn?: boolean;
  status?: string;
  expiresAt?: Date | string | null;
  createdAt?: Date | string | null;
  /** Canonical labels or `["all"]` — the request form's chip state. */
  selectedAreas?: readonly string[] | null;
  preferredAreas?: readonly string[] | null;
  area?: string | null;
  estate?: string | null;
  alertUnitTags?: readonly string[] | null;
  unitCategory?: string | null;
  unitType?: string | null;
  maxBudgetKes?: number | null;
  budgetMaxKes?: number | null;
  budgetKes?: number | null;
}

export function publicHouseAlertListing(listing: HouseAlertListing): boolean {
  return listing.moderationStatus === "live" && listing.availabilityStatus === "available" &&
    (!listing.visibilityScope || listing.visibilityScope === "PUBLIC") && listing.auditStatus !== "blocked" &&
    listing.agentVerificationStatus === "verified";
}

/** True only for a transition into public availability (not a re-confirmation or ordinary edit). */
export function shouldQueueHouseAlerts(before: HouseAlertListing | null, after: HouseAlertListing): boolean {
  return publicHouseAlertListing(after) && (!before || !publicHouseAlertListing(before));
}

export function houseAlertListingTags(listing: HouseAlertListing): UnitCategory[] {
  return deriveListingTags({
    title: listing.title, description: listing.description, unitType: listing.unitType,
    unitCategory: listing.unitCategory, tags: listing.listingTags,
  });
}

/** OR between selected unit tags; area and monthly rent are mandatory constraints. */
export function matchesHouseAlertRequest(listing: HouseAlertListing, request: HouseAlertRequest, now = new Date()): boolean {
  if (request.alertOptIn !== true || request.status !== "open") return false;
  if (request.expiresAt && new Date(request.expiresAt).getTime() <= now.getTime()) return false;
  if (request.expiresAt && Number.isNaN(new Date(request.expiresAt).getTime())) return false;
  if (!publicHouseAlertListing(listing)) return false;
  const area = canonicalArea(listing.eldoretArea);
  // `selectedAreas` (canonical labels or the `["all"]` sentinel) wins; legacy
  // rows fall back to preferredAreas, then area/estate.
  const selection = request.selectedAreas?.length
    ? request.selectedAreas
    : request.preferredAreas?.length ? request.preferredAreas : [request.area, request.estate];
  if (!area || !houseAlertAreaMatches(selection, area)) return false;
  const rent = Number(listing.monthlyRentKes);
  const budget = Math.max(0, Number(request.maxBudgetKes) || 0, Number(request.budgetMaxKes) || 0, Number(request.budgetKes) || 0);
  if (!Number.isFinite(rent) || rent <= 0 || !Number.isFinite(budget) || budget <= 0 || rent > budget) return false;
  const rawTags = request.alertUnitTags?.length ? request.alertUnitTags : [request.unitCategory || request.unitType];
  const tags = rawTags.map(normalizeHouseAlertTag).filter(Boolean);
  if (!tags.length) return false;
  const listingTags = houseAlertListingTags(listing);
  return tags.some((tag) => listingTags.includes(tag as UnitCategory));
}

export function houseAlertManageUrl(token: string, base = HOUSE_ALERT_MANAGE_BASE): string {
  const url = new URL(base);
  url.searchParams.set("alert_token", token);
  return url.toString();
}

export interface HouseAlertMessageListing {
  id: string;
  listingCode?: string | null;
  title: string;
  eldoretArea: string;
  monthlyRentKes: number;
}

export function houseAlertSafeText(value: string): string {
  return sanitizePublicListingText(value).replace(/\s+/g, " ").trim().slice(0, 140);
}

export function houseAlertMessage(listing: HouseAlertMessageListing, token: string, manageBase?: string) {
  const listingUrl = buildListingShareUrl(listing.id || listing.listingCode || "");
  const manageUrl = houseAlertManageUrl(token, manageBase);
  const text = [
    `Ambua Nest Realty: new house match in ${listing.eldoretArea}.`,
    `${houseAlertSafeText(listing.title)} — ${formatKesShort(listing.monthlyRentKes)}/month.`,
    `View: ${listingUrl}`,
    `Desk: ${HOUSE_ALERT_DESK_PHONE}.`,
    `Pause / unsubscribe: ${manageUrl}`,
  ].join("\n");
  return { text, listingUrl, manageUrl };
}

export function houseAlertPushPayload(listing: HouseAlertMessageListing, token: string, manageBase?: string) {
  const { listingUrl, manageUrl } = houseAlertMessage(listing, token, manageBase);
  return {
    title: `New house match in ${listing.eldoretArea}`,
    body: `${houseAlertSafeText(listing.title)} — ${formatKesShort(listing.monthlyRentKes)}/month. Desk: ${HOUSE_ALERT_DESK_PHONE}.`,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: `house-alert-${listing.id}`,
    data: { type: "house-alert", url: listingUrl, listingUrl, manageUrl, token },
    actions: [{ action: "pause", title: "Pause alerts" }, { action: "unsubscribe", title: "Unsubscribe" }],
  };
}

export interface HouseAlertRateState {
  lastSentAt?: Date | string | null;
  sentDay?: string | null;
  sentCount?: number | null;
  dispatchLeaseUntil?: Date | string | null;
}

export interface HouseAlertRatePolicy { cooldownMinutes: number; dailyLimit: number }

export function nextHouseAlertSlot(state: HouseAlertRateState, now = new Date(), policy: HouseAlertRatePolicy = {
  cooldownMinutes: HOUSE_ALERT_DEFAULT_COOLDOWN_MINUTES, dailyLimit: HOUSE_ALERT_DEFAULT_DAILY_LIMIT,
}): Date | null {
  const lease = state.dispatchLeaseUntil ? new Date(state.dispatchLeaseUntil).getTime() : 0;
  if (lease > now.getTime()) return new Date(lease);
  const cooldown = state.lastSentAt ? new Date(state.lastSentAt).getTime() + policy.cooldownMinutes * 60_000 : 0;
  if (cooldown > now.getTime()) return new Date(cooldown);
  if (state.sentDay === eatDateISO(now) && (state.sentCount ?? 0) >= policy.dailyLimit) {
    const next = new Date(now);
    next.setUTCHours(21, 0, 0, 0); // 00:00 EAT (UTC+3), including across UTC dates.
    if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
    return next;
  }
  return null;
}

export function houseAlertRetryAt(attempts: number, now = new Date()): Date {
  return new Date(now.getTime() + Math.min(60, 2 ** Math.max(0, attempts - 1)) * 60_000);
}
