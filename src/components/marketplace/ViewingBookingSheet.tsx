"use client";

/**
 * "Book Viewing" mobile sheet for a public listing card.
 *
 * Lightweight by design: client name, a Kenyan mobile number (07…/01…),
 * and an optional preferred day/time. Nothing is paid here — the assigned
 * scout is alerted instantly and calls the client back to confirm the
 * meeting point. When the unit already holds a viewing, the same sheet
 * joins the backup list instead, with the agency desk line as the fallback.
 */
import React, { useState } from "react";
import { CalendarClock, Phone, X } from "lucide-react";
import { sanitizePublicListingText } from "@/lib/marketplace/listing-copy";
import {
  VIEWING_BOOKING_DESK_PHONE,
  VIEWING_BOOKING_DESK_TEL,
  validateViewingBookingInput,
} from "@/lib/marketplace/viewing-bookings";
import type { PublicListing } from "@/lib/marketplace/server";

export interface ViewingBookingSheetProps {
  listing: PublicListing;
  /** "" for same-origin; portal origin when embedded on www. */
  apiBase?: string;
  onClose: () => void;
  /** Lets the feed flag the card "Booked for Viewing" right away. */
  onBooked?: (listingCode: string, isBackup: boolean, expiresAt?: string) => void;
}

function kes(amount: number): string {
  return `KES ${Math.round(amount).toLocaleString("en-KE")}`;
}

export function ViewingBookingSheet({ listing, apiBase = "", onClose, onBooked }: ViewingBookingSheetProps) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [preferredDayTime, setPreferredDayTime] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [message, setMessage] = useState("");
  const isBackup = Boolean(listing.viewingBookedForViewing);
  const title = sanitizePublicListingText(listing.title);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const validated = validateViewingBookingInput({ clientName: name, clientPhone: phone, preferredDayTime });
    if (!validated.ok) {
      setState("error");
      setMessage(validated.error);
      return;
    }
    setState("sending");
    setMessage("");
    try {
      const response = await fetch(`${apiBase}/api/public/viewing-bookings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          listingCode: listing.listingCode,
          clientName: validated.value.clientName,
          clientPhone: validated.value.clientPhone,
          preferredDayTime: validated.value.preferredDayTime,
          website: "",
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string; isBackup?: boolean; expiresAt?: string };
      if (!response.ok) throw new Error(data.error || "Could not book the viewing. Please try again.");
      setState("sent");
      setMessage(data.message || "Viewing booked. The scout will call you to confirm.");
      onBooked?.(listing.listingCode, Boolean(data.isBackup), data.expiresAt);
    } catch (err) {
      setState("error");
      setMessage(
        err instanceof TypeError
          ? `Could not reach the booking desk. Check your connection and tap Retry, or call us on ${VIEWING_BOOKING_DESK_PHONE}.`
          : err instanceof Error
            ? err.message
            : "Could not book the viewing. Please try again."
      );
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/60" onClick={onClose} role="dialog" aria-modal="true" aria-label={isBackup ? "Join backup viewing" : "Book viewing"}>
      <div
        className="max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 text-slate-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-slate-300" />
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="inline-flex items-center gap-1.5 text-base font-extrabold">
            <CalendarClock className="h-5 w-5 text-[#0f3d2e]" /> {isBackup ? "Join Backup Viewing" : "Book Viewing"}
          </h3>
          <button type="button" onClick={onClose} className="rounded-full p-2 text-slate-500 hover:bg-slate-100" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="mb-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
          <span className="font-mono font-bold">{listing.listingCode}</span> · {title}
          <br />
          {listing.eldoretArea} · {kes(listing.monthlyRentKes)}/month · Agent: <span className="font-semibold">{listing.agent.name}</span>
        </p>

        {isBackup ? (
          <p className="mb-3 rounded-xl bg-sky-50 p-3 text-xs font-semibold text-sky-900 ring-1 ring-sky-200" role="status">
            This unit is already <span className="font-extrabold">Booked for Viewing</span>. Join the backup list and the scout will
            call you first if the viewing opens up — you won&apos;t lose your place in the queue.
          </p>
        ) : (
          <p className="mb-3 rounded-xl bg-emerald-50 p-3 text-xs font-semibold text-emerald-900 ring-1 ring-emerald-200" role="status">
            The scout is alerted instantly. They&apos;ll call or WhatsApp you to confirm the meeting point — nothing to pay on this form.
          </p>
        )}

        {state === "sent" ? (
          <div className="space-y-3">
            <p className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800" role="status">{message}</p>
            <button type="button" onClick={onClose} className="w-full rounded-xl bg-[#0f3d2e] py-3 text-sm font-bold text-white">
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-2">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Client name"
              aria-label="Client name"
              className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm text-slate-900"
              maxLength={120}
              autoComplete="name"
            />
            <input
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="Phone number e.g. 0712 345 678"
              aria-label="Phone number (07 or 01…)"
              inputMode="tel"
              required
              className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm text-slate-900"
              maxLength={20}
              autoComplete="tel"
            />
            <input
              value={preferredDayTime}
              onChange={(event) => setPreferredDayTime(event.target.value)}
              placeholder="Preferred day / time (optional) e.g. Tomorrow 10am"
              aria-label="Preferred day and time (optional)"
              className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm text-slate-900"
              maxLength={120}
            />
            <input type="text" name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
            {state === "error" ? <p role="alert" className="text-xs font-semibold text-rose-600">{message}</p> : null}
            <button
              type="submit"
              disabled={state === "sending"}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#0f3d2e] py-3 text-sm font-bold text-white disabled:opacity-50"
            >
              <CalendarClock className="h-4 w-4" /> {state === "sending" ? "Booking…" : isBackup ? "Join Backup Viewing" : "Book Viewing"}
            </button>
          </form>
        )}

        <p className="mt-3 text-center text-[11px] text-slate-500">
          Prefer to talk now?{" "}
          <a href={VIEWING_BOOKING_DESK_TEL} className="inline-flex items-center gap-1 font-bold text-[#0f3d2e] underline underline-offset-2">
            <Phone className="h-3 w-3" /> Desk {VIEWING_BOOKING_DESK_PHONE}
          </a>
        </p>
      </div>
    </div>
  );
}
