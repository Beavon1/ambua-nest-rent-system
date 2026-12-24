/**
 * Pure commission-ledger rules (no database, no Node-only imports) so they can
 * be unit tested and shared with the client paste preview.
 *
 * Ledger model
 *   COMMISSION_DUE       A receivable: the landlord owes the agency the amount
 *                        on the statement (commission, plus approved expenses
 *                        for direct-to-landlord plots). One per plot and month.
 *   COMMISSION_RECEIVED  Money the landlord paid into Till 9597373 against that
 *                        receivable. One per pasted M-Pesa proof.
 *
 * Direction comes ONLY from the entry type. The balance is computed from the
 * due amount and the matched receipts. Nothing here reads a landlord, tenant or
 * "counterparty" flag, so a landlord is never assumed to be credit-only.
 *
 * An invoice is SETTLED only when matched receipts cover the amount to the cent.
 * A short total is PARTIAL and an excess is OVERPAID; both are flagged for
 * review rather than silently closed.
 */
import type { ParsedMpesaSms } from "./mpesa-parse";
import { roundMoney } from "./payment-allocation";

export const COMMISSION_DUE = "COMMISSION_DUE" as const;
export const COMMISSION_RECEIVED = "COMMISSION_RECEIVED" as const;
export type CommissionEntryType = typeof COMMISSION_DUE | typeof COMMISSION_RECEIVED;

/** Label stamped on a month that is fully covered by receipts. */
export const COMMISSION_STAMP_LABEL = "COMMISSION PAID — VERIFIED BY AMBUA NEST REALTY";
/** Label stamped while a month is only part-paid. */
export const COMMISSION_PART_STAMP_LABEL = "COMMISSION PART-PAID — BALANCE OUTSTANDING";

/** Which way the money is owed for an entry type. */
export function directionOf(entryType: CommissionEntryType): "LANDLORD_OWES_AGENCY" | "AGENCY_CREDIT" {
  return entryType === COMMISSION_DUE ? "LANDLORD_OWES_AGENCY" : "AGENCY_CREDIT";
}

/** Money tolerance: a cent either way is still "covered". */
const CENT = 0.005;

export type BalanceStatus = "OPEN" | "PARTIAL" | "SETTLED" | "OVERPAID" | "NOTHING_DUE";

export interface CommissionBalance {
  dueAmount: number;
  receivedAmount: number;
  /** Still owed by the landlord (never negative). */
  outstanding: number;
  /** Received beyond the due amount (never negative). */
  overpaid: number;
  status: BalanceStatus;
  /** Only true when receipts cover the due amount. */
  settled: boolean;
  needsReview: boolean;
  reviewReasons: string[];
}

/**
 * The balance of one invoice from its due amount and matched receipt amounts.
 * Receipts flagged as duplicates must be removed by the caller.
 */
export function commissionBalance(input: {
  due: number;
  receipts: Array<{ amount: number }>;
}): CommissionBalance {
  const dueAmount = roundMoney(Math.max(Number(input.due) || 0, 0));
  const receivedAmount = roundMoney(
    input.receipts.reduce((sum, receipt) => sum + (Number(receipt.amount) || 0), 0)
  );
  const reviewReasons: string[] = [];

  if (dueAmount <= CENT) {
    // Money arriving against a month that owes nothing is never silently kept.
    const needsReview = receivedAmount > CENT;
    if (needsReview) {
      reviewReasons.push(
        "Money received but no commission is calculated for this month (no approved rent is recorded). Check the rent records; the receipt is kept for review."
      );
    }
    return {
      dueAmount,
      receivedAmount,
      outstanding: 0,
      overpaid: receivedAmount,
      status: "NOTHING_DUE",
      settled: false,
      needsReview,
      reviewReasons,
    };
  }

  const difference = roundMoney(receivedAmount - dueAmount);
  if (difference > CENT) {
    reviewReasons.push(`Overpaid by KES ${difference.toLocaleString("en-KE", { minimumFractionDigits: 2 })}.`);
    return {
      dueAmount,
      receivedAmount,
      outstanding: 0,
      overpaid: difference,
      status: "OVERPAID",
      settled: true,
      needsReview: true,
      reviewReasons,
    };
  }

  const outstanding = roundMoney(Math.max(dueAmount - receivedAmount, 0));
  if (outstanding <= CENT) {
    return {
      dueAmount,
      receivedAmount,
      outstanding: 0,
      overpaid: 0,
      status: "SETTLED",
      settled: true,
      needsReview: false,
      reviewReasons,
    };
  }

  if (receivedAmount <= CENT) {
    return {
      dueAmount,
      receivedAmount: 0,
      outstanding,
      overpaid: 0,
      status: "OPEN",
      settled: false,
      needsReview: false,
      reviewReasons,
    };
  }

  reviewReasons.push(`Part payment: KES ${outstanding.toLocaleString("en-KE", { minimumFractionDigits: 2 })} still due.`);
  return {
    dueAmount,
    receivedAmount,
    outstanding,
    overpaid: 0,
    status: "PARTIAL",
    settled: false,
    needsReview: true,
    reviewReasons,
  };
}

/** A stored receipt row, as far as the ledger rules need to see it. */
export interface ReceiptFact {
  agencyId: string;
  plotId: string;
  billingPeriod: string;
  mpesaCode: string;
  amount: number;
  entryType?: string | null;
  matchStatus?: string | null;
}

/**
 * Receipts that count toward the balance of one plot and month of one agency.
 * Rows from another agency or plot never count (anti-IDOR), and neither do
 * duplicates or rows that are not COMMISSION_RECEIVED entries.
 */
export function countableReceipts<T extends ReceiptFact>(
  rows: T[],
  scope: { agencyId: string; plotId: string; billingPeriod: string }
): T[] {
  return rows.filter(
    (row) =>
      row.agencyId === scope.agencyId &&
      row.plotId === scope.plotId &&
      row.billingPeriod === scope.billingPeriod &&
      (row.entryType ?? COMMISSION_RECEIVED) === COMMISSION_RECEIVED &&
      (row.matchStatus ?? "") !== "duplicate"
  );
}

/** Canonical form used to recognise the same SMS pasted twice. */
export function normalizeMessageForHash(raw: string): string {
  return (raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export interface ReplayCheck {
  duplicate: boolean;
  /** Why it was treated as a replay: the same M-Pesa code or the same message. */
  reason: "" | "same_code" | "same_message";
}

/**
 * Replay detection. A proof is a replay when its M-Pesa code is already on file
 * for this agency, or when the same message text was already stored. Hash
 * matching catches a copy whose code was typed in differently.
 */
export function detectReplay(input: {
  mpesaCode: string;
  messageHash: string;
  existing: Array<{ mpesaCode: string; messageHash: string }>;
}): ReplayCheck {
  const code = (input.mpesaCode ?? "").toUpperCase();
  if (code && input.existing.some((row) => (row.mpesaCode ?? "").toUpperCase() === code)) {
    return { duplicate: true, reason: "same_code" };
  }
  if (
    input.messageHash &&
    input.existing.some((row) => row.messageHash && row.messageHash === input.messageHash)
  ) {
    return { duplicate: true, reason: "same_message" };
  }
  return { duplicate: false, reason: "" };
}

/** Name words of 3+ letters, upper-cased, so "Benedict Nyatangi" and "BENEDICT" compare cleanly. */
function nameWords(name: string): string[] {
  return (name ?? "")
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((word) => word.length >= 3);
}

export interface MessageHints {
  /** Payer or greeting name taken from the message, or "" when unknown or it is the agency itself. */
  landlordHint: string;
  /** Account or unit the payer typed in, or "". */
  propertyHint: string;
  /** true / false when the message names or contradicts the landlord; null when it says nothing. */
  landlordMatch: boolean | null;
  /** true / false when the message names or contradicts the property; null when it says nothing. */
  propertyMatch: boolean | null;
}

/**
 * Landlord and property hints from a pasted message. A hint only ever flags a
 * receipt for review; it never decides which invoice a receipt is booked to.
 *
 * `ownNames` are the agency's own names (the Till holder, the agency name), so
 * "paid to BEAVON ATAMBO" is not mistaken for the payer.
 */
export function matchMessageHints(input: {
  /** Works with both the SMS parser output and the server wrapper, which has no greeting. */
  parsed: Pick<ParsedMpesaSms, "senderName" | "accountReference" | "normalizedText"> & {
    greetingName?: string;
  };
  landlordName: string;
  plotName: string;
  plotId: string;
  ownNames?: string[];
}): MessageHints {
  const text = (input.parsed.normalizedText ?? "").toUpperCase();
  const ownWords = new Set((input.ownNames ?? []).flatMap((name) => nameWords(name)));
  const rawHint = (input.parsed.senderName || input.parsed.greetingName || "").trim();
  const hintWords = nameWords(rawHint);
  const isOwn = hintWords.length > 0 && hintWords.every((word) => ownWords.has(word));
  const landlordHint = isOwn ? "" : rawHint;

  const landlordWords = nameWords(input.landlordName);
  let landlordMatch: boolean | null = null;
  if (landlordWords.length > 0) {
    const textWords = new Set(text.split(/[^A-Z]+/));
    const named = landlordWords.every((word) => textWords.has(word));
    const hintMatches = landlordHint
      ? nameWords(landlordHint).some((word) => landlordWords.includes(word))
      : false;
    if (named || hintMatches) landlordMatch = true;
    else if (landlordHint) landlordMatch = false;
  }

  const propertyHint = (input.parsed.accountReference ?? "").trim();
  const normalizedHint = propertyHint.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const plotNameKey = (input.plotName ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const plotIdKey = (input.plotId ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  let propertyMatch: boolean | null = null;
  if (plotNameKey && text.replace(/[^A-Z0-9]/g, "").includes(plotNameKey)) propertyMatch = true;
  else if (normalizedHint) {
    propertyMatch = normalizedHint === plotNameKey || normalizedHint === plotIdKey;
  }

  return { landlordHint, propertyHint, landlordMatch, propertyMatch };
}

/** Review reasons for a receipt that does not fit cleanly, beyond the balance itself. */
export function hintReviewReasons(hints: MessageHints): string[] {
  const reasons: string[] = [];
  if (hints.landlordMatch === false) {
    reasons.push(`Message names ${hints.landlordHint || "another payer"}, not the landlord on this plot.`);
  }
  if (hints.propertyMatch === false) {
    reasons.push(`Message points to property "${hints.propertyHint}", not this plot.`);
  }
  return reasons;
}

/** Match status recorded on a new receipt, judged against the balance it lands on. */
export function receiptMatchStatus(input: {
  due: number;
  priorReceived: number;
  amount: number;
}): "matched" | "partial" | "overpaid" {
  const after = roundMoney(input.priorReceived + input.amount);
  const due = roundMoney(Math.max(input.due, 0));
  if (after - due > CENT) return "overpaid";
  if (due - after > CENT) return "partial";
  return "matched";
}
