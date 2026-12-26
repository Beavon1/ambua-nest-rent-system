/**
 * Lightweight ratings & reviews for listings and move-in partners.
 *
 * Backend-first: when the portal API is reachable, ratings are persisted via
 * `POST /api/public/ratings` (or the partner-specific endpoint). When the API
 * is unreachable (offline / CORS / portal down), the UI falls back to
 * `localStorage` so the reviewer's input is never lost.
 *
 * A per-item duplicate-submission guard (by phone hash) prevents the same
 * device from double-rating within a single session.
 *
 * Single rooms are deliberately excluded from rating prompts.
 */

export interface RatingItem {
  rating: number; // 1–5
  comment: string;
  reviewerName: string;
  createdAt: string; // ISO
}

export interface RatingSummary {
  ratingAvg: number;
  ratingCount: number;
  reviews: RatingItem[];
}

const EMPTY_SUMMARY: RatingSummary = { ratingAvg: 0, ratingCount: 0, reviews: [] };

const STORAGE_PREFIX = "ambua-nest-ratings:";
const SUBMITTED_PREFIX = "ambua-nest-rating-submitted:";

// ---------------------------------------------------------------------------
// localStorage helpers
// ---------------------------------------------------------------------------

function storageKey(itemId: string): string {
  return `${STORAGE_PREFIX}${itemId}`;
}

function submittedKey(itemId: string, phoneHash: string): string {
  return `${SUBMITTED_PREFIX}${itemId}:${phoneHash}`;
}

function readLocalSummary(itemId: string): RatingSummary {
  if (typeof window === "undefined") return { ...EMPTY_SUMMARY };
  try {
    const raw = window.localStorage.getItem(storageKey(itemId));
    if (!raw) return { ...EMPTY_SUMMARY };
    const parsed = JSON.parse(raw) as RatingSummary;
    return {
      ratingAvg: Number(parsed.ratingAvg) || 0,
      ratingCount: Number(parsed.ratingCount) || 0,
      reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
    };
  } catch {
    return { ...EMPTY_SUMMARY };
  }
}

function writeLocalSummary(itemId: string, summary: RatingSummary): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(itemId), JSON.stringify(summary));
  } catch {
    // Quota exceeded or private-mode — silently degrade.
  }
}

export function hasAlreadyRated(itemId: string, phoneHash: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(submittedKey(itemId, phoneHash)) === "1";
  } catch {
    return false;
  }
}

export function markAsRated(itemId: string, phoneHash: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(submittedKey(itemId, phoneHash), "1");
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Submission
// ---------------------------------------------------------------------------

export interface SubmitRatingInput {
  itemId: string;
  /** "listing" | "partner" — selects the backend endpoint. */
  itemType: "listing" | "partner";
  rating: number;
  comment: string;
  reviewerName: string;
  /** Hashed phone for the duplicate-submission guard (never the raw number). */
  phoneHash: string;
  apiBase?: string;
}

export interface SubmitRatingResult {
  ok: boolean;
  /** True when persisted to the backend; false when only localStorage. */
  persisted: boolean;
  /** True when the backend rejected this as a duplicate (409) — not re-added locally. */
  duplicate?: boolean;
  summary: RatingSummary;
  error?: string;
}

/** Simple djb2 hash so the raw phone never enters localStorage. */
export function hashPhone(phone: string): string {
  let hash = 5381;
  for (let i = 0; i < phone.length; i++) {
    hash = ((hash << 5) + hash + phone.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

function endpointFor(itemType: "listing" | "partner"): string {
  return itemType === "listing" ? "/api/public/ratings" : "/api/public/ratings/partners";
}

/**
 * Submit a rating. Tries the portal API first; on network/CORS failure falls
 * back to localStorage so the review is never lost. Returns the merged
 * summary (backend wins when both exist).
 */
export async function submitRating(input: SubmitRatingInput): Promise<SubmitRatingResult> {
  const { itemId, itemType, rating, comment, reviewerName, phoneHash, apiBase = "" } = input;
  const body = JSON.stringify({ itemId, rating, comment, reviewerName, phoneHash });

  try {
    const response = await fetch(`${apiBase}${endpointFor(itemType)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body,
    });
    const data = (await response.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
      ratingAvg?: number;
      ratingCount?: number;
      reviews?: RatingItem[];
    };
    if (!response.ok) {
      if (response.status === 409) {
        // Duplicate guard tripped server-side: keep the existing summary,
        // mark this device as rated, and do NOT add a second local review.
        markAsRated(itemId, phoneHash);
        const fresh = await fetchRatingSummary(itemId, itemType, apiBase);
        return { ok: false, persisted: false, duplicate: true, summary: fresh, error: data.error || "You have already rated this item." };
      }
      // Other backend rejections (validation etc.) — fall back to local only.
      const local = mergeLocalRating(itemId, { rating, comment, reviewerName, createdAt: new Date().toISOString() });
      return { ok: true, persisted: false, summary: local, error: data.error };
    }
    const summary: RatingSummary = {
      ratingAvg: Number(data.ratingAvg) || 0,
      ratingCount: Number(data.ratingCount) || 0,
      reviews: Array.isArray(data.reviews) ? data.reviews : [],
    };
    // Mirror to localStorage so the offline path stays in sync.
    writeLocalSummary(itemId, summary);
    markAsRated(itemId, phoneHash);
    return { ok: true, persisted: true, summary };
  } catch {
    // Network/CORS failure → localStorage fallback.
    const local = mergeLocalRating(itemId, { rating, comment, reviewerName, createdAt: new Date().toISOString() });
    markAsRated(itemId, phoneHash);
    return { ok: true, persisted: false, summary: local };
  }
}

function mergeLocalRating(itemId: string, item: RatingItem): RatingSummary {
  const existing = readLocalSummary(itemId);
  const reviews = [item, ...existing.reviews].slice(0, 50);
  const ratingCount = reviews.length;
  const ratingAvg = reviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / ratingCount;
  const summary: RatingSummary = { ratingAvg, ratingCount, reviews };
  writeLocalSummary(itemId, summary);
  return summary;
}

// ---------------------------------------------------------------------------
// Read (for display)
// ---------------------------------------------------------------------------

export async function fetchRatingSummary(
  itemId: string,
  itemType: "listing" | "partner",
  apiBase = ""
): Promise<RatingSummary> {
  try {
    const response = await fetch(`${apiBase}${endpointFor(itemType)}?itemId=${encodeURIComponent(itemId)}`, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return readLocalSummary(itemId);
    const data = (await response.json().catch(() => ({}))) as {
      ratingAvg?: number;
      ratingCount?: number;
      reviews?: RatingItem[];
    };
    const summary: RatingSummary = {
      ratingAvg: Number(data.ratingAvg) || 0,
      ratingCount: Number(data.ratingCount) || 0,
      reviews: Array.isArray(data.reviews) ? data.reviews : [],
    };
    writeLocalSummary(itemId, summary);
    return summary;
  } catch {
    return readLocalSummary(itemId);
  }
}
