/**
 * Public "Book Viewing" bookings — shared, browser-safe vocabulary.
 *
 * Pure helpers only (no database, no server secrets): the public booking
 * sheet, the www static bundle mirror, the Scout/Admin portals and the
 * server routes all validate and label bookings through this module so the
 * rules cannot drift between surfaces.
 *
 * Product rules encoded here:
 *  - Kenyan mobile numbers only, in local `07…` / `01…` form (the `+2547…` /
 *    `2541…` spellings of the same numbers are accepted and canonicalised).
 *  - The booking form never collects a viewing fee and never shows any
 *    M-Pesa Till; the agency desk line below is the only contact fallback.
 *  - Single rooms are not a marketplace unit type (see `constants.ts`) and a
 *    listing whose stored type/category names one is never bookable.
 *  - A "Booked for Viewing" flag is temporary: an uncompleted booking stops
 *    counting 48 hours after it was made.
 */
import { normalizeKenyanPhone } from "@/lib/phone";
import { isSingleRoomUnitInput } from "./unit-categories";

/** Agency desk line kept intact on every booking surface (never a Till). */
export const VIEWING_BOOKING_DESK_PHONE = "0722712935";
export const VIEWING_BOOKING_DESK_PHONE_DISPLAY = "0722 712 935";
/** `tel:` href for the desk line (E.164). */
export const VIEWING_BOOKING_DESK_TEL = "tel:+254722712935";

/** How long an uncompleted "Booked for Viewing" flag stays up. */
export const VIEWING_BOOKING_TTL_MS = 48 * 60 * 60 * 1000;
export const VIEWING_BOOKING_TTL_HOURS = 48;

export const VIEWING_BOOKING_STATUSES = ["pending", "confirmed", "viewed", "cancelled", "expired"] as const;
export type ViewingBookingStatus = (typeof VIEWING_BOOKING_STATUSES)[number];

/** Statuses that keep a listing flagged "Booked for Viewing" (until expiry). */
export const VIEWING_BOOKING_ACTIVE_STATUSES: readonly ViewingBookingStatus[] = ["pending", "confirmed"];

export const VIEWING_BOOKING_STATUS_LABELS: Record<ViewingBookingStatus, string> = {
  pending: "Booked for Viewing",
  confirmed: "Confirmed",
  viewed: "Viewed",
  cancelled: "Cancelled",
  expired: "Expired",
};

export function isViewingBookingStatus(value: unknown): value is ViewingBookingStatus {
  return typeof value === "string" && (VIEWING_BOOKING_STATUSES as readonly string[]).includes(value);
}

/** Status a scout/admin may set from the portal (`expired` is system-only). */
export function normalizeViewingBookingPortalStatus(value: unknown): "confirmed" | "viewed" | "cancelled" | "" {
  if (typeof value !== "string") return "";
  const compact = value.trim().toLowerCase();
  if (compact === "confirmed" || compact === "confirm") return "confirmed";
  if (compact === "viewed" || compact === "completed" || compact === "complete") return "viewed";
  if (compact === "cancelled" || compact === "canceled" || compact === "cancel" || compact === "reset") return "cancelled";
  return "";
}

// ---------------------------------------------------------------------------
// Kenyan mobile validation (07… / 01…)
// ---------------------------------------------------------------------------

/**
 * Canonical `254[17]…` form for a Kenyan *mobile* number, or "" when invalid.
 * Accepts `0712 345 678`, `0112345678`, `+254712345678`, `254112345678` and a
 * bare 9-digit `712345678`; rejects landlines/short numbers (e.g. `06…`).
 */
export function normalizeViewingPhone(raw: string | null | undefined): string {
  const cleaned = String(raw ?? "").replace(/[\s()-]/g, "");
  if (!/^(\+?254|0)?[17]\d{8}$/.test(cleaned)) return "";
  return normalizeKenyanPhone(cleaned);
}

export function isValidViewingPhone(raw: string | null | undefined): boolean {
  return Boolean(normalizeViewingPhone(raw));
}

// ---------------------------------------------------------------------------
// Booking input validation (shared by the sheet and the API route)
// ---------------------------------------------------------------------------

export interface ViewingBookingInput {
  clientName: string;
  clientPhone: string;
  preferredDayTime?: string | null;
}

export interface NormalizedViewingBookingInput {
  clientName: string;
  /** Canonical `254…` Kenyan mobile. */
  clientPhone: string;
  preferredDayTime: string;
}

export type ViewingBookingValidation =
  | { ok: true; value: NormalizedViewingBookingInput }
  | { ok: false; error: string; field: "clientName" | "clientPhone" | "preferredDayTime" };

/** Single-line text cap used for names / preferred-day text (no markup). */
function cleanLine(value: string | null | undefined, max: number): string {
  return String(value ?? "")
    .replace(/[<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function validateViewingBookingInput(input: ViewingBookingInput): ViewingBookingValidation {
  const clientName = cleanLine(input.clientName, 120);
  if (clientName.length < 2) {
    return { ok: false, error: "Enter your name so the scout can ask for you at the meeting point.", field: "clientName" };
  }
  const clientPhone = normalizeViewingPhone(input.clientPhone);
  if (!clientPhone) {
    return { ok: false, error: "Enter a valid Kenyan phone number starting 07… or 01… (e.g. 0712 345 678).", field: "clientPhone" };
  }
  const preferredDayTime = cleanLine(input.preferredDayTime, 120);
  return { ok: true, value: { clientName, clientPhone, preferredDayTime } };
}

// ---------------------------------------------------------------------------
// Expiry + active/backup classification
// ---------------------------------------------------------------------------

/** The instant an uncompleted booking stops holding the viewing flag. */
export function viewingBookingExpiresAt(createdAt: Date | string | number): Date {
  const created = createdAt instanceof Date ? createdAt.getTime() : new Date(createdAt).getTime();
  const base = Number.isNaN(created) ? Date.now() : created;
  return new Date(base + VIEWING_BOOKING_TTL_MS);
}

export function isActiveViewingBookingAt(
  status: string | null | undefined,
  expiresAt: Date | string | null | undefined,
  now: Date = new Date()
): boolean {
  if (!(VIEWING_BOOKING_ACTIVE_STATUSES as readonly string[]).includes(String(status ?? ""))) return false;
  if (!expiresAt) return true;
  const expiry = new Date(expiresAt).getTime();
  return Number.isNaN(expiry) || expiry > now.getTime();
}

/**
 * Whether a brand-new booking joins as backup: only the first active booking
 * on a listing is the primary "Booked for Viewing" hold; every later active
 * booking (from a different phone) is a backup inquiry kept warm in case the
 * first viewer cancels.
 */
export function classifyViewingBooking(activeCountBeforeInsert: number): { isBackup: boolean } {
  return { isBackup: Math.max(0, Math.floor(activeCountBeforeInsert) || 0) > 0 };
}

/** True when a stored unit type/category names a single room (never bookable). */
export function isSingleRoomListing(unitType: unknown, unitCategory?: unknown): boolean {
  return isSingleRoomUnitInput(unitType) || isSingleRoomUnitInput(unitCategory);
}

// ---------------------------------------------------------------------------
// Outbound copy: follow-up WhatsApp, push payload, hook message
// ---------------------------------------------------------------------------

export interface ViewingBookingListingRef {
  listingCode: string;
  title: string;
  eldoretArea: string;
  monthlyRentKes: number;
}

export interface ViewingBookingRef {
  id: string;
  listingCode: string;
  clientName: string;
  /** Canonical `254…` (push/hook copy only — never rendered on public pages). */
  clientPhone: string;
  preferredDayTime?: string | null;
  isBackup?: boolean | null;
}

function kes(value: number): string {
  return `KES ${Math.round(Number(value) || 0).toLocaleString("en-KE")}`;
}

/** Pre-filled WhatsApp follow-up the scout taps to confirm with the client. */
export function buildViewingFollowUpMessage(listing: ViewingBookingListingRef, booking: Pick<ViewingBookingRef, "clientName" | "preferredDayTime">): string {
  const firstName = String(booking.clientName ?? "").trim().split(/\s+/)[0] || "";
  const when = String(booking.preferredDayTime ?? "").trim();
  const parts = [
    `Hi ${firstName}, Ambua Nest Realty confirming your viewing for ${listing.listingCode} in ${listing.eldoretArea}` +
      ` (${listing.title}, ${kes(listing.monthlyRentKes)}/month).`,
  ];
  if (when) parts.push(`You preferred: ${when}.`);
  parts.push("Please confirm the meeting point and time here. Desk: " + VIEWING_BOOKING_DESK_PHONE_DISPLAY + ".");
  return parts.join(" ");
}

/** `https://wa.me/254…?text=…` follow-up link for a booking's client phone. */
export function buildViewingWhatsAppUrl(clientPhone: string, message: string): string {
  const digits = String(clientPhone ?? "").replace(/\D/g, "");
  return digits ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}` : "";
}

/** One-tap `tel:` href for a canonical client phone ("" when unusable). */
export function viewingTelHref(clientPhone: string | null | undefined): string {
  const canonical = normalizeViewingPhone(clientPhone ?? "");
  return canonical ? `tel:+${canonical}` : "";
}

/** Plain-text alert body shared by the WhatsApp/SMS hook (scout + admin copy). */
export function viewingBookingAlertText(
  listing: ViewingBookingListingRef,
  booking: ViewingBookingRef,
  portalUrl: string
): string {
  const lines = [
    `Ambua Nest Realty: new viewing booking${booking.isBackup ? " (backup)" : ""} for ${listing.listingCode} in ${listing.eldoretArea}.`,
    `${listing.title} — ${kes(listing.monthlyRentKes)}/month.`,
    `Client: ${booking.clientName} · +${booking.clientPhone}`,
  ];
  const when = String(booking.preferredDayTime ?? "").trim();
  if (when) lines.push(`Preferred: ${when}.`);
  lines.push(`Open Viewing Bookings: ${portalUrl}`, `Desk: ${VIEWING_BOOKING_DESK_PHONE}.`);
  return lines.join("\n");
}

/**
 * Web Push payload for the assigned scout (or the admin fallback). The push
 * body deliberately carries the client name + phone, the listing code, area
 * and preferred time so the scout can call back without opening the portal.
 * Clicking opens the portal bookings view (`/scout`, or `/marketplace/admin`
 * for the fallback copy). No payment details ever ride along.
 */
export function viewingBookingPushPayload(input: {
  listing: ViewingBookingListingRef;
  booking: ViewingBookingRef;
  /** false = admin fallback copy, true = assigned scout/first recipient. */
  toScout?: boolean;
}) {
  const { listing, booking } = input;
  const toScout = input.toScout !== false;
  const when = String(booking.preferredDayTime ?? "").trim();
  const bodyParts = [
    `${listing.listingCode} · ${listing.eldoretArea} — ${booking.clientName} (+${booking.clientPhone})`,
  ];
  if (when) bodyParts.push(`Preferred: ${when}`);
  if (booking.isBackup) bodyParts.push("Backup viewing");
  const url = toScout ? "/scout" : "/marketplace/admin";
  return {
    title: `New viewing booking${booking.isBackup ? " (backup)" : ""} — ${listing.eldoretArea}`,
    body: bodyParts.join(" · "),
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: `viewing-booking-${booking.id}`,
    data: {
      type: "viewing-booking",
      url,
      bookingId: booking.id,
      listingCode: listing.listingCode,
      isBackup: Boolean(booking.isBackup),
    },
  };
}

/** Hours until expiry, for compact portal labels ("expires in 31h"). */
export function viewingBookingHoursLeft(expiresAt: Date | string | null | undefined, now: Date = new Date()): number | null {
  if (!expiresAt) return null;
  const expiry = new Date(expiresAt).getTime();
  if (Number.isNaN(expiry)) return null;
  return Math.max(0, Math.ceil((expiry - now.getTime()) / 3_600_000));
}
