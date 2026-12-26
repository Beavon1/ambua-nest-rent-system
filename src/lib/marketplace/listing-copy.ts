/**
 * Eldoret house-hunter listing copy + the optional viewing fee (KES).
 *
 * Two rules the marketplace never bends:
 *
 *  1. A public listing **always** states that viewing fee charges apply. The
 *     amount is optional — when it is blank the feed says
 *     "Viewing fee charges apply" without a figure, and when it is set the feed
 *     says "Viewing fee charges apply: KES 500".
 *  2. The location stays approximate (road/estate + landmark), which protects
 *     the house-hunter's viewing fee from being paid against a fictional gate.
 *
 * Pure module: imported by client forms, API routes, the feed and the tests.
 */

/** JSON field name shared by both create/edit endpoints. */
export const VIEWING_FEE_FIELD = "viewingFeeKes";

/** Written on every public listing, next to the Call and WhatsApp actions. */
export const VIEWING_FEE_NOTICE = "Viewing fee charges apply";

export const MAX_VIEWING_FEE_KES = 1_000_000;

/** Form copy — identical in the Scout Portal and the Agent Workspace. */
export const LISTING_TITLE_LABEL = "Title / caption";
export const LISTING_TITLE_PLACEHOLDER = "e.g., 1 bedroom to let along Kisumu Road near Tamasha";
export const LISTING_LANDMARK_LABEL = "Landmark / area";
export const LISTING_LANDMARK_PLACEHOLDER = "e.g., near Tamasha or Ndupawa (do not enter exact plot/apartment name)";
export const LISTING_LANDMARK_HELPER =
  "Protect your viewing fee—always share the road/estate and a nearby landmark (like near Tamasha or Ndupawa), never the exact plot or apartment name.";
export const VIEWING_FEE_LABEL = "Viewing Fee (KES — Optional)";
export const VIEWING_FEE_PLACEHOLDER =
  "e.g., 500 (leave blank to show 'Viewing fee charges apply' without a fixed figure)";
export const VIEWING_FEE_HELPER =
  "Public listings always state that viewing fee charges apply. Enter an exact KES amount if you want it shown upfront, or leave blank.";

export const VIEWING_FEE_INVALID_MESSAGE =
  "Viewing fee must be a whole number in KES (e.g. 500), or leave it blank.";
export const VIEWING_FEE_NEGATIVE_MESSAGE =
  "Viewing fee cannot be negative. Leave it blank to show 'Viewing fee charges apply' without a fixed figure.";

/** Internal Till details must never leak through agent-supplied public copy. */
export function sanitizePublicListingText(value: string): string {
  return value
    .replace(/\b9[\s-]*5[\s-]*9[\s-]*7[\s-]*3[\s-]*7[\s-]*3\b/g, "[redacted]")
    .replace(/\b(?:M[-\s]?Pesa\s+)?Till(?:\s+(?:number|no\.?))?\s*:?\s*\[redacted\]/gi, "payment details")
    .replace(/\bM[-\s]?Pesa\s+Till\b/gi, "payment details");
}

function kes(amount: number): string {
  return `KES ${Math.round(amount).toLocaleString("en-KE")}`;
}

/**
 * The notice rendered near Call / WhatsApp on the portal feed, the static www
 * bundle and every detail view.
 */
export function formatViewingFeeNotice(feeKes: number | null | undefined): string {
  const amount = Number(feeKes);
  return Number.isFinite(amount) && amount > 0
    ? `${VIEWING_FEE_NOTICE}: ${kes(amount)}`
    : VIEWING_FEE_NOTICE;
}

export type ViewingFeeParseResult =
  | { ok: true; value: number | null | undefined }
  | { ok: false; message: string };

/**
 * Normalise a submitted viewing fee.
 *
 * * `undefined` — the field was not sent at all (PATCH keeps the stored value).
 * * `null`, `""`, whitespace — "no fixed figure" → stored as NULL.
 * * `500` / `"500"` / `"KES 1,500"` — a positive integer amount.
 * * negative, fractional, non-numeric — rejected with a field-level message
 *   (both routes answer 422 `VIEWING_FEE_INVALID`).
 */
export function parseViewingFeeKes(raw: unknown): ViewingFeeParseResult {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };

  let candidate: unknown = raw;
  if (typeof candidate === "string") {
    const trimmed = candidate.trim().replace(/^kes\s*/i, "").replace(/,/g, "");
    if (!trimmed) return { ok: true, value: null };
    candidate = trimmed;
  }
  if (typeof candidate === "boolean" || typeof candidate === "object") {
    return { ok: false, message: VIEWING_FEE_INVALID_MESSAGE };
  }

  const numeric = typeof candidate === "number" ? candidate : Number(candidate);
  if (!Number.isFinite(numeric)) return { ok: false, message: VIEWING_FEE_INVALID_MESSAGE };
  if (numeric < 0) return { ok: false, message: VIEWING_FEE_NEGATIVE_MESSAGE };
  if (!Number.isInteger(numeric)) return { ok: false, message: VIEWING_FEE_INVALID_MESSAGE };
  if (numeric > MAX_VIEWING_FEE_KES) {
    return { ok: false, message: `Viewing fee is too high. Enter an amount up to ${kes(MAX_VIEWING_FEE_KES)}.` };
  }
  return { ok: true, value: numeric };
}
