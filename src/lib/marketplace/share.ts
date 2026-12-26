/**
 * Listing share / WhatsApp Status helpers (Scout Portal + /houses feed).
 *
 * One canonical builder so the portal, the static www bundle contract and
 * tests agree byte-for-byte on:
 *   - the shareable URL  https://ambuanestrealty.co.ke/houses/?listing=<id>
 *   - the caption text   (title, area, rent, viewing fee when set, scout
 *                         handle, desk line + M-Pesa Till where booking
 *                         instructions appear)
 *   - the three actions  navigator.share / WhatsApp Chat / Copy for Status
 *
 * `<id>` is the public listing code (`ANR-ELD-001`) when known — human
 * readable on TikTok/WhatsApp — falling back to the internal listing id.
 * The /houses page accepts both (and the legacy `?code=` alias).
 *
 * Agency desk / Till are the verified Ambua Nest Realty details and live
 * here as constants so no call site can drift. Partner (Move-In) contacts
 * are kept separate and are never substituted into these strings.
 */

import { sanitizePublicListingText } from "./listing-copy";

export const AGENCY_DESK_PHONE_DISPLAY = "0722 712 935";
export const AGENCY_DESK_PHONE = "0722712935";
export const AGENCY_TILL_NUMBER = "9597373";
export const AGENCY_TILL_HOLDER = "Beavon Atambo";

/** Canonical share base (apex host from the brief; www redirects here too). */
export const LISTING_SHARE_BASE_URL = "https://ambuanestrealty.co.ke/houses/";

/**
 * Booking-instructions line shared by every share caption. Desk line only —
 * the M-Pesa Till must never appear on public cards or WhatsApp captions.
 */
export const BOOKING_INSTRUCTIONS_LINE =
  `Book a viewing: Ambua Nest Realty ${AGENCY_DESK_PHONE_DISPLAY}`;

export interface ShareableListing {
  /** Listing code (ANR-ELD-…) or internal id — used as `?listing=<id>`. */
  listingRef: string;
  title: string;
  eldoretArea: string;
  monthlyRentKes: number;
  /** Only a positive published fee is disclosed in the caption. */
  viewingFeeKes?: number | null;
  /** Scout TikTok handle, with or without `@`. */
  scoutHandle?: string | null;
  /** Agent/scout display name when no handle is set. */
  postedByName?: string | null;
}

function kes(amount: number): string {
  return `KES ${Math.round(amount).toLocaleString("en-KE")}`;
}

/** `https://ambuanestrealty.co.ke/houses/?listing=ANR-ELD-001` */
export function buildListingShareUrl(listingRef: string): string {
  return `${LISTING_SHARE_BASE_URL}?listing=${encodeURIComponent(listingRef.trim())}`;
}

export function normalizeScoutHandle(handle: string | null | undefined): string {
  const cleaned = (handle ?? "").trim().replace(/^@+/, "");
  return cleaned;
}

/**
 * Caption without the URL (used as `navigator.share` text alongside `url`,
 * and as the first block of the Copy-for-Status payload).
 */
export function buildListingShareText(listing: ShareableListing): string {
  const lines: string[] = [];
  lines.push(`🏠 ${sanitizePublicListingText(listing.title)}`);
  lines.push(
    `${listing.listingRef} · ${listing.eldoretArea} · ${kes(listing.monthlyRentKes)}/month`
  );
  const fee = Number(listing.viewingFeeKes);
  if (Number.isFinite(fee) && fee > 0) {
    lines.push(`Viewing fee charges apply: ${kes(fee)}`);
  }
  const handle = normalizeScoutHandle(listing.scoutHandle);
  if (handle) lines.push(`Posted by Ambua Nest Realty scout @${handle}`);
  else if (listing.postedByName?.trim()) lines.push(`Posted by ${listing.postedByName.trim()} via Ambua Nest Realty`);
  lines.push(BOOKING_INSTRUCTIONS_LINE);
  return lines.join("\n");
}

/** Short caption + URL copied to the clipboard for WhatsApp Status. */
export function buildStatusCopyText(listing: ShareableListing): string {
  return `${buildListingShareText(listing)}\n${buildListingShareUrl(listing.listingRef)}`;
}

/** `https://wa.me/?text=…` — opens WhatsApp's own picker (chat or Status). */
export function buildWhatsAppChatUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/** Toast shown after "Copy for Status" so scouts know the next step. */
export const STATUS_COPY_TOAST =
  "Copied! Paste it in WhatsApp: Updates > Status (My Status) to post it as your WhatsApp Status.";

export interface NativeShareData {
  title: string;
  text: string;
  url: string;
}

export function supportsNativeShare(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.share === "function";
}

/**
 * `navigator.share({ title, text, url })` on supported mobile browsers so
 * the OS sheet can send the listing straight to WhatsApp Status/Chat.
 * Falls back to copying the Status caption. Returns how it proceeded so
 * callers can show the right toast. User cancellations are swallowed.
 */
export async function shareListingNative(
  listing: ShareableListing
): Promise<"shared" | "copied" | "cancelled" | "unavailable"> {
  const url = buildListingShareUrl(listing.listingRef);
  const text = buildListingShareText(listing);
  const data: NativeShareData = { title: `${sanitizePublicListingText(listing.title)} — Ambua Nest Realty`, text, url };
  if (supportsNativeShare()) {
    try {
      await navigator.share(data);
      return "shared";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return "cancelled";
      // fall through to clipboard
    }
  }
  if (typeof navigator !== "undefined" && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(buildStatusCopyText(listing));
      return "copied";
    } catch {
      return "unavailable";
    }
  }
  return "unavailable";
}
