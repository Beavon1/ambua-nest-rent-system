/**
 * Notification dispatch — server-side, DB-backed helpers.
 *
 * Every helper is best-effort: a notification failure is logged and never
 * propagates to the caller's request. Callers invoke these AFTER their
 * database transaction has committed (mirroring `notifyViewingBooking`).
 *
 * Channels
 *  - FCM push  → `push_subscriptions` rows (web PWA + Android APK).
 *  - WhatsApp  → `whatsapp_subscribers` rows via the post-commit dispatcher.
 *
 * Trigger points wired into the app:
 *  - `notifyAdminsOfNewScout`        → scout/register (admin = Beavon).
 *  - `notifyAdminsOfNewViewingBooking` → public viewing-bookings POST.
 *  - `notifyListingGoLive`           → bedsitter/1BR/2BR/commercial-shop
 *    listings going live, to opted-in scouts+tenants (FCM + WhatsApp).
 *  - `applyWhatsAppPromoOptOut`      → STOP / UNSUBSCRIBE webhook replies.
 */
import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { db } from "@/db";
import { pushSubscriptions, whatsappSubscribers, agencies } from "@/db/schema";
import { dispatchWhatsApp } from "@/lib/whatsapp-dispatch";
import { houseAlertSafeText } from "@/lib/marketplace/house-alerts";
import { deriveListingTags } from "@/lib/marketplace/unit-categories";
import {
  notificationSubscriberMatchesListing,
  notificationDeskSignature,
  normalizeSubscriberPhone,
  listingQualifiesForGoLiveAlert,
  DESK_PHONE,
  type NotificationPlatform,
  type NotificationRole,
} from "./preferences";
import { sendFcmToTokens } from "./fcm";
import { sanitizeNotificationCopy, notificationCopyViolations } from "./config";

const MAX_TOKENS_PER_ADMIN_BATCH = 500;
const MAX_TOKENS_PER_SUBSCRIBER_BATCH = 500;

export interface FcmBroadcastInput {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export interface FcmBroadcastResult {
  kind: "sent" | "failed" | "unconfigured" | "no_recipients";
  recipients: number;
  sentCount: number;
  invalidTokens: number;
  error?: string;
}

async function deleteInvalidTokens(tokens: readonly string[]): Promise<number> {
  const clean = tokens.filter(Boolean);
  if (!clean.length) return 0;
  try {
    await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.fcmToken, clean));
    return clean.length;
  } catch {
    return 0;
  }
}

async function fcmToRoles(
  roles: readonly NotificationRole[],
  input: FcmBroadcastInput,
  filter?: (row: { fcmToken: string; preferredAreas: string[]; promoOptIn: boolean; unitTypes: string[] }) => boolean
): Promise<FcmBroadcastResult> {
  try {
    const rows = await db
      .select({ fcmToken: pushSubscriptions.fcmToken, preferredAreas: pushSubscriptions.preferredAreas, promoOptIn: pushSubscriptions.promoOptIn })
      .from(pushSubscriptions)
      .where(inArray(pushSubscriptions.role, roles as NotificationRole[]))
      .limit(MAX_TOKENS_PER_ADMIN_BATCH);
    const tokens = (filter ? rows.map((row) => ({ ...row, unitTypes: [] as string[] })).filter(filter) : rows.map((row) => ({ ...row, unitTypes: [] as string[] })))
      .map((row) => row.fcmToken)
      .filter(Boolean);
    if (!tokens.length) return { kind: "no_recipients", recipients: 0, sentCount: 0, invalidTokens: 0 };
    const result = await sendFcmToTokens(tokens, input);
    if (result.invalidTokens.length) await deleteInvalidTokens(result.invalidTokens);
    return {
      kind: result.kind,
      recipients: tokens.length,
      sentCount: result.sentCount,
      invalidTokens: result.invalidTokens.length,
      error: result.error,
    };
  } catch (error) {
    return {
      kind: "failed",
      recipients: 0,
      sentCount: 0,
      invalidTokens: 0,
      error: error instanceof Error ? error.message : "FCM dispatch failed",
    };
  }
}

/** Fire-and-forget wrapper for post-commit trigger points. */
function safely(label: string, operation: () => Promise<unknown>): void {
  void (async () => {
    try {
      await operation();
    } catch (error) {
      console.error(`[notifications] ${label} deferred:`, error instanceof Error ? error.message : "unknown error");
    }
  })();
}

// ---------------------------------------------------------------------------
// Trigger 1 — admin (Beavon) push on new scout registrations
// ---------------------------------------------------------------------------

export async function notifyAdminsOfNewScout(scout: {
  fullName: string;
  phone?: string | null;
  agencyName?: string | null;
  areas?: readonly string[] | null;
}): Promise<FcmBroadcastResult> {
  const body = sanitizeNotificationCopy(
    [
      `New scout registration: ${houseAlertSafeText(scout.fullName)}`,
      scout.agencyName ? `(${houseAlertSafeText(scout.agencyName)})` : "",
      scout.phone ? `Tel ${scout.phone}` : "",
      scout.areas?.length ? `Areas: ${scout.areas.join(", ")}` : "",
      `Verify at /marketplace/admin. Desk ${DESK_PHONE}.`,
    ].filter(Boolean).join(" · ")
  );
  const result = await fcmToRoles(["admin"], {
    title: "New scout awaiting verification",
    body: body.slice(0, 300),
    url: "/marketplace/admin",
    tag: `scout-registration-${scout.phone ?? scout.fullName}`.slice(0, 64),
  });
  if (result.kind !== "no_recipients") console.log(`[notifications] scout-registration push: ${result.kind}`);
  return result;
}

// ---------------------------------------------------------------------------
// Trigger 2 — admin (Beavon) push on new viewing bookings
// ---------------------------------------------------------------------------

export async function notifyAdminsOfNewViewingBooking(booking: {
  id: string;
  listingCode: string;
  listingTitle: string;
  eldoretArea: string;
  clientName: string;
  clientPhone: string;
  preferredDayTime?: string | null;
  isBackup?: boolean;
}): Promise<FcmBroadcastResult> {
  const body = sanitizeNotificationCopy(
    [
      `${booking.listingCode} · ${booking.eldoretArea}`,
      `${houseAlertSafeText(booking.clientName)} (+${booking.clientPhone})`,
      booking.preferredDayTime ? `Preferred: ${booking.preferredDayTime}` : "",
      booking.isBackup ? "Backup viewing" : "",
      `Open /marketplace/admin. Desk ${DESK_PHONE}.`,
    ].filter(Boolean).join(" · ")
  );
  const result = await fcmToRoles(["admin"], {
    title: `New viewing booking${booking.isBackup ? " (backup)" : ""} — ${booking.eldoretArea}`,
    body: body.slice(0, 300),
    url: "/marketplace/admin",
    tag: `viewing-booking-${booking.id}`.slice(0, 64),
  });
  if (result.kind !== "no_recipients") console.log(`[notifications] viewing-booking push: ${result.kind}`);
  return result;
}

// ---------------------------------------------------------------------------
// Trigger 3 — opted-in scouts/tenants when a qualifying listing goes live
// ---------------------------------------------------------------------------

export interface ListingGoLiveInput {
  id: string;
  listingCode: string | null;
  title: string;
  eldoretArea: string;
  monthlyRentKes: number;
  unitType: string | null;
  unitCategory: string | null;
  listingTags: readonly string[];
}

/** Tags a go-live alert covers (single rooms never qualify). */
const GO_LIVE_TAGS: readonly string[] = ["BEDSITTER", "STUDIO", "1BR", "2BR", "3BR", "4BR", "5BR", "OWN_COMPOUND", "SHOP"];

export interface ListingGoLiveResult {
  push: FcmBroadcastResult;
  whatsapp: { targeted: number; dispatched: number; skippedOptOut: number };
}

/**
 * Fan-out a go-live alert to opted-in subscribers (role scout/tenant) whose
 * preferred area overlaps the listing's area and whose unit-type tags match.
 * WhatsApp recipients must have promo_opt_in = TRUE and no opted-out stamp.
 * Guardrails: copy is sanitized (never any Till number, payment credential or
 * viewing-fee mention) and always carries the official desk line.
 */
export async function notifyListingGoLive(listing: ListingGoLiveInput): Promise<ListingGoLiveResult> {
  const emptyResult: ListingGoLiveResult = {
    push: { kind: "no_recipients", recipients: 0, sentCount: 0, invalidTokens: 0 },
    whatsapp: { targeted: 0, dispatched: 0, skippedOptOut: 0 },
  };
  if (!listingQualifiesForGoLiveAlert(listing.listingTags)) return emptyResult;

  const tags = listing.listingTags.filter((tag) => GO_LIVE_TAGS.includes(tag));
  const listingUrl = `/houses?listing=${encodeURIComponent(listing.id)}`;

  // --- FCM to opted-in scouts + tenants matching the area + unit tags ---
  const push = await fcmToRoles(["scout", "tenant"], {
    title: `New listing in ${listing.eldoretArea} — KES ${listing.monthlyRentKes.toLocaleString("en-KE")}/mo`,
    body: sanitizeNotificationCopy(
      `${houseAlertSafeText(listing.title)} (${tags.join(", ")}). ${notificationDeskSignature()}`
    ).slice(0, 300),
    url: listingUrl,
    tag: `listing-golive-${listing.id}`.slice(0, 64),
  }, (row) => notificationSubscriberMatchesListing(row, tags, listing.eldoretArea));

  // --- WhatsApp to opted-in subscribers matching the same filters ---
  const whatsapp = { targeted: 0, dispatched: 0, skippedOptOut: 0 };
  try {
    const rows = await db
      .select({
        id: whatsappSubscribers.id,
        phone: whatsappSubscribers.phone,
        name: whatsappSubscribers.name,
        preferredAreas: whatsappSubscribers.preferredAreas,
        unitTypes: whatsappSubscribers.unitTypes,
      })
      .from(whatsappSubscribers)
      .where(and(
        eq(whatsappSubscribers.promoOptIn, true),
        isNull(whatsappSubscribers.optedOutAt)
      ))
      .limit(2000);
    const matched = rows.filter((row) =>
      notificationSubscriberMatchesListing(row, tags, listing.eldoretArea)
    );
    whatsapp.targeted = matched.length;
    const agencyId = await resolvePlatformAgencyId();
    for (const row of matched) {
      if (!agencyId) break;
      const body = sanitizeNotificationCopy(
        [
          `Ambua Nest Realty: new listing in ${listing.eldoretArea}.`,
          `${houseAlertSafeText(listing.title)} — KES ${listing.monthlyRentKes.toLocaleString("en-KE")}/month.`,
          `See it: https://www.ambuanestrealty.co.ke${listingUrl}`,
          notificationDeskSignature(),
        ].join(" ")
      );
      const outcome = await dispatchWhatsApp({
        agencyId,
        to: row.phone,
        body,
        idempotencyKey: `listing-golive:${listing.id}:${row.phone}`,
        relatedType: "notice",
      }).catch(() => null);
      if (outcome && (outcome.outcome === "sent" || outcome.outcome === "queued_quiet_hours")) {
        whatsapp.dispatched += 1;
      } else if (outcome?.outcome === "skipped_duplicate") {
        whatsapp.dispatched += 1;
      }
    }
  } catch (error) {
    console.error("[notifications] go-live WhatsApp fan-out deferred:", error instanceof Error ? error.message : "db error");
  }

  return { push, whatsapp };
}

/** The platform owner's agency id (falls back to "" when absent). */
export async function resolvePlatformAgencyId(): Promise<string> {
  const [row] = await db
    .select({ id: agencies.id })
    .from(agencies)
    .where(or(eq(agencies.isPlatformOwner, true), eq(agencies.isPrimary, true)))
    .limit(1);
  return row?.id ?? "";
}

// ---------------------------------------------------------------------------
// WhatsApp subscriber upsert + STOP / UNSUBSCRIBE handling
// ---------------------------------------------------------------------------

export interface UpsertWhatsAppSubscriberInput {
  phone: string;
  name?: string;
  role?: string;
  preferredAreas?: readonly string[];
  unitTypes?: readonly string[];
  promoOptIn?: boolean;
}

/** Upserts a subscriber keyed on the canonical 254… phone (unique index). */
export async function upsertWhatsAppSubscriber(
  input: UpsertWhatsAppSubscriberInput
): Promise<{ ok: boolean; phone: string; error?: string }> {
  const phone = normalizeSubscriberPhone(input.phone);
  if (!phone) return { ok: false, phone: "", error: "phone_invalid" };
  const now = new Date();
  const areas = [...(input.preferredAreas ?? [])];
  const types = [...(input.unitTypes ?? [])];
  try {
    await db
      .insert(whatsappSubscribers)
      .values({
        id: `wasub-${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        phone,
        name: (input.name ?? "").slice(0, 120),
        role: input.role ?? "tenant",
        preferredAreas: areas,
        unitTypes: types,
        promoOptIn: input.promoOptIn ?? false,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: whatsappSubscribers.phone,
        set: {
          name: (input.name ?? "").slice(0, 120),
          role: input.role ?? "tenant",
          preferredAreas: areas,
          unitTypes: types,
          promoOptIn: input.promoOptIn ?? false,
          updatedAt: now,
        },
      });
    return { ok: true, phone };
  } catch (error) {
    return { ok: false, phone, error: error instanceof Error ? error.message : "subscriber_upsert_failed" };
  }
}

export interface PromoOptOutResult {
  phone: string;
  optedOut: boolean;
}

/**
 * Immediately flips `promo_opt_in` off and stamps `opted_out_at` for the
 * canonical phone. Returns `optedOut: false` when no matching row exists
 * (a non-subscriber reply needs no state change).
 */
export async function applyWhatsAppPromoOptOut(rawPhone: string): Promise<PromoOptOutResult> {
  const phone = normalizeSubscriberPhone(rawPhone);
  if (!phone) return { phone: "", optedOut: false };
  const now = new Date();
  try {
    const updated = await db
      .update(whatsappSubscribers)
      .set({ promoOptIn: false, optedOutAt: now, updatedAt: now })
      .where(eq(whatsappSubscribers.phone, phone))
      .returning({ id: whatsappSubscribers.id });
    return { phone, optedOut: updated.length > 0 };
  } catch (error) {
    console.error("[notifications] promo opt-out deferred:", error instanceof Error ? error.message : "db error");
    return { phone, optedOut: false };
  }
}

/** Re-subscribes (UNSTOP / START) only when the subscriber row exists. */
export async function applyWhatsAppPromoOptIn(rawPhone: string): Promise<PromoOptOutResult> {
  const phone = normalizeSubscriberPhone(rawPhone);
  if (!phone) return { phone: "", optedOut: false };
  const now = new Date();
  try {
    const updated = await db
      .update(whatsappSubscribers)
      .set({ promoOptIn: true, optedOutAt: null, updatedAt: now })
      .where(and(eq(whatsappSubscribers.phone, phone), ne(whatsappSubscribers.role, "")))
      .returning({ id: whatsappSubscribers.id });
    return { phone, optedOut: updated.length > 0 };
  } catch {
    return { phone, optedOut: false };
  }
}

// ---------------------------------------------------------------------------
// Push subscription upsert (web PWA + Android APK registration route)
// ---------------------------------------------------------------------------

export interface UpsertPushSubscriptionInput {
  userId: string;
  role: NotificationRole;
  fcmToken: string;
  platform: NotificationPlatform | "";
  preferredAreas?: readonly string[];
  promoOptIn?: boolean;
}

export async function upsertPushSubscription(
  input: UpsertPushSubscriptionInput
): Promise<{ ok: boolean; error?: string }> {
  if (!input.fcmToken) return { ok: false, error: "fcm_token_required" };
  const now = new Date();
  const areas = [...(input.preferredAreas ?? [])];
  try {
    await db
      .insert(pushSubscriptions)
      .values({
        id: `push-${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        userId: input.userId,
        role: input.role,
        fcmToken: input.fcmToken,
        platform: input.platform || "web",
        preferredAreas: areas,
        promoOptIn: input.promoOptIn ?? false,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: pushSubscriptions.fcmToken,
        set: {
          userId: input.userId,
          role: input.role,
          platform: input.platform || "web",
          preferredAreas: areas,
          promoOptIn: input.promoOptIn ?? false,
          updatedAt: now,
        },
      });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "push_upsert_failed" };
  }
}

export async function deletePushSubscription(fcmToken: string): Promise<number> {
  try {
    const removed = await db
      .delete(pushSubscriptions)
      .where(eq(pushSubscriptions.fcmToken, fcmToken))
      .returning({ id: pushSubscriptions.id });
    return removed.length;
  } catch {
    return 0;
  }
}

export interface ListingGoLiveRow {
  id: string;
  listingCode: string | null;
  title: string;
  description?: string | null;
  eldoretArea: string;
  monthlyRentKes: number;
  unitType: string | null;
  unitCategory: string | null;
}

/**
 * Fire-and-forget go-live fan-out for the listing routes: derives the unit
 * tags (single rooms can never derive an alertable tag) and detaches the
 * notification work so the HTTP response is never delayed.
 */
export function notifyListingGoLiveFromRow(row: ListingGoLiveRow): void {
  void (async () => {
    try {
      const listingTags = deriveListingTags({
        title: row.title,
        description: row.description,
        unitType: row.unitType,
        unitCategory: row.unitCategory,
      });
      await notifyListingGoLive({
        id: row.id,
        listingCode: row.listingCode,
        title: row.title,
        eldoretArea: row.eldoretArea,
        monthlyRentKes: Number(row.monthlyRentKes),
        unitType: row.unitType,
        unitCategory: row.unitCategory,
        listingTags,
      });
    } catch (error) {
      console.error("[notifications] go-live fan-out deferred:", error instanceof Error ? error.message : "unknown error");
    }
  })();
}

export { MAX_TOKENS_PER_ADMIN_BATCH, MAX_TOKENS_PER_SUBSCRIBER_BATCH, notificationCopyViolations };
