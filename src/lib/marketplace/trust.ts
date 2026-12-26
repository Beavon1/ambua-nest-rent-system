/**
 * Hunter reviews and the client blacklist — pure rules (no database access).
 *
 * Everything here is deterministic and unit-tested (`npm run test:trust`). The
 * server modules (`trust-server.ts`) gather the facts and call these functions;
 * they never decide publication or blocking on their own.
 */

/** Platform M-Pesa Till. Numbers that match it are never redacted from notes. */
export const PLATFORM_TILL_NUMBER = "9597373";

export const REVIEW_RULES = {
  /** Minimum gap between two review submissions from the same phone hash. */
  cooldownMs: 60 * 60 * 1000,
  /** Rolling window for the per-phone cap. */
  phoneWindowMs: 30 * 24 * 60 * 60 * 1000,
  /** Max submissions per phone hash inside `phoneWindowMs`, across all hunters. */
  phoneCap: 5,
  /** Max submissions addressed to one hunter in 24 hours (bomb-campaign brake). */
  scoutDailyCap: 20,
  /** Ratings at or below this are "low star" and get extra scrutiny. */
  lowStarThreshold: 2,
  maxCommentChars: 1000,
  maxReviewerNameChars: 60,
} as const;

export const BLACKLIST_REASONS = ["UNPAID_VIEWING_FEE", "NO_SHOW_CANCELLATION", "MISBEHAVIOR", "OTHER"] as const;
export type BlacklistReason = (typeof BLACKLIST_REASONS)[number];

export const BLACKLIST_STATUSES = ["PENDING_REVIEW", "ACTIVE", "DISPUTED", "CLEARED"] as const;
export type BlacklistStatus = (typeof BLACKLIST_STATUSES)[number];

export const BLACKLIST_REASON_LABELS: Record<BlacklistReason, string> = {
  UNPAID_VIEWING_FEE: "Unpaid viewing fee",
  NO_SHOW_CANCELLATION: "No-show / late cancellation",
  MISBEHAVIOR: "Misbehaviour",
  OTHER: "Other",
};

export const REVIEW_STATUSES = ["APPROVED", "HIDDEN"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

// ---------------------------------------------------------------------------
// Review publication
// ---------------------------------------------------------------------------

/** Words that mean the note is about money moving, which an admin must read before publishing. */
const PAYMENT_DISPUTE_PATTERN =
  /\b(till|paybill|m-?pesa|mpesa|paid|payment|refund|receipt|reversal|charged|overcharg\w*|dispute|fee|deposit|money|kes|ksh)\b/i;

export function isPaymentDisputeNote(text: string): boolean {
  return PAYMENT_DISPUTE_PATTERN.test(text ?? "");
}

export interface ReviewPublicationInput {
  rating: number;
  comment: string;
  /** The contact reference matched the request/listing trail for this hunter. */
  verifiedMatch: boolean;
  /** Blacklist statuses already recorded against the reviewer's phone hash. */
  blacklistStatuses: readonly string[];
  /** Low-star reviews this phone hash already left (any hunter, last 30 days). */
  priorLowStarCount: number;
}

export interface ReviewPublicationDecision {
  status: ReviewStatus;
  /** Machine-readable reason a review is held; "" when published. */
  holdReason: string;
}

/**
 * Decides whether a review goes live. Order matters:
 *  1. Reviewers under an ACTIVE or DISPUTED client flag are always held, so a
 *     blacklisted client cannot retaliate with reviews. Their text is kept
 *     intact for the admin (see `redactContactDetails`).
 *  2. Without a matched contact reference the review is held, not published.
 *  3. Low-star reviews are held when they are a repeat from the same phone hash
 *     or when they describe a payment dispute. Those need a human to read them.
 *  4. Everything else is APPROVED automatically.
 */
export function decideReviewPublication(input: ReviewPublicationInput): ReviewPublicationDecision {
  if (input.blacklistStatuses.some((status) => status === "ACTIVE" || status === "DISPUTED")) {
    return { status: "HIDDEN", holdReason: "reviewer_under_client_flag" };
  }
  if (!input.verifiedMatch) {
    return { status: "HIDDEN", holdReason: "reference_not_matched" };
  }
  const lowStar = input.rating <= REVIEW_RULES.lowStarThreshold;
  if (lowStar && isPaymentDisputeNote(input.comment)) {
    return { status: "HIDDEN", holdReason: "payment_dispute_review" };
  }
  if (lowStar && input.priorLowStarCount >= 1) {
    return { status: "HIDDEN", holdReason: "repeat_low_star" };
  }
  return { status: "APPROVED", holdReason: "" };
}

export interface ReviewSubmissionLimits {
  /** Epoch ms of the most recent submission from this phone hash, or null. */
  lastSubmissionAt: number | null;
  /** Submissions from this phone hash inside the rolling window. */
  phoneWindowCount: number;
  /** Submissions addressed to this hunter in the last 24 hours. */
  scoutDayCount: number;
  now: number;
}

export type ReviewLimitDecision =
  | { allowed: true }
  | { allowed: false; code: "REVIEW_COOLDOWN" | "REVIEW_PHONE_CAP" | "REVIEW_SCOUT_CAP"; retryAfterSeconds: number; message: string };

/** Anti review-bombing gate. Runs before anything is written. */
export function checkReviewLimits(limits: ReviewSubmissionLimits): ReviewLimitDecision {
  if (limits.lastSubmissionAt !== null) {
    const elapsed = limits.now - limits.lastSubmissionAt;
    if (elapsed < REVIEW_RULES.cooldownMs) {
      const wait = Math.ceil((REVIEW_RULES.cooldownMs - elapsed) / 1000);
      return {
        allowed: false,
        code: "REVIEW_COOLDOWN",
        retryAfterSeconds: wait,
        message: "You have just sent a review. Please wait before sending another.",
      };
    }
  }
  if (limits.phoneWindowCount >= REVIEW_RULES.phoneCap) {
    return {
      allowed: false,
      code: "REVIEW_PHONE_CAP",
      retryAfterSeconds: Math.ceil(REVIEW_RULES.phoneWindowMs / 1000),
      message: `This phone number has reached the limit of ${REVIEW_RULES.phoneCap} reviews in 30 days.`,
    };
  }
  if (limits.scoutDayCount >= REVIEW_RULES.scoutDailyCap) {
    return {
      allowed: false,
      code: "REVIEW_SCOUT_CAP",
      retryAfterSeconds: 3600,
      message: "This hunter has reached today's review limit. Please try again tomorrow.",
    };
  }
  return { allowed: true };
}

/** `Jane Wanjiru Kiprop` → `Jane W.` Public reviews never show a full name. */
export function publicReviewerName(raw: string): string {
  const parts = (raw ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "Verified client";
  if (parts.length === 1) return parts[0].slice(0, 30);
  return `${parts[0].slice(0, 30)} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

/**
 * Public-facing comment text. Phone-number-like digit runs and e-mail
 * addresses are removed so reviews cannot be used to leak contacts. The
 * platform Till is the one exception. Payment-dispute wording is never
 * removed, because admins and clients both rely on it.
 */
export function redactContactDetails(text: string): string {
  return (text ?? "")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email removed]")
    .replace(/\+?\d[\d\s-]{5,}\d/g, (match) => {
      const digits = match.replace(/\D/g, "");
      if (digits.length < 7) return match;
      if (digits === PLATFORM_TILL_NUMBER) return match;
      return "[number removed]";
    });
}

/** Clamps a 1–5 rating from user input. Returns null when it is not a whole number in range. */
export function parseRatingInput(raw: unknown): number | null {
  const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  return value >= 1 && value <= 5 ? value : null;
}

/** Average to one decimal place (`4.3`). 0 when there are no reviews. */
export function roundRatingAverage(sum: number, count: number): number {
  if (!count || count <= 0) return 0;
  return Math.round((sum / count) * 10) / 10;
}

// ---------------------------------------------------------------------------
// Contact references (the "viewing / inquiry / contact" evidence)
// ---------------------------------------------------------------------------

/** Accepts a listing code (`ANR-ELD-001`) or a client-request code (`REQ-ELD-001`). */
export function normalizeContactReference(raw: unknown): { kind: "listing" | "request"; code: string } | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toUpperCase();
  if (/^ANR-ELD-\d{3,6}$/.test(code)) return { kind: "listing", code };
  if (/^REQ-ELD-\d{3,6}$/.test(code)) return { kind: "request", code };
  return null;
}

// ---------------------------------------------------------------------------
// Client blacklist
// ---------------------------------------------------------------------------

export interface BlacklistFlagInput {
  reason: unknown;
  notes: unknown;
  incidentRef: unknown;
}

export type BlacklistFlagValidation =
  | { ok: true; value: { reason: BlacklistReason; notes: string; incidentRef: string } }
  | { ok: false; error: string; field: string };

/**
 * A flag needs a reason and evidence: an incident note of at least 10
 * characters, or an incident reference of at least 3 characters (e.g. the
 * request code or a receipt number).
 */
export function validateBlacklistFlag(input: BlacklistFlagInput): BlacklistFlagValidation {
  const reason = typeof input.reason === "string" ? input.reason.trim().toUpperCase() : "";
  if (!(BLACKLIST_REASONS as readonly string[]).includes(reason)) {
    return { ok: false, field: "reason", error: "Choose a reason for the flag." };
  }
  const notes = typeof input.notes === "string" ? input.notes.trim() : "";
  const incidentRef = typeof input.incidentRef === "string" ? input.incidentRef.trim() : "";
  if (notes.length > 1000) return { ok: false, field: "notes", error: "Incident note is too long (1000 characters max)." };
  if (incidentRef.length > 80) return { ok: false, field: "incidentRef", error: "Incident reference is too long (80 characters max)." };
  if (notes.length < 10 && incidentRef.length < 3) {
    return {
      ok: false,
      field: "notes",
      error: "Add an incident note (at least 10 characters) or an incident reference such as a request code or receipt number.",
    };
  }
  return { ok: true, value: { reason: reason as BlacklistReason, notes, incidentRef } };
}

export type ClientCheckLevel = "clear" | "warning" | "blocked";

export interface ClientCheckSummary {
  level: ClientCheckLevel;
  /** True only for ACTIVE flags. Pending flags warn but never block alone. */
  blocking: boolean;
  message: string;
}

/**
 * Turns the statuses of a client's flags into what the booking/dispatch screen
 * shows. Reasons, notes and reporters are never included: scouts and staff see
 * only the level and a short explanation.
 */
export function summarizeClientCheck(statuses: readonly string[]): ClientCheckSummary {
  if (statuses.includes("ACTIVE")) {
    return {
      level: "blocked",
      blocking: true,
      message: "This client is on Ambua Nest's active blacklist. Do not book, unlock or dispatch without admin clearance.",
    };
  }
  if (statuses.includes("DISPUTED")) {
    return {
      level: "warning",
      blocking: false,
      message: "A flag against this client is disputed and under admin review. Confirm payment before proceeding.",
    };
  }
  if (statuses.includes("PENDING_REVIEW")) {
    return {
      level: "warning",
      blocking: false,
      message: "A scout has flagged this client for review. Confirm payment and the viewing terms before proceeding.",
    };
  }
  return { level: "clear", blocking: false, message: "" };
}

export type PitchBlacklistDecision =
  | { action: "allow"; level: "clear"; blocking: false; message: string }
  | { action: "warn"; level: "warning"; blocking: false; message: string }
  | { action: "block"; level: "blocked"; blocking: true; message: string };

/**
 * Blacklist gate for scout pitches on house requests (growth spec §1).
 * `ACTIVE` hard-blocks; `PENDING_REVIEW`/`DISPUTED` surface an amber warning
 * but never block the pitch. Reasons/notes/reporters are never included.
 */
export function decidePitchBlacklist(statuses: readonly string[]): PitchBlacklistDecision {
  const summary = summarizeClientCheck(statuses);
  if (summary.blocking) return { action: "block", level: "blocked", blocking: true, message: summary.message };
  if (summary.level === "warning") return { action: "warn", level: "warning", blocking: false, message: summary.message };
  return { action: "allow", level: "clear", blocking: false, message: "" };
}

export type BlacklistAction = "activate" | "dispute" | "clear";

export function nextBlacklistStatus(
  current: string,
  action: BlacklistAction
): { ok: true; status: BlacklistStatus } | { ok: false; error: string } {
  if (current === "CLEARED") return { ok: false, error: "A cleared flag is final." };
  if (action === "activate") {
    if (current === "PENDING_REVIEW" || current === "DISPUTED") return { ok: true, status: "ACTIVE" };
    return { ok: false, error: "Only a pending or disputed flag can be activated." };
  }
  if (action === "dispute") {
    if (current === "PENDING_REVIEW" || current === "ACTIVE") return { ok: true, status: "DISPUTED" };
    return { ok: false, error: "Only a pending or active flag can be disputed." };
  }
  return { ok: true, status: "CLEARED" };
}

/** A stable, non-reversible reference shown to admins instead of a raw hash. */
export function shortHash(hash: string): string {
  return (hash ?? "").slice(0, 10);
}
