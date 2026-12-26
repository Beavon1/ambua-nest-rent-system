"use client";

/**
 * 1–5 star rating + short comment modal for listings and Move-In partners.
 *
 * - Renders average rating and review count only when ratingCount > 0
 *   (otherwise shows "No ratings yet" — never fabricates reviews).
 * - Persists via the backend API with localStorage fallback.
 * - Duplicate-submission guard per item (phone hash).
 * - Single rooms are deliberately excluded from rating prompts.
 */
import React, { useEffect, useState } from "react";
import { Star, X } from "lucide-react";
import {
  fetchRatingSummary,
  hasAlreadyRated,
  hashPhone,
  submitRating,
  type RatingSummary,
} from "@/lib/marketplace/ratings";

// ---------------------------------------------------------------------------
// Display badge (inline in cards)
// ---------------------------------------------------------------------------

export function RatingBadge({
  summary,
  onClick,
  tone = "light",
}: {
  summary: RatingSummary;
  onClick: () => void;
  tone?: "light" | "dark";
}) {
  if (summary.ratingCount <= 0) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={`inline-flex items-center rounded-full px-2 py-1 text-[11px] font-bold ${
          tone === "dark"
            ? "bg-black/30 text-white/80 backdrop-blur"
            : "bg-slate-100 text-slate-600"
        }`}
      >
        No ratings yet
      </button>
    );
  }
  const avg = Math.max(0, Math.min(5, summary.ratingAvg));
  const filled = tone === "dark" ? "text-amber-300" : "text-amber-500";
  const empty = tone === "dark" ? "text-white/25" : "text-slate-300";
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1 rounded-full px-2 py-1 ${
        tone === "dark"
          ? "bg-black/30 backdrop-blur"
          : "bg-slate-100"
      }`}
      aria-label={`Rating ${avg.toFixed(1)} out of 5 from ${summary.ratingCount} reviews`}
    >
      <span className="relative inline-flex">
        <span className="inline-flex gap-0.5" aria-hidden="true">
          {[1, 2, 3, 4, 5].map((star) => (
            <Star key={star} className={`h-3 w-3 ${empty}`} strokeWidth={1.8} />
          ))}
        </span>
        <span
          className="absolute inset-0 inline-flex gap-0.5 overflow-hidden"
          style={{ width: `${(avg / 5) * 100}%` }}
          aria-hidden="true"
        >
          {[1, 2, 3, 4, 5].map((star) => (
            <Star key={star} className={`h-3 w-3 shrink-0 fill-current ${filled}`} strokeWidth={1.8} />
          ))}
        </span>
      </span>
      <span className={`text-[11px] font-bold ${tone === "dark" ? "text-white/90" : "text-slate-700"}`}>
        {avg.toFixed(1)} ({summary.ratingCount})
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Modal / Drawer
// ---------------------------------------------------------------------------

const inputClass =
  "w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none";

export function RatingModal({
  itemId,
  itemType,
  title,
  apiBase = "",
  onClose,
}: {
  itemId: string;
  itemType: "listing" | "partner";
  title: string;
  apiBase?: string;
  onClose: () => void;
}) {
  const [summary, setSummary] = useState<RatingSummary | null>(null);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [reviewerName, setReviewerName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "good" | "warn" | "bad"; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchRatingSummary(itemId, itemType, apiBase).then((data) => {
      if (!cancelled) setSummary(data);
    });
    return () => { cancelled = true; };
  }, [itemId, itemType, apiBase]);

  const phoneHash = hashPhone(phone.replace(/\D/g, ""));
  const alreadyRated = Boolean(phone && hasAlreadyRated(itemId, phoneHash));

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (rating < 1 || rating > 5) {
      setNotice({ tone: "warn", text: "Tap a star rating first." });
      return;
    }
    if (!phone.replace(/\D/g, "")) {
      setNotice({ tone: "warn", text: "Enter your phone number." });
      return;
    }
    if (alreadyRated) {
      setNotice({ tone: "warn", text: "You have already rated this item." });
      return;
    }
    setBusy(true);
    setNotice(null);
    const result = await submitRating({
      itemId,
      itemType,
      rating,
      comment,
      reviewerName: reviewerName || "Anonymous",
      phoneHash,
      apiBase,
    });
    setSummary(result.summary);
    if (result.duplicate) {
      setNotice({ tone: "warn", text: result.error || "You have already rated this item." });
    } else if (result.persisted) {
      setNotice({ tone: "good", text: "Thank you for your rating!" });
      setRating(0);
      setComment("");
    } else {
      setNotice({
        tone: "warn",
        text: result.error || "Saved locally (portal unreachable). Your rating is kept on this device.",
      });
    }
    setBusy(false);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Rate ${title}`}
    >
      <div
        className="max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 text-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-slate-300" />
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-base font-extrabold">Rate &amp; Review</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-2 text-slate-500 hover:bg-slate-100"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <p className="mb-2 text-xs font-semibold text-slate-600">{title}</p>

        {/* Summary */}
        {summary && summary.ratingCount > 0 ? (
          <div className="mb-3 flex items-center gap-2 rounded-xl bg-slate-50 p-3">
            <span className="text-2xl font-extrabold text-amber-500">
              {summary.ratingAvg.toFixed(1)}
            </span>
            <div>
              <div className="flex gap-0.5">
                {[1, 2, 3, 4, 5].map((star) => (
                  <Star
                    key={star}
                    className={`h-4 w-4 ${
                      star <= Math.round(summary.ratingAvg)
                        ? "fill-amber-400 text-amber-500"
                        : "text-slate-300"
                    }`}
                  />
                ))}
              </div>
              <p className="text-[11px] text-slate-500">
                {summary.ratingCount} review{summary.ratingCount === 1 ? "" : "s"}
              </p>
            </div>
          </div>
        ) : summary && summary.ratingCount === 0 ? (
          <p className="mb-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
            No ratings yet. Be the first to review!
          </p>
        ) : (
          <p className="mb-3 text-xs text-slate-500">Loading ratings…</p>
        )}

        {/* Recent reviews */}
        {summary && summary.reviews.length > 0 ? (
          <ul className="mb-3 space-y-2">
            {summary.reviews.slice(0, 5).map((review, i) => (
              <li key={i} className="rounded-xl border border-slate-200 p-3">
                <div className="flex items-center gap-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <Star
                      key={star}
                      className={`h-3.5 w-3.5 ${
                        star <= review.rating
                          ? "fill-amber-400 text-amber-500"
                          : "text-slate-300"
                      }`}
                    />
                  ))}
                  <span className="ml-2 text-[11px] text-slate-500">{review.reviewerName}</span>
                </div>
                {review.comment ? (
                  <p className="mt-1 whitespace-pre-line text-xs text-slate-700">{review.comment}</p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-2.5 rounded-xl border border-slate-200 p-3">
          <p className="text-sm font-extrabold text-slate-900">Your rating</p>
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
                <Star
                  className={`h-6 w-6 ${
                    value <= rating ? "fill-amber-400 text-amber-500" : "text-slate-300"
                  }`}
                />
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              className={inputClass}
              placeholder="Your name"
              value={reviewerName}
              onChange={(e) => setReviewerName(e.target.value)}
              maxLength={60}
              aria-label="Your name"
            />
            <input
              className={inputClass}
              placeholder="Phone (07…)"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              inputMode="tel"
              required
              aria-label="Your phone number"
            />
          </div>
          <textarea
            className={inputClass}
            rows={2}
            placeholder="Short comment (optional)"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            maxLength={500}
            aria-label="Short comment"
          />
          {alreadyRated ? (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
              You have already submitted a rating from this device.
            </p>
          ) : null}
          {notice ? (
            <p
              role="status"
              className={`rounded-lg px-3 py-2 text-xs font-semibold ${
                notice.tone === "good"
                  ? "bg-emerald-50 text-emerald-800"
                  : notice.tone === "warn"
                  ? "bg-amber-50 text-amber-900"
                  : "bg-rose-50 text-rose-700"
              }`}
            >
              {notice.text}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={busy || alreadyRated}
            className="w-full rounded-xl bg-[#0f3d2e] py-2.5 text-sm font-extrabold text-white disabled:opacity-60"
          >
            {busy ? "Sending…" : "Submit rating"}
          </button>
        </form>
      </div>
    </div>
  );
}
