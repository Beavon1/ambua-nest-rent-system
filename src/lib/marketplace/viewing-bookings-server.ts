/**
 * "Book Viewing" bookings — PostgreSQL data access + instant alerts (server only).
 *
 * The public sheet POSTs here; the row is committed first, then the assigned
 * scout/agent gets an instant Web Push alert (plus a WhatsApp/SMS hook when
 * one is configured). When the scout has no active push subscription the
 * alert falls back to the primary admin agent's subscriptions so a lead is
 * never silently dropped. Notification failures never roll back a booking.
 *
 * The "Booked for Viewing" flag is derived, never stored on the listing:
 * a listing is flagged while any `pending`/`confirmed` booking exists whose
 * `expiresAt` (created + 48h) is still in the future. Backup inquiries from
 * other phones queue behind the primary hold and are promoted when it is
 * cancelled/expired, so secondary leads survive a no-show.
 */
import crypto from "crypto";
import webpush from "web-push";
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  agentPushSubscriptions,
  marketplaceAgents,
  propertyListings,
  viewingBookings,
  type ViewingBookingRow,
} from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { validateOutboundUrl } from "@/lib/platform-billing-security";
import { PRIMARY_AGENT_ID } from "./constants";
import { serverPhoneHmac } from "./phone-hmac";
import {
  classifyViewingBooking,
  isSingleRoomListing,
  normalizeViewingPhone,
  viewingBookingAlertText,
  viewingBookingExpiresAt,
  viewingBookingPushPayload,
  VIEWING_BOOKING_ACTIVE_STATUSES,
  VIEWING_BOOKING_DESK_PHONE,
  type NormalizedViewingBookingInput,
  type ViewingBookingStatus,
} from "./viewing-bookings";
import {
  houseAlertFailureAllowsFallback,
  houseAlertVapidConfig,
  type HouseAlertProviderResult,
} from "./house-alert-delivery";
import { notifyAdminsOfNewViewingBooking } from "@/lib/notifications/dispatch";

function newBookingId(): string {
  return `vbkg_${crypto.randomBytes(10).toString("hex")}`;
}

function isUniqueViolation(error: unknown): boolean {
  const err = error as { code?: string; cause?: { code?: string } } | null;
  return err?.code === "23505" || err?.cause?.code === "23505";
}

const ACTIVE = [...VIEWING_BOOKING_ACTIVE_STATUSES];

// ---------------------------------------------------------------------------
// Derived public flag
// ---------------------------------------------------------------------------

export interface ViewingFlag {
  booked: boolean;
  /** ISO timestamp the current primary hold expires (48h after booking). */
  bookedUntil: string | null;
  backupCount: number;
  activeCount: number;
}

/** Active (pending/confirmed, unexpired) booking flags for a set of listings. */
export async function getActiveViewingFlags(listingIds: readonly string[]): Promise<Map<string, ViewingFlag>> {
  const flags = new Map<string, ViewingFlag>();
  const ids = [...new Set(listingIds.filter(Boolean))];
  if (!ids.length) return flags;
  const now = new Date();
  const rows = await db
    .select({ listingId: viewingBookings.listingId, expiresAt: viewingBookings.expiresAt })
    .from(viewingBookings)
    .where(and(inArray(viewingBookings.listingId, ids), inArray(viewingBookings.status, ACTIVE), gt(viewingBookings.expiresAt, now)))
    .orderBy(asc(viewingBookings.createdAt));
  for (const row of rows) {
    const existing = flags.get(row.listingId);
    if (existing) {
      existing.activeCount += 1;
      existing.backupCount = existing.activeCount - 1;
    } else {
      flags.set(row.listingId, {
        booked: true,
        bookedUntil: row.expiresAt.toISOString(),
        backupCount: 0,
        activeCount: 1,
      });
    }
  }
  return flags;
}

// ---------------------------------------------------------------------------
// Expiry sweep + backup promotion
// ---------------------------------------------------------------------------

/**
 * Marks stale pending/confirmed bookings `expired` and promotes the next
 * backup on each affected listing. Runs lazily on the booking read/create
 * paths (the derived flag already ignores stale rows) and from the cron
 * route, so the 48-hour rule holds even between sweeps.
 */
export async function expireStaleViewingBookings(
  scope: { listingId?: string; agentId?: string } = {},
  now: Date = new Date()
): Promise<number> {
  const conditions = [inArray(viewingBookings.status, ACTIVE), lte(viewingBookings.expiresAt, now)];
  if (scope.listingId) conditions.push(eq(viewingBookings.listingId, scope.listingId));
  if (scope.agentId) conditions.push(eq(viewingBookings.agentId, scope.agentId));
  const expired = await db
    .update(viewingBookings)
    .set({ status: "expired", updatedAt: now })
    .where(and(...conditions))
    .returning({ id: viewingBookings.id, listingId: viewingBookings.listingId });
  for (const listingId of new Set(expired.map((row) => row.listingId))) {
    await promoteNextViewingBackup(listingId, now).catch(() => undefined);
  }
  return expired.length;
}

/** Promotes the oldest active backup to primary when no primary hold remains. */
export async function promoteNextViewingBackup(listingId: string, now: Date = new Date()): Promise<string | null> {
  const active = await db
    .select({ id: viewingBookings.id, isBackup: viewingBookings.isBackup })
    .from(viewingBookings)
    .where(and(eq(viewingBookings.listingId, listingId), inArray(viewingBookings.status, ACTIVE), gt(viewingBookings.expiresAt, now)))
    .orderBy(asc(viewingBookings.createdAt));
  if (!active.length) return null;
  const primary = active.find((row) => !row.isBackup);
  if (primary) return primary.id;
  const [next] = active;
  await db
    .update(viewingBookings)
    .set({ isBackup: false, updatedAt: now })
    .where(eq(viewingBookings.id, next.id));
  return next.id;
}

// ---------------------------------------------------------------------------
// Create (public booking endpoint)
// ---------------------------------------------------------------------------

export type CreateViewingBookingResult =
  | { ok: true; booking: ViewingBookingRow; isBackup: boolean }
  | { ok: false; status: number; code: string; error: string };

interface ListingContext {
  listingId: string;
  listingCode: string;
  title: string;
  eldoretArea: string;
  monthlyRentKes: number;
  agentId: string;
  agentName: string;
  agencyId: string;
  scoutPhone: string;
  scoutWhatsAppPhone: string;
}

/**
 * Books a viewing on a live, public, available listing for a verified agent.
 * Duplicate active bookings from the same phone on the same listing are
 * rejected (409); a different phone books as a backup inquiry while the
 * primary hold is active. Single rooms are never bookable.
 */
export async function createViewingBooking(
  input: NormalizedViewingBookingInput & { listingCode: string },
  meta: { ip?: string; userAgent?: string } = {}
): Promise<CreateViewingBookingResult> {
  const listingCode = input.listingCode.trim().toUpperCase();
  const clientPhone = normalizeViewingPhone(input.clientPhone);
  if (!clientPhone) {
    return { ok: false, status: 400, code: "PHONE_INVALID", error: "Enter a valid Kenyan phone number starting 07… or 01… (e.g. 0712 345 678)." };
  }

  let lastUniqueError: unknown = null;
  // One retry covers the race where two clients book the primary hold at the
  // same instant: the partial unique index picks a winner and the loser
  // re-classifies as a backup on the second pass.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const outcome = await db.transaction(async (tx) => {
        const now = new Date();
        const [listingRow] = await tx
          .select({
            listing: propertyListings,
            agentName: marketplaceAgents.fullName,
            agencyId: marketplaceAgents.agencyId,
            scoutPhone: marketplaceAgents.phone,
            scoutWhatsAppPhone: marketplaceAgents.whatsappPhone,
          })
          .from(propertyListings)
          .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
          .where(and(
            eq(propertyListings.listingCode, listingCode),
            eq(propertyListings.moderationStatus, "live"),
            eq(marketplaceAgents.verificationStatus, "verified"),
            sql`${propertyListings.auditStatus} <> 'blocked'`,
            sql`COALESCE(NULLIF(${propertyListings.visibilityScope}, ''), 'PUBLIC') = 'PUBLIC'`
          ))
          .limit(1);
        if (!listingRow) {
          return { ok: false, status: 404, code: "LISTING_NOT_FOUND", error: "This listing is no longer available. Call the Ambua Nest desk on " + VIEWING_BOOKING_DESK_PHONE + "." } as const;
        }
        const { listing } = listingRow;
        if (isSingleRoomListing(listing.unitType, listing.unitCategory)) {
          return { ok: false, status: 400, code: "UNIT_TYPE_NOT_ALLOWED", error: "Single rooms are not listed on Ambua Nest Realty. Choose a bedsitter, 1–5 bedroom, own compound or commercial shop." } as const;
        }
        if (listing.availabilityStatus !== "available") {
          return { ok: false, status: 409, code: "LISTING_NOT_AVAILABLE", error: "This unit is no longer available to book. Call the Ambua Nest desk on " + VIEWING_BOOKING_DESK_PHONE + " for similar units." } as const;
        }

        // Expire stale holds for this listing first so classification and the
        // duplicate check only ever see live rows.
        await tx
          .update(viewingBookings)
          .set({ status: "expired", updatedAt: now })
          .where(and(eq(viewingBookings.listingId, listing.id), inArray(viewingBookings.status, ACTIVE), lte(viewingBookings.expiresAt, now)));

        const [duplicate] = await tx
          .select({ id: viewingBookings.id })
          .from(viewingBookings)
          .where(and(
            eq(viewingBookings.listingId, listing.id),
            eq(viewingBookings.clientPhone, clientPhone),
            inArray(viewingBookings.status, ACTIVE),
            gt(viewingBookings.expiresAt, now)
          ))
          .limit(1);
        if (duplicate) {
          return { ok: false, status: 409, code: "DUPLICATE_BOOKING", error: "You already have an active viewing booking for this listing. The scout will call you — or call the desk on " + VIEWING_BOOKING_DESK_PHONE + "." } as const;
        }

        const activeRows = await tx
          .select({ id: viewingBookings.id })
          .from(viewingBookings)
          .where(and(
            eq(viewingBookings.listingId, listing.id),
            inArray(viewingBookings.status, ACTIVE),
            gt(viewingBookings.expiresAt, now)
          ))
          .orderBy(asc(viewingBookings.createdAt));
        const { isBackup } = classifyViewingBooking(activeRows.length);

        const [booking] = await tx
          .insert(viewingBookings)
          .values({
            id: newBookingId(),
            listingId: listing.id,
            listingCode: listing.listingCode,
            agentId: listing.agentId,
            agencyId: listingRow.agencyId,
            clientName: input.clientName,
            clientPhone,
            phoneHmac: serverPhoneHmac(clientPhone),
            preferredDayTime: input.preferredDayTime,
            isBackup,
            status: "pending",
            expiresAt: viewingBookingExpiresAt(now),
          })
          .returning();
        const context: ListingContext = {
          listingId: listing.id,
          listingCode: listing.listingCode,
          title: listing.title,
          eldoretArea: listing.eldoretArea,
          monthlyRentKes: listing.monthlyRentKes,
          agentId: listing.agentId,
          agentName: listingRow.agentName,
          agencyId: listingRow.agencyId,
          scoutPhone: listingRow.scoutPhone,
          scoutWhatsAppPhone: listingRow.scoutWhatsAppPhone || listingRow.scoutPhone,
        };
        return { ok: true, booking, isBackup, context } as const;
      });

      if (!outcome.ok) return outcome;

      // The booking is committed; alerts are best-effort and must never fail it.
      await notifyViewingBooking(outcome.booking, outcome.context).catch(() => undefined);
      try {
        await writeAuditLog({
          agencyId: outcome.context.agencyId,
          actorRole: "public",
          actorName: "Viewing booking (public web)",
          actorPortal: "public",
          action: "viewing_booking.create",
          entityType: "viewing_booking",
          entityId: outcome.booking.id,
          summary: `${outcome.context.listingCode} (${outcome.context.eldoretArea})${outcome.isBackup ? " backup" : ""} — ${input.clientName}`,
          after: { listingCode: outcome.context.listingCode, isBackup: outcome.isBackup, preferredDayTime: input.preferredDayTime, expiresAt: outcome.booking.expiresAt.toISOString() },
          ip: meta.ip ?? "",
          userAgent: meta.userAgent ?? "",
        });
      } catch (auditError) {
        console.error("viewing_booking.create audit failed", auditError);
      }
      return { ok: true, booking: outcome.booking, isBackup: outcome.isBackup };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      lastUniqueError = error;
      // fall through to the single retry (re-classify as backup / duplicate)
    }
  }
  void lastUniqueError;
  return { ok: false, status: 409, code: "DUPLICATE_BOOKING", error: "That viewing was just booked. The scout will call you to confirm — or call the desk on " + VIEWING_BOOKING_DESK_PHONE + "." };
}

// ---------------------------------------------------------------------------
// Portal reads + status controls
// ---------------------------------------------------------------------------

export interface ViewingBookingDto {
  id: string;
  listingId: string;
  listingCode: string;
  listingTitle: string;
  eldoretArea: string;
  monthlyRentKes: number;
  agentId: string;
  agentName: string;
  clientName: string;
  clientPhone: string;
  preferredDayTime: string;
  isBackup: boolean;
  status: string;
  expiresAt: string;
  createdAt: string;
  notificationStatus: string;
}

function toDto(row: {
  booking: ViewingBookingRow;
  listingTitle: string;
  eldoretArea: string;
  monthlyRentKes: number;
  agentName: string;
}): ViewingBookingDto {
  const { booking } = row;
  return {
    id: booking.id,
    listingId: booking.listingId,
    listingCode: booking.listingCode,
    listingTitle: row.listingTitle,
    eldoretArea: row.eldoretArea,
    monthlyRentKes: row.monthlyRentKes,
    agentId: booking.agentId,
    agentName: row.agentName,
    clientName: booking.clientName,
    clientPhone: booking.clientPhone,
    preferredDayTime: booking.preferredDayTime,
    isBackup: booking.isBackup,
    status: booking.status,
    expiresAt: booking.expiresAt.toISOString(),
    createdAt: booking.createdAt.toISOString(),
    notificationStatus: booking.notificationStatus,
  };
}

export async function getViewingBookingById(id: string): Promise<ViewingBookingRow | null> {
  const [row] = await db.select().from(viewingBookings).where(eq(viewingBookings.id, id)).limit(1);
  return row ?? null;
}

/** Scout-scoped (`agentId` set) or admin-wide booking list, newest first. */
export async function listViewingBookings(input: {
  agentId?: string;
  scope?: "active" | "all";
  limit?: number;
}): Promise<ViewingBookingDto[]> {
  const scope = input.scope === "all" ? "all" : "active";
  await expireStaleViewingBookings(input.agentId ? { agentId: input.agentId } : {}).catch(() => undefined);
  const now = new Date();
  const conditions = [];
  if (input.agentId) conditions.push(eq(viewingBookings.agentId, input.agentId));
  if (scope === "active") {
    conditions.push(inArray(viewingBookings.status, ACTIVE), gt(viewingBookings.expiresAt, now));
  }
  const rows = await db
    .select({
      booking: viewingBookings,
      listingTitle: propertyListings.title,
      eldoretArea: propertyListings.eldoretArea,
      monthlyRentKes: propertyListings.monthlyRentKes,
      agentName: marketplaceAgents.fullName,
    })
    .from(viewingBookings)
    .innerJoin(propertyListings, eq(propertyListings.id, viewingBookings.listingId))
    .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, viewingBookings.agentId))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(viewingBookings.createdAt))
    .limit(Math.min(200, Math.max(1, input.limit ?? 100)));
  return rows.map(toDto);
}

/**
 * Portal status control. `cancelled` (the 1-tap "Reset Listing") and
 * `expired` promote the next backup; `viewed` completes the hold and clears
 * the flag. Backup rows stay visible in the portal either way.
 */
export async function setViewingBookingStatus(
  id: string,
  status: "confirmed" | "viewed" | "cancelled" | "expired"
): Promise<ViewingBookingRow | null> {
  const existing = await getViewingBookingById(id);
  if (!existing) return null;
  if (existing.status === status) return existing;
  const now = new Date();
  const [updated] = await db
    .update(viewingBookings)
    .set({ status, updatedAt: now })
    .where(eq(viewingBookings.id, id))
    .returning();
  if (status === "cancelled" || status === "expired") {
    await promoteNextViewingBackup(existing.listingId, now).catch(() => undefined);
  }
  return updated ?? null;
}

// ---------------------------------------------------------------------------
// Instant alerts: Web Push (scout → admin fallback) + WhatsApp/SMS hook
// ---------------------------------------------------------------------------

interface PushSubscriptionLike {
  endpointHash: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export async function listActiveAgentPushSubscriptions(agentIds: readonly string[]): Promise<PushSubscriptionLike[]> {
  const ids = [...new Set(agentIds.filter(Boolean))];
  if (!ids.length) return [];
  return db
    .select({
      endpointHash: agentPushSubscriptions.endpointHash,
      endpoint: agentPushSubscriptions.endpoint,
      p256dh: agentPushSubscriptions.p256dh,
      auth: agentPushSubscriptions.auth,
    })
    .from(agentPushSubscriptions)
    .where(and(inArray(agentPushSubscriptions.agentId, ids), isNull(agentPushSubscriptions.disabledAt)))
    .orderBy(asc(agentPushSubscriptions.createdAt))
    .limit(20);
}

async function disablePushSubscription(endpointHash: string): Promise<void> {
  await db
    .update(agentPushSubscriptions)
    .set({ disabledAt: new Date(), updatedAt: new Date() })
    .where(eq(agentPushSubscriptions.endpointHash, endpointHash));
}

async function sendViewingPush(
  subscription: PushSubscriptionLike,
  payload: ReturnType<typeof viewingBookingPushPayload>,
  bookingId: string
): Promise<HouseAlertProviderResult> {
  const vapid = houseAlertVapidConfig();
  if (!vapid.configured) return { kind: "unconfigured", error: "Web Push VAPID keys not configured" };
  try {
    const response = await webpush.sendNotification(
      { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
      JSON.stringify(payload),
      {
        vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        TTL: 3600,
        urgency: "normal",
        timeout: 12_000,
        topic: crypto.createHash("sha256").update(bookingId).digest("base64url").slice(0, 32),
      }
    );
    return { kind: "sent", status: response.statusCode };
  } catch (error) {
    const status = (error as { statusCode?: number })?.statusCode ?? 0;
    return { kind: "failed", status, error: status ? `Provider HTTP ${status}` : "Web Push request failed" };
  }
}

async function pushToAgents(
  agentIds: readonly string[],
  payload: ReturnType<typeof viewingBookingPushPayload>,
  bookingId: string
): Promise<HouseAlertProviderResult> {
  const subscriptions = await listActiveAgentPushSubscriptions(agentIds);
  if (!subscriptions.length) return { kind: "unconfigured", error: "No active push subscription" };
  // Same first-available semantics as tenant house alerts: one browser
  // receives the push; dead endpoints (404/410) are disabled and the next
  // browser is tried, while definitive provider failures stop immediately.
  let failure: HouseAlertProviderResult | null = null;
  for (const subscription of subscriptions) {
    const result = await sendViewingPush(subscription, payload, bookingId);
    if (result.kind === "sent") return result;
    if (result.status === 404 || result.status === 410) {
      await disablePushSubscription(subscription.endpointHash).catch(() => undefined);
      continue;
    }
    if (result.kind === "unconfigured") continue;
    if (!houseAlertFailureAllowsFallback(result)) return result;
    failure ??= result;
  }
  return failure ?? { kind: "unconfigured", error: "No active browser subscription" };
}

function viewingHookConfig(channel: "whatsapp" | "sms", env: NodeJS.ProcessEnv = process.env) {
  if (channel === "whatsapp") {
    return {
      url: env.VIEWING_BOOKING_WHATSAPP_WEBHOOK_URL?.trim() || env.HOUSE_ALERT_WHATSAPP_WEBHOOK_URL?.trim() || "",
      token: env.VIEWING_BOOKING_WHATSAPP_WEBHOOK_TOKEN?.trim() || env.HOUSE_ALERT_WHATSAPP_WEBHOOK_TOKEN?.trim() || "",
    };
  }
  const dedicated =
    env.VIEWING_BOOKING_SMS_WEBHOOK_URL?.trim() || env.HOUSE_ALERT_SMS_WEBHOOK_URL?.trim() || env.HOUSE_ALERT_SMS_GATEWAY_URL?.trim() || "";
  if (dedicated) {
    return {
      url: dedicated,
      token: env.VIEWING_BOOKING_SMS_WEBHOOK_TOKEN?.trim() || env.HOUSE_ALERT_SMS_WEBHOOK_TOKEN?.trim() || env.HOUSE_ALERT_SMS_GATEWAY_TOKEN?.trim() || "",
    };
  }
  if (env.SMS_GATEWAY_URL?.trim()) return { url: env.SMS_GATEWAY_URL.trim(), token: env.SMS_GATEWAY_TOKEN?.trim() || "" };
  if (env.SCOUT_SMS_GATEWAY_URL?.trim()) return { url: env.SCOUT_SMS_GATEWAY_URL.trim(), token: env.SCOUT_SMS_GATEWAY_TOKEN?.trim() || "" };
  return { url: env.BILLING_REMINDER_SMS_URL?.trim() || "", token: env.BILLING_REMINDER_SMS_TOKEN?.trim() || "" };
}

async function sendViewingHook(
  channel: "whatsapp" | "sms",
  toCanonical: string,
  message: string,
  booking: ViewingBookingRow,
  listing: ListingContext,
  fetchImpl: typeof fetch = fetch
): Promise<HouseAlertProviderResult> {
  const hook = viewingHookConfig(channel);
  if (!hook.url) return { kind: "unconfigured", error: "No outbound hook configured" };
  const extra = [process.env.MPESA_ALLOWED_OUTBOUND_HOSTS, process.env.HOUSE_ALERT_WEBHOOK_ALLOWED_HOSTS].filter(Boolean).join(",");
  const allowed = validateOutboundUrl(hook.url, { ...process.env, MPESA_ALLOWED_OUTBOUND_HOSTS: extra });
  if (!allowed.ok) return { kind: "failed", error: `Webhook URL rejected: ${allowed.reason}` };
  try {
    const response = await fetchImpl(hook.url, {
      method: "POST",
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `viewing-booking:${booking.id}`,
        ...(hook.token ? { Authorization: `Bearer ${hook.token}` } : {}),
      },
      body: JSON.stringify({
        event: "viewing_booking",
        idempotencyKey: `viewing-booking:${booking.id}`,
        channel,
        to: `+${toCanonical}`,
        message,
        bookingId: booking.id,
        listingId: listing.listingId,
        listingCode: listing.listingCode,
        title: listing.title,
        area: listing.eldoretArea,
        rentKes: listing.monthlyRentKes,
        clientName: booking.clientName,
        clientPhone: `+${booking.clientPhone}`,
        preferredDayTime: booking.preferredDayTime,
        isBackup: booking.isBackup,
        deskPhone: VIEWING_BOOKING_DESK_PHONE,
      }),
    });
    if (!response.ok) return { kind: "failed", status: response.status, error: `Provider HTTP ${response.status}` };
    return { kind: "sent", status: response.status };
  } catch {
    return { kind: "failed", error: "Webhook request failed" };
  }
}

/**
 * Instant scout alert with admin fallback. Safe to call after the booking is
 * committed: every failure path is recorded on the booking row instead of
 * throwing, so the public client always gets its confirmation.
 */
export async function notifyViewingBooking(booking: ViewingBookingRow, listing: ListingContext): Promise<void> {
  const listingRef = {
    listingCode: listing.listingCode,
    title: listing.title,
    eldoretArea: listing.eldoretArea,
    monthlyRentKes: listing.monthlyRentKes,
  };
  const bookingRef = {
    id: booking.id,
    listingCode: booking.listingCode,
    clientName: booking.clientName,
    clientPhone: booking.clientPhone,
    preferredDayTime: booking.preferredDayTime,
    isBackup: booking.isBackup,
  };
  const channels: string[] = [];
  let status = "pending";
  let lastError = "";

  try {
    // 1) Web Push to the assigned scout/agent.
    const scoutPayload = viewingBookingPushPayload({ listing: listingRef, booking: bookingRef, toScout: true });
    let push = await pushToAgents([listing.agentId], scoutPayload, booking.id);
    let pushedToScout = push.kind === "sent";
    let fallbackAgentIds: string[] = [];
    let fallbackPhone = "";

    // 2) No live scout subscription → copy the primary admin agent instead.
    if (!pushedToScout) {
      const admins = await db
        .select({ id: marketplaceAgents.id, phone: marketplaceAgents.phone })
        .from(marketplaceAgents)
        .where(and(
          eq(marketplaceAgents.agencyId, listing.agencyId),
          or(eq(marketplaceAgents.id, PRIMARY_AGENT_ID), eq(marketplaceAgents.accountType, "admin"))
        ))
        .limit(10);
      fallbackAgentIds = admins.map((row) => row.id).filter((id) => id !== listing.agentId);
      fallbackPhone = normalizeViewingPhone(admins[0]?.phone ?? "") || admins[0]?.phone?.replace(/\D/g, "") || "";
      if (fallbackAgentIds.length) {
        const adminPayload = viewingBookingPushPayload({ listing: listingRef, booking: bookingRef, toScout: false });
        const adminPush = await pushToAgents(fallbackAgentIds, adminPayload, booking.id);
        if (adminPush.kind === "sent") {
          status = "sent_admin_fallback";
          channels.push("web_push_admin");
          push = adminPush;
        } else if (push.kind === "unconfigured" && adminPush.kind === "unconfigured") {
          push = adminPush;
        }
      }
    }
    if (pushedToScout) {
      status = "sent_scout";
      channels.push("web_push_scout");
    } else if (push.kind === "unconfigured") {
      lastError = push.error ?? "No active push subscription";
      status = status === "pending" ? "no_push_subscription" : status;
    } else if (push.error) {
      lastError = push.error;
    }

    // 3) WhatsApp/SMS hook when configured (scout first; admin copy on fallback).
    const scoutMessage = viewingBookingAlertText(listingRef, bookingRef, "/scout");
    const scoutCanonical = normalizeViewingPhone(listing.scoutWhatsAppPhone) || normalizeViewingPhone(listing.scoutPhone);
    const hookTargets: Array<{ channel: "whatsapp" | "sms"; to: string; message: string }> = [];
    for (const channel of ["whatsapp", "sms"] as const) {
      if (viewingHookConfig(channel).url && scoutCanonical) hookTargets.push({ channel, to: scoutCanonical, message: scoutMessage });
    }
    if (status === "sent_admin_fallback" && fallbackPhone) {
      const adminMessage = viewingBookingAlertText(listingRef, bookingRef, "/marketplace/admin");
      for (const channel of ["whatsapp", "sms"] as const) {
        if (viewingHookConfig(channel).url) hookTargets.push({ channel, to: fallbackPhone, message: adminMessage });
      }
    }
    let hookSent = false;
    for (const target of hookTargets) {
      const result = await sendViewingHook(target.channel, target.to, target.message, booking, listing);
      if (result.kind === "sent") {
        hookSent = true;
        channels.push(`${target.channel}_hook`);
      } else if (result.error) {
        lastError = result.error;
      }
    }
    if (hookSent && status !== "sent_admin_fallback") status = "hook_sent";
    if (status === "pending") status = push.kind === "failed" ? "failed" : "unconfigured";
    if (status === "no_push_subscription" && hookSent) status = "hook_sent";

    // FCM push to the platform admins (Beavon) — always, independent of the
    // scout push result, so a missed scout subscription still alerts the desk.
    // Best-effort: a failure only appends to the booking's error field.
    try {
      const fcm = await notifyAdminsOfNewViewingBooking({
        id: booking.id,
        listingCode: listing.listingCode,
        listingTitle: listing.title,
        eldoretArea: listing.eldoretArea,
        clientName: booking.clientName,
        clientPhone: booking.clientPhone,
        preferredDayTime: booking.preferredDayTime,
        isBackup: booking.isBackup,
      });
      if (fcm.kind === "sent") channels.push("fcm_admin");
      else if (fcm.error) lastError = lastError ? `${lastError}; ${fcm.error}` : fcm.error;
    } catch (fcmError) {
      lastError = lastError ? lastError : fcmError instanceof Error ? fcmError.message.slice(0, 200) : "";
    }

    await db
      .update(viewingBookings)
      .set({
        notificationStatus: status,
        notificationChannel: channels.join(","),
        notifiedAt: channels.length ? new Date() : null,
        notificationError: lastError.slice(0, 300),
        updatedAt: new Date(),
      })
      .where(eq(viewingBookings.id, booking.id));
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : "notification_failed";
    await db
      .update(viewingBookings)
      .set({ notificationStatus: "failed", notificationError: message, updatedAt: new Date() })
      .where(eq(viewingBookings.id, booking.id))
      .catch(() => undefined);
  }
}
