"use client";

/**
 * Shared UI for the marketplace trust features:
 *  - ManagedByBadge      "Managed by Agent" / "Managed by Landlord"
 *  - StarRating          average stars + review count
 *  - BlacklistBanner     amber (pending/disputed) or red (active) client warning
 *  - HunterReviewsPanel  recent reviews and the "Rate & review hunter" form
 */
import React, { useEffect, useState } from "react";
import { Star } from "lucide-react";
import { managedByLabel, isManagedBy } from "@/lib/property-management";

// ---------------------------------------------------------------------------
// Managed by
// ---------------------------------------------------------------------------

export function ManagedByBadge({ value, tone = "light" }: { value: unknown; tone?: "light" | "dark" }) {
  if (!isManagedBy(value)) return null;
  const palette =
    tone === "dark"
      ? value === "LANDLORD"
        ? "bg-violet-400/20 text-violet-100 ring-1 ring-violet-300/50"
        : "bg-sky-400/20 text-sky-100 ring-1 ring-sky-300/50"
      : value === "LANDLORD"
        ? "bg-violet-50 text-violet-800 ring-1 ring-violet-200"
        : "bg-sky-50 text-sky-800 ring-1 ring-sky-200";
  return (
    <span
      data-managed-by={value}
      className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-bold ${palette}`}
    >
      {managedByLabel(value)}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Stars
// ---------------------------------------------------------------------------

/** Five stars filled to the average (half-star precision). */
export function StarRating({ value, count, tone = "light", size = "sm" }: { value: number; count: number; tone?: "light" | "dark"; size?: "sm" | "md" }) {
  const avg = Math.max(0, Math.min(5, Number(value) || 0));
  const px = size === "md" ? "h-4 w-4" : "h-3.5 w-3.5";
  const filled = tone === "dark" ? "text-amber-300" : "text-amber-500";
  const empty = tone === "dark" ? "text-white/25" : "text-slate-300";
  const label = count > 0 ? `${avg.toFixed(1)} out of 5 from ${count} review${count === 1 ? "" : "s"}` : "No reviews yet";
  return (
    <span className="inline-flex items-center gap-1" role="img" aria-label={label}>
      <span className="relative inline-flex">
        <span className="inline-flex gap-0.5" aria-hidden="true">
          {[1, 2, 3, 4, 5].map((star) => (
            <Star key={star} className={`${px} ${empty}`} strokeWidth={1.8} />
          ))}
        </span>
        <span className="absolute inset-0 inline-flex gap-0.5 overflow-hidden" style={{ width: `${(avg / 5) * 100}%` }} aria-hidden="true">
          {[1, 2, 3, 4, 5].map((star) => (
            <Star key={star} className={`${px} shrink-0 fill-current ${filled}`} strokeWidth={1.8} />
          ))}
        </span>
      </span>
      <span className={`text-[11px] font-bold ${tone === "dark" ? "text-white/90" : "text-slate-700"}`}>
        {count > 0 ? `${avg.toFixed(1)} (${count})` : "New hunter"}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Client warning banner
// ---------------------------------------------------------------------------

/**
 * Amber for a pending or disputed flag (warning only), red for an active flag
 * (the action is blocked). Renders nothing when the client is clear.
 */
export function BlacklistBanner({ level, message }: { level: "clear" | "warning" | "blocked" | string; message: string }) {
  if (!message || level === "clear") return null;
  const blocked = level === "blocked";
  return (
    <div
      role={blocked ? "alert" : "status"}
      data-client-check={level}
      className={`rounded-xl border px-3 py-2.5 text-xs font-semibold ${
        blocked ? "border-rose-300 bg-rose-50 text-rose-900" : "border-amber-300 bg-amber-50 text-amber-900"
      }`}
    >
      <span className="font-extrabold">{blocked ? "Blocked client." : "Client warning."}</span> {message}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Hunter reviews
// ---------------------------------------------------------------------------

interface ReviewItem {
  id: string;
  reviewerName: string;
  rating: number;
  comment: string;
  verifiedMatch: boolean;
  createdAt: string;
}

interface ReviewsResponse {
  scout: { id: string; name: string; agencyName: string };
  ratingAvg: number;
  reviewCount: number;
  reviews: ReviewItem[];
}

const inputClass =
  "w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none";

function shortDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric" });
}

/**
 * Average stars, count, recent approved reviews and the review form. The form
 * needs a reference from the client's own enquiry (listing or request code), so
 * the review can only publish when it matches the hunter's real trail.
 */
export function HunterReviewsPanel({ scoutId, agentName, apiBase = "" }: { scoutId: string; agentName: string; apiBase?: string }) {
  const [data, setData] = useState<ReviewsResponse | null>(null);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [reviewerName, setReviewerName] = useState("");
  const [phone, setPhone] = useState("");
  const [contactRef, setContactRef] = useState("");
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "good" | "warn" | "bad"; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${apiBase}/api/scouts/${encodeURIComponent(scoutId)}/reviews`, { headers: { Accept: "application/json" } })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as ReviewsResponse & { error?: string };
        if (!response.ok) throw new Error(body.error || "Could not load reviews.");
        if (!cancelled) setData(body);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load reviews.");
      });
    return () => {
      cancelled = true;
    };
  }, [apiBase, scoutId, reloadKey]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!rating) {
      setNotice({ tone: "warn", text: "Tap a star rating first." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(`${apiBase}/api/scouts/${encodeURIComponent(scoutId)}/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ reviewerName, phone, contactRef, rating, comment }),
      });
      const body = (await response.json().catch(() => ({}))) as { message?: string; error?: string; published?: boolean };
      if (!response.ok) {
        setNotice({ tone: "bad", text: body.error || "Could not send your review." });
        return;
      }
      setNotice({ tone: body.published ? "good" : "warn", text: body.message || "Thank you for your review." });
      if (body.published) {
        setReloadKey((key) => key + 1);
        setComment("");
        setRating(0);
      }
      setContactRef("");
    } catch {
      setNotice({ tone: "bad", text: "Could not reach Ambua Nest Realty. Check your connection and try again." });
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p className="rounded-xl bg-rose-50 p-3 text-xs font-semibold text-rose-700">{error}</p>;
  if (!data) return <p className="text-xs text-slate-500">Loading reviews…</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Hunter rating</p>
          <StarRating value={data.ratingAvg} count={data.reviewCount} size="md" />
        </div>
        <p className="text-right text-[11px] text-slate-500">
          {data.reviewCount} verified review{data.reviewCount === 1 ? "" : "s"}
        </p>
      </div>

      {data.reviews.length ? (
        <ul className="space-y-2">
          {data.reviews.map((review) => (
            <li key={review.id} className="rounded-xl border border-slate-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <StarRating value={review.rating} count={0} />
                <span className="text-[10px] text-slate-500">{shortDate(review.createdAt)}</span>
              </div>
              {review.comment ? <p className="mt-1.5 whitespace-pre-line text-xs text-slate-700">{review.comment}</p> : null}
              <p className="mt-1 text-[11px] font-semibold text-slate-500">
                {review.reviewerName}
                {review.verifiedMatch ? <span className="ml-1.5 text-emerald-700">✓ matched enquiry</span> : null}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-slate-500">No published reviews yet. Be the first to rate {agentName}.</p>
      )}

      <form onSubmit={submit} className="space-y-2.5 rounded-xl border border-slate-200 p-3" aria-label={`Rate and review ${agentName}`}>
        <p className="text-sm font-extrabold text-slate-900">Rate &amp; review {agentName}</p>
        <p className="text-[11px] text-slate-500">
          Reviews publish automatically when your listing or request code matches your enquiry with this phone number.
        </p>
        <div role="radiogroup" aria-label="Star rating" className="flex gap-1">
          {[1, 2, 3, 4, 5].map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={rating === value}
              aria-label={`${value} star${value === 1 ? "" : "s"}`}
              onClick={() => setRating(value)}
              className="rounded p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
            >
              <Star className={`h-6 w-6 ${value <= rating ? "fill-amber-400 text-amber-500" : "text-slate-300"}`} />
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <input className={inputClass} placeholder="Your name" value={reviewerName} onChange={(e) => setReviewerName(e.target.value)} maxLength={60} required aria-label="Your name" />
          <input className={inputClass} placeholder="Phone (07…)" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" required aria-label="Your phone number" />
        </div>
        <input className={inputClass} placeholder="Listing or request code (ANR-ELD-001 / REQ-ELD-001)" value={contactRef} onChange={(e) => setContactRef(e.target.value)} maxLength={20} required aria-label="Listing or request code" />
        <textarea className={inputClass} rows={3} placeholder="How did the viewing go? (optional)" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} aria-label="Review comment" />
        {notice ? (
          <p role="status" className={`rounded-lg px-3 py-2 text-xs font-semibold ${notice.tone === "good" ? "bg-emerald-50 text-emerald-800" : notice.tone === "warn" ? "bg-amber-50 text-amber-900" : "bg-rose-50 text-rose-700"}`}>
            {notice.text}
          </p>
        ) : null}
        <button type="submit" disabled={busy} className="w-full rounded-xl bg-forest py-2.5 text-sm font-extrabold text-white disabled:opacity-60">
          {busy ? "Sending…" : "Submit review"}
        </button>
      </form>
    </div>
  );
}
