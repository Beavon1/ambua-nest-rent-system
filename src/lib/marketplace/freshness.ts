/**
 * Listing freshness cues (growth spec §2).
 *
 * `last_verified_at` is stamped when a scout confirms a listing is still
 * available (and backfilled from `last_confirmed_at` for older rows).
 * Badges: "Verified today" on day 0, "Verified Xd ago" up to 13 days, then
 * "Needs re-check" from day 14. `?freshOnly=1` keeps only listings verified
 * inside the freshness window.
 */

export const FRESHNESS_RECHECK_DAYS = 14;
export const FRESHNESS_STALE_DAYS = 30;

export type FreshnessBucket = "VERIFIED_TODAY" | "VERIFIED_RECENT" | "NEEDS_RECHECK" | "UNKNOWN";

export interface Freshness {
  bucket: FreshnessBucket;
  label: string;
  /** Whole days since verification; null when no date is known. */
  ageDays: number | null;
  /** True inside the re-check window (age < 14 days, or today). */
  isFresh: boolean;
}

function toTime(value: Date | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

export function ageInDays(
  lastVerifiedAt: Date | string | null | undefined,
  now: Date = new Date()
): number | null {
  const verified = toTime(lastVerifiedAt);
  const current = toTime(now);
  if (verified == null || current == null) return null;
  return Math.max(0, Math.floor((current - verified) / 86_400_000));
}

/** Bucket + human label for a verification timestamp. Pure (clock injected). */
export function computeFreshness(
  lastVerifiedAt: Date | string | null | undefined,
  now: Date = new Date()
): Freshness {
  const ageDays = ageInDays(lastVerifiedAt, now);
  if (ageDays == null) {
    return { bucket: "UNKNOWN", label: "Verification date unknown", ageDays: null, isFresh: false };
  }
  if (ageDays === 0) {
    return { bucket: "VERIFIED_TODAY", label: "Verified today", ageDays, isFresh: true };
  }
  if (ageDays < FRESHNESS_RECHECK_DAYS) {
    return {
      bucket: "VERIFIED_RECENT",
      label: ageDays === 1 ? "Verified 1d ago" : `Verified ${ageDays}d ago`,
      ageDays,
      isFresh: true,
    };
  }
  return { bucket: "NEEDS_RECHECK", label: "Needs re-check", ageDays, isFresh: false };
}

/** True when verified inside the freshness window. Unknown dates are not fresh. */
export function isFreshListing(
  lastVerifiedAt: Date | string | null | undefined,
  now: Date = new Date(),
  windowDays = FRESHNESS_RECHECK_DAYS
): boolean {
  const ageDays = ageInDays(lastVerifiedAt, now);
  return ageDays != null && ageDays < windowDays;
}

/** Oldest acceptable `last_verified_at` for `?freshOnly=1`. */
export function freshnessCutoff(now: Date = new Date(), windowDays = FRESHNESS_RECHECK_DAYS): Date {
  return new Date(now.getTime() - windowDays * 86_400_000);
}
