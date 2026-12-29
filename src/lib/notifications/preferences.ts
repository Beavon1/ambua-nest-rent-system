/**
 * Notification subscription preferences — pure validation + matching.
 *
 * Safe to import from client components, API routes and the `tsx --test`
 * suites alike (no database, no firebase-admin).
 *
 * Guardrails baked in:
 *  - Single rooms are rejected everywhere: `isSingleRoomUnitInput` (or any
 *    spelling that normalises to "") fails validation with an explicit error.
 *  - Unit vocabularies mirror the marketplace's canonical categories
 *    (BEDSITTER, STUDIO, 1BR, 2BR, 3BR, 4BR, 5BR, OWN_COMPOUND, SHOP, OTHER)
 *    so a subscriber's tags intersect `deriveListingTags` output directly.
 *  - Areas accept the canonical Eldoret labels plus the "all" sentinel;
 *    unknown spellings that resolve through `canonicalArea` are accepted.
 *  - Outbound copy never mentions M-Pesa Till, viewing fees or any payment
 *    credentials — promotional builders only carry rent-free listing facts
 *    and the official Ambua Nest Realty desk line (0722712935).
 */
import { ELDORET_AREAS, ALL_AREAS_SELECTION, canonicalArea } from "@/lib/marketplace/constants";
import {
  UNIT_CATEGORIES,
  isSingleRoomUnitInput,
  normalizeUnitCategory,
  type UnitCategory,
} from "@/lib/marketplace/unit-categories";

export const NOTIFICATION_ROLES = ["admin", "scout", "tenant"] as const;
export type NotificationRole = (typeof NOTIFICATION_ROLES)[number];

export const NOTIFICATION_PLATFORMS = ["web", "android"] as const;
export type NotificationPlatform = (typeof NOTIFICATION_PLATFORMS)[number];

/** Categories eligible for go-live alerts (single rooms never appear). */
export const ALERTABLE_UNIT_CATEGORIES: UnitCategory[] = [
  "BEDSITTER",
  "STUDIO",
  "1BR",
  "2BR",
  "3BR",
  "4BR",
  "5BR",
  "OWN_COMPOUND",
  "SHOP",
];

export const DESK_PHONE = "0722712935";

export function normalizeNotificationRole(value: unknown): NotificationRole | "" {
  if (typeof value !== "string") return "";
  const compact = value.trim().toLowerCase().replace(/[^a-z_]/g, "");
  return (NOTIFICATION_ROLES as readonly string[]).includes(compact) ? (compact as NotificationRole) : "";
}

export function normalizeNotificationPlatform(value: unknown): NotificationPlatform | "" {
  if (typeof value !== "string") return "";
  const compact = value.trim().toLowerCase().replace(/[^a-z]/g, "");
  return compact === "web" || compact === "android" ? (compact as NotificationPlatform) : "";
}

/**
 * Normalises an area list to canonical Eldoret labels. The sentinel "all"
 * collapses to `["all"]`; unknown free-text areas are dropped (never invented).
 */
export function normalizeNotificationAreas(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const value = raw.trim();
    if (!value) continue;
    const compact = value.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (compact === ALL_AREAS_SELECTION || compact === "allareas" || compact === "anywhere") {
      seen.add(ALL_AREAS_SELECTION);
      continue;
    }
    const canonical = canonicalArea(value);
    if (canonical) seen.add(canonical);
  }
  // The "all" sentinel is exclusive — no other labels can ride along.
  if (seen.has(ALL_AREAS_SELECTION)) return [ALL_AREAS_SELECTION];
  return [...seen];
}

/**
 * Normalises unit-type preferences to canonical categories. Single-room
 * spellings normalise to "" and are flagged in the result so the caller can
 * reject the whole preference with an explicit error instead of silently
 * bucketing them as bedsitters.
 */
export function normalizeNotificationUnitTypes(
  values: readonly unknown[]
): { unitTypes: UnitCategory[]; singleRoomRejected: boolean } {
  const seen = new Set<UnitCategory>();
  let singleRoomRejected = false;
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const value = raw.trim();
    if (!value) continue;
    if (isSingleRoomUnitInput(value)) {
      singleRoomRejected = true;
      continue;
    }
    const category = normalizeUnitCategory(value);
    if (category && (ALERTABLE_UNIT_CATEGORIES as string[]).includes(category)) seen.add(category);
  }
  return { unitTypes: [...seen], singleRoomRejected };
}

export interface NotificationPreferencesInput {
  role?: unknown;
  platform?: unknown;
  preferredAreas?: readonly unknown[];
  unitTypes?: readonly unknown[];
  promoOptIn?: unknown;
}

export type ValidateNotificationPreferencesResult =
  | {
      ok: true;
      role: NotificationRole;
      platform: NotificationPlatform | "";
      preferredAreas: string[];
      unitTypes: UnitCategory[];
      promoOptIn: boolean;
    }
  | { ok: false; error: string; code: string };

/**
 * Validates a subscription payload (push or WhatsApp). Single-room
 * preferences are rejected with a clear, actionable error — the same rule the
 * marketplace applies to listings and house requests.
 */
export function validateNotificationPreferences(
  input: NotificationPreferencesInput
): ValidateNotificationPreferencesResult {
  const role = normalizeNotificationRole(input.role) || "tenant";
  const platform = normalizeNotificationPlatform(input.platform);
  const { unitTypes, singleRoomRejected } = normalizeNotificationUnitTypes(input.unitTypes ?? []);
  if (singleRoomRejected) {
    return {
      ok: false,
      code: "SINGLE_ROOM_NOT_SUPPORTED",
      error:
        "Single-room preferences are not supported on this marketplace. Allowed: bedsitter, studio, 1br, 2br, 3br, 4br, 5br, own compound, shop.",
    };
  }
  for (const raw of input.preferredAreas ?? []) {
    if (typeof raw === "string" && isSingleRoomUnitInput(raw)) {
      return {
        ok: false,
        code: "SINGLE_ROOM_NOT_SUPPORTED",
        error: "Single-room preferences are not supported on this marketplace.",
      };
    }
  }
  const preferredAreas = normalizeNotificationAreas(input.preferredAreas ?? []);
  return {
    ok: true,
    role,
    platform,
    preferredAreas,
    unitTypes,
    promoOptIn: input.promoOptIn === true,
  };
}

export interface NotificationSubscriberRef {
  preferredAreas: readonly string[];
  unitTypes: readonly string[];
}

export interface NotificationListingRef {
  title?: string | null;
  description?: string | null;
  unitType?: string | null;
  unitCategory?: string | null;
  listingTags?: readonly string[] | null;
  eldoretArea: string;
}

export function notificationAreaMatches(selection: readonly string[], area: string): boolean {
  if (selection.includes(ALL_AREAS_SELECTION)) return true;
  if (!selection.length) return true; // empty = no constraint
  return selection.includes(area);
}

/**
 * True when a subscriber should receive the listing's go-live alert: their
 * area selection overlaps the listing's canonical area AND at least one of
 * their unit-type tags matches the listing's derived tags. Empty `unitTypes`
 * on the subscriber means "everything alertable". Single rooms can never
 * match because no subscriber can hold that tag and listings never carry it.
 */
export function notificationSubscriberMatchesListing(
  subscriber: NotificationSubscriberRef,
  listingTags: readonly string[],
  listingArea: string
): boolean {
  const area = canonicalArea(listingArea);
  if (!area || !notificationAreaMatches(subscriber.preferredAreas, area)) return false;
  if (!subscriber.unitTypes.length) return true;
  return listingTags.some((tag) => subscriber.unitTypes.includes(tag));
}

/** Guardrail text appended to every promotional/outbound notification. */
export function notificationDeskSignature(): string {
  return `Desk: ${DESK_PHONE}.`;
}

/** Keywords that immediately stop promotional messages. */
export const PROMO_STOP_KEYWORDS = ["STOP", "STOP ALL", "UNSUBSCRIBE", "CANCEL"] as const;

/**
 * Recognises a promotional opt-out reply the same way
 * `houseAlertCommandStatus` recognises house-alert commands: trimmed,
 * punctuation-stripped, case-insensitive, single keyword.
 */
export function isPromoStopKeyword(text: string): boolean {
  const value = (text ?? "")
    .trim()
    .replace(/[.!?,;:\"']+$/g, "")
    .replace(/\s+/g, " ")
    .toUpperCase();
  return (PROMO_STOP_KEYWORDS as readonly string[]).includes(value);
}

/** Canonical 254… WhatsApp phone, or "" when the number is unusable. */
export function normalizeSubscriberPhone(raw: string): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("254") && digits.length === 12) return digits;
  if (digits.startsWith("0") && digits.length === 10) return `254${digits.slice(1)}`;
  if (digits.length === 9) return `254${digits}`;
  return "";
}

/** Tags a go-live alert covers (single rooms never qualify). */
export const GO_LIVE_TAGS = ["BEDSITTER", "STUDIO", "1BR", "2BR", "3BR", "4BR", "5BR", "OWN_COMPOUND", "SHOP"] as const;

/** True when the listing's derived tags intersect the alertable categories. */
export function listingQualifiesForGoLiveAlert(listingTags: readonly string[]): boolean {
  return listingTags.some((tag) => (GO_LIVE_TAGS as readonly string[]).includes(tag));
}

export interface BroadcastFilterRef {
  roles: readonly string[];
  areas: readonly string[];
  unitTypes: readonly string[];
}

/**
 * True when a subscriber is inside a campaign's targeting filter. Roles are
 * exact-match; empty filter lists mean "everyone". Subscribers with no area
 * preference (or the "all" sentinel) receive campaigns for every area, and a
 * subscriber with no unit-type preference receives every unit-type campaign.
 * Single-room spellings can never survive filter validation, so they never
 * match here.
 */
export function broadcastRecipientMatches(
  subscriber: { role: string; preferredAreas: readonly string[]; unitTypes?: readonly string[] },
  filter: BroadcastFilterRef
): boolean {
  if (filter.roles.length && !filter.roles.includes(subscriber.role)) return false;
  if (filter.areas.length) {
    const mine = subscriber.preferredAreas;
    const unconstrained = !mine.length || mine.includes(ALL_AREAS_SELECTION);
    if (!unconstrained && !mine.some((area) => filter.areas.includes(area))) return false;
  }
  if (filter.unitTypes.length) {
    const mine = subscriber.unitTypes ?? [];
    if (mine.length && !mine.some((type) => filter.unitTypes.includes(type))) return false;
  }
  return true;
}
