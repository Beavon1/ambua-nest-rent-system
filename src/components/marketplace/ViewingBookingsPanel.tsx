"use client";

/**
 * "Viewing Bookings" portal section — shared by the Scout Portal (/scout)
 * and the marketplace Admin Portal (/marketplace/admin).
 *
 * Each booking shows the listing, the client contact with one-tap Call
 * (`tel:`) and a pre-filled WhatsApp follow-up, and the status controls:
 * Confirmed, Viewed, and Cancelled - Reset Listing (which clears the public
 * "Booked for Viewing" flag immediately and promotes the next backup).
 * Scouts also get the one-tap Web Push opt-in that powers the instant
 * new-booking alert (with the admin fallback when a scout has no browser
 * subscription).
 */
import React, { useCallback, useEffect, useState } from "react";
import { Bell, BellOff, CalendarClock, MessageCircle, Phone, RotateCcw, RefreshCw } from "lucide-react";
import { api, card, errorText, Pill, primaryButton, quietButton } from "@/components/ui-kit";
import {
  VIEWING_BOOKING_STATUS_LABELS,
  buildViewingFollowUpMessage,
  buildViewingWhatsAppUrl,
  viewingBookingHoursLeft,
  viewingTelHref,
  type ViewingBookingStatus,
} from "@/lib/marketplace/viewing-bookings";
import type { ViewingBookingDto } from "@/lib/marketplace/viewing-bookings-server";

interface ListResponse {
  bookings: ViewingBookingDto[];
}

interface PushInfoResponse {
  configured: boolean;
  vapidPublicKey: string;
  subscriptions: number;
}

function vapidKeyBytes(key: string): Uint8Array {
  const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (key.length % 4)) % 4));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function fmt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" });
}

function statusPillTone(status: string): "good" | "warn" | "bad" | "neutral" {
  if (status === "confirmed") return "good";
  if (status === "pending") return "warn";
  if (status === "cancelled" || status === "expired") return "neutral";
  return "good";
}

export function ViewingBookingsPanel({
  mode,
  onCountChange,
}: {
  mode: "scout" | "admin";
  onCountChange?: (activeCount: number) => void;
}) {
  const [bookings, setBookings] = useState<ViewingBookingDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [pushInfo, setPushInfo] = useState<PushInfoResponse | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushNotice, setPushNotice] = useState("");

  const listUrl = mode === "admin" ? "/api/marketplace/admin/viewing-bookings?scope=all" : "/api/scout/viewing-bookings?scope=all";
  const patchUrl = (id: string) => (mode === "admin" ? `/api/marketplace/admin/viewing-bookings/${id}` : `/api/scout/viewing-bookings/${id}`);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [list, push] = await Promise.all([
        api<ListResponse>(listUrl),
        api<PushInfoResponse>("/api/scout/push-subscriptions").catch(() => null),
      ]);
      setBookings(list.bookings ?? []);
      if (push) setPushInfo(push);
      setError("");
      const active = (list.bookings ?? []).filter((b) => b.status === "pending" || b.status === "confirmed").length;
      onCountChange?.(active);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [listUrl, onCountChange]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial portal load
    void refresh();
  }, [refresh]);

  const visible = bookings.filter((booking) =>
    showAll ? true : booking.status === "pending" || booking.status === "confirmed"
  );
  const activeCount = bookings.filter((b) => b.status === "pending" || b.status === "confirmed").length;

  async function setStatus(booking: ViewingBookingDto, status: "confirmed" | "viewed" | "cancelled") {
    if (status === "cancelled" && !window.confirm(`Cancel this viewing and reset ${booking.listingCode}? The listing flag clears now and the next backup inquiry moves up.`)) return;
    setBusyId(booking.id);
    setError("");
    try {
      await api(patchUrl(booking.id), { method: "PATCH", body: JSON.stringify({ status }) });
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId("");
    }
  }

  async function enablePush() {
    setPushBusy(true);
    setPushNotice("");
    try {
      if (!window.isSecureContext || !("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
        throw new Error("This browser does not support Web Push. Bookings still appear here the moment they land.");
      }
      if (!pushInfo?.configured || !pushInfo.vapidPublicKey) throw new Error("Web Push is not configured yet — bookings still appear here instantly.");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("Browser notifications were not allowed. You can enable them in browser settings.");
      const registration = await navigator.serviceWorker.ready;
      const subscription = (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes(pushInfo.vapidPublicKey) as BufferSource }));
      await api("/api/scout/push-subscriptions", { method: "POST", body: JSON.stringify({ subscription: subscription.toJSON() }) });
      setPushInfo({ ...pushInfo, subscriptions: Math.max(1, pushInfo.subscriptions) });
      setPushNotice("Instant alerts on. New viewing bookings will ping this browser right away.");
    } catch (err) {
      setPushNotice(errorText(err));
    } finally {
      setPushBusy(false);
    }
  }

  async function disablePush() {
    setPushBusy(true);
    setPushNotice("");
    try {
      await api("/api/scout/push-subscriptions", { method: "DELETE", body: JSON.stringify({ all: true }) });
      setPushInfo((prev) => (prev ? { ...prev, subscriptions: 0 } : prev));
      setPushNotice("Instant alerts off on this account's browsers.");
    } catch (err) {
      setPushNotice(errorText(err));
    } finally {
      setPushBusy(false);
    }
  }

  return (
    <section className="space-y-3" aria-label="Viewing bookings">
      <div className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="inline-flex items-center gap-1.5 text-base font-extrabold text-slate-900">
              <CalendarClock className="h-5 w-5 text-forest" /> Viewing Bookings
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {activeCount ? `${activeCount} active` : "No active bookings"} · uncompleted flags clear after 48 hours. Cancelling resets the listing and moves the next backup up.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setShowAll((prev) => !prev)} className={quietButton} aria-pressed={showAll}>
              {showAll ? "Active only" : "Show all"}
            </button>
            <button type="button" disabled={loading} onClick={() => void refresh()} className={quietButton}>
              <RefreshCw className="h-4 w-4" /> Refresh
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-emerald-50 p-3 ring-1 ring-emerald-200">
          <Bell className="h-4 w-4 shrink-0 text-emerald-800" />
          {pushInfo && pushInfo.subscriptions > 0 ? (
            <>
              <p className="min-w-0 flex-1 text-xs font-semibold text-emerald-900">
                Instant new-booking alerts are on for this browser ({pushInfo.subscriptions} active).
              </p>
              <button type="button" disabled={pushBusy} onClick={() => void disablePush()} className={quietButton}>
                <BellOff className="h-4 w-4" /> Turn off
              </button>
            </>
          ) : (
            <>
              <p className="min-w-0 flex-1 text-xs font-semibold text-emerald-900">
                Get pinged the second a client books a viewing on your units.
                {!pushInfo?.configured ? " Web Push is not configured yet." : ""}
              </p>
              <button type="button" disabled={pushBusy || !pushInfo?.configured} onClick={() => void enablePush()} className={primaryButton}>
                <Bell className="h-4 w-4" /> {pushBusy ? "Enabling…" : "Enable instant alerts"}
              </button>
            </>
          )}
        </div>
        {pushNotice ? <p role="status" className="text-xs font-semibold text-slate-600">{pushNotice}</p> : null}
      </div>

      {error ? <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}

      {loading && !bookings.length ? (
        <p className={`${card} text-sm text-slate-500`}>Loading viewing bookings…</p>
      ) : visible.length ? (
        visible.map((booking) => {
          const hoursLeft = booking.status === "pending" || booking.status === "confirmed" ? viewingBookingHoursLeft(booking.expiresAt) : null;
          const followUp = buildViewingFollowUpMessage(
            { listingCode: booking.listingCode, title: booking.listingTitle, eldoretArea: booking.eldoretArea, monthlyRentKes: booking.monthlyRentKes },
            booking
          );
          const waUrl = buildViewingWhatsAppUrl(booking.clientPhone, followUp);
          const tel = viewingTelHref(booking.clientPhone);
          const busy = busyId === booking.id;
          const settled = booking.status === "viewed" || booking.status === "cancelled" || booking.status === "expired";
          return (
            <article key={booking.id} className={`${card} space-y-2.5`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-xs font-bold text-slate-500">{booking.listingCode}</span>
                    <Pill tone={statusPillTone(booking.status)}>{VIEWING_BOOKING_STATUS_LABELS[booking.status as ViewingBookingStatus] ?? booking.status}</Pill>
                    {booking.isBackup ? <Pill tone="warn">Backup viewing</Pill> : null}
                    {mode === "admin" ? <Pill tone="neutral">{booking.agentName}</Pill> : null}
                  </div>
                  <h3 className="mt-1 text-sm font-extrabold text-slate-900">{booking.listingTitle}</h3>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {booking.eldoretArea} · KES {booking.monthlyRentKes.toLocaleString("en-KE")}/month
                  </p>
                </div>
                <p className="shrink-0 text-right text-[11px] text-slate-500">
                  Booked {fmt(booking.createdAt)}
                  {hoursLeft != null ? <span className="block font-bold text-amber-700">Flag clears in {hoursLeft}h</span> : null}
                </p>
              </div>

              <div className="rounded-xl bg-slate-50 p-3 text-sm">
                <p className="font-bold text-slate-900">{booking.clientName}</p>
                <p className="mt-0.5 text-slate-700">
                  <span className="font-mono font-semibold">+{booking.clientPhone}</span>
                  {booking.preferredDayTime ? <span className="text-slate-600"> · Preferred: {booking.preferredDayTime}</span> : null}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">Expires {fmt(booking.expiresAt)} · Alert: {booking.notificationStatus.replace(/_/g, " ")}</p>
              </div>

              <div className="flex flex-wrap gap-2">
                {tel ? (
                  <a href={tel} className={primaryButton} aria-label={`Call ${booking.clientName}`}>
                    <Phone className="h-4 w-4" /> Call client
                  </a>
                ) : null}
                {waUrl ? (
                  <a href={waUrl} target="_blank" rel="noopener noreferrer" className={quietButton} aria-label={`WhatsApp ${booking.clientName}`}>
                    <MessageCircle className="h-4 w-4" /> WhatsApp follow-up
                  </a>
                ) : null}
              </div>

              {!settled ? (
                <div className="flex flex-wrap gap-2" aria-label={`Booking controls for ${booking.listingCode}`}>
                  {booking.status === "pending" ? (
                    <button type="button" disabled={busy} onClick={() => void setStatus(booking, "confirmed")} className={quietButton}>
                      Confirmed
                    </button>
                  ) : null}
                  <button type="button" disabled={busy} onClick={() => void setStatus(booking, "viewed")} className={quietButton}>
                    Viewed
                  </button>
                  <button type="button" disabled={busy} onClick={() => void setStatus(booking, "cancelled")} className={`${quietButton} text-rose-700`}>
                    <RotateCcw className="h-4 w-4" /> Cancelled - Reset Listing
                  </button>
                </div>
              ) : null}
            </article>
          );
        })
      ) : (
        <p className={`${card} text-sm text-slate-500`}>
          No {showAll ? "" : "active "}viewing bookings yet. When a client taps &ldquo;Book Viewing&rdquo; on a public listing, it lands here instantly.
        </p>
      )}
    </section>
  );
}
