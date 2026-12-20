/**
 * Utility payment proof — pasted M-Pesa confirmation SMS for water bills and
 * end-of-month postpaid power bills (prepaid units are excluded upstream).
 *
 * Wraps the existing `parseMpesaMessage` and adds what a utility bill needs:
 *
 *   • the DESTINATION of the money (KPLC Paybill 888888 + account, ELDOWAS /
 *     water Paybill, or the agency/landlord utility rail) as printed in the
 *     confirmation, so the bill itself carries proof of where the tenant paid;
 *   • a verification verdict against the billed amount:
 *       verified_full    — paid exactly what was billed
 *       partial_payment  — paid less than billed (balance remains)
 *       overpaid         — paid more than billed (credit / reconcile)
 *       duplicate        — this tx_code was already credited (blocked)
 *       amount_mismatch  — the SMS amount disagrees with the amount the
 *                          operator expected — flagged for review
 *
 * Duplicate `tx_code` protection itself is enforced in the database (partial
 * unique index `uq_utility_payment_proof_tx`); this module classifies, the
 * caller persists.
 */
import { normalizeMpesaCode } from "./format";
import { parseMpesaMessage } from "./mpesa";

export type ProofStatus =
  | "verified_full"
  | "partial_payment"
  | "overpaid"
  | "duplicate"
  | "amount_mismatch";

export const PROOF_STATUSES: ProofStatus[] = [
  "verified_full",
  "partial_payment",
  "overpaid",
  "duplicate",
  "amount_mismatch",
];

export function isProofStatus(value: unknown): value is ProofStatus {
  return typeof value === "string" && (PROOF_STATUSES as string[]).includes(value);
}

export const PROOF_STATUS_LABELS: Record<ProofStatus, string> = {
  verified_full: "Verified — full payment",
  partial_payment: "Partial payment",
  overpaid: "Overpaid",
  duplicate: "Duplicate code",
  amount_mismatch: "Amount mismatch",
};

/**
 * Well-known utility Paybills. Anything paid here is a utility payment, not
 * rent, so the proof can be filed against the right bill — and the tenant's
 * message can name the destination the money actually reached.
 */
export const UTILITY_PAYBILLS: Record<
  string,
  { label: string; kind: UtilityDestinationKind }
> = {
  // KPLC prepaid tokens (the meter top-up paybill).
  "888880": { label: "KPLC Prepaid", kind: "kplc_prepaid" },
  // KPLC postpaid bills.
  "888888": { label: "KPLC Postpaid", kind: "kplc_postpaid" },
  // ELDOWAS — Eldoret water & sewerage (the agency's water paybill).
  "174377": { label: "ELDOWAS", kind: "water" },
  "555700": { label: "ELDOWAS", kind: "water" },
};

export type UtilityDestinationKind =
  | "kplc_prepaid"
  | "kplc_postpaid"
  | "water"
  | "agency"
  | "unknown";

export interface ParsedUtilityProof {
  txCode: string;
  amount: number;
  payerName: string;
  payerPhone: string;
  /** `YYYY-MM-DD` of the payment. */
  paidAt: string;
  /**
   * Where the money went, exactly as the SMS states it — e.g.
   * `888888 / 1234567890`, `ELDOWAS / KOKWAS-3`, or a bare Paybill/account.
   */
  destinationAccount: string;
  /** Human name of that destination (`KPLC Prepaid`, `ELDOWAS`, agency). */
  destinationLabel: string;
  /** What kind of utility rail the money reached. */
  destinationKind: UtilityDestinationKind;
  /** Account reference the payer typed, when present. */
  accountReference: string;
  /** KPLC 20-digit token printed on a prepaid confirmation, digits only. */
  tokenNo: string;
  /** kWh the token(s) bought, when the confirmation states it. */
  tokenUnits: number;
  messageHash: string;
}

/**
 * Paybill / destination extraction on top of the generic M-Pesa parser.
 * Safaricom wordings differ ("paid to 888888 for account X", "to 174377 for
 * account Y", "Buy Goods…"), so each shape is tried in order.
 */
function extractDestination(text: string, accountReference: string): string {
  const paybill = text.match(
    /\b(?:paybill|paid\s+to|to|business\s+no\.?)\s*[:#-]?\s*(\d{5,7})\b/i
  );
  const businessNo = paybill?.[1] ?? "";
  const account =
    accountReference ||
    text.match(/\bfor\s+account\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9/_.-]{2,31})/i)?.[1] ||
    text.match(/\bacc(?:ount)?\.?\s*(?:no\.?|number|ref\.?)?\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9/_.-]{2,31})/i)?.[1] ||
    "";

  if (businessNo && account) return `${businessNo} / ${account}`;
  if (businessNo) return businessNo;
  if (account) return account;
  return "";
}

/** Named rails recognised in free text when no paybill number is printed. */
const DESTINATION_NAME_PATTERNS: Array<{
  pattern: RegExp;
  label: string;
  kind: UtilityDestinationKind;
}> = [
  { pattern: /kplc\s*prepaid/i, label: "KPLC Prepaid", kind: "kplc_prepaid" },
  { pattern: /kplc\s*postpaid/i, label: "KPLC Postpaid", kind: "kplc_postpaid" },
  { pattern: /eldowas/i, label: "ELDOWAS", kind: "water" },
  { pattern: /\bkplc\b/i, label: "KPLC", kind: "kplc_postpaid" },
  { pattern: /water\s*(?:company|services?)/i, label: "Water", kind: "water" },
];

function classifyDestination(
  text: string,
  businessNo: string,
  account: string
): { label: string; kind: UtilityDestinationKind } {
  const known = businessNo ? UTILITY_PAYBILLS[businessNo] : undefined;
  if (known) return { label: known.label, kind: known.kind };

  for (const entry of DESTINATION_NAME_PATTERNS) {
    if (entry.pattern.test(text)) {
      return { label: entry.label, kind: entry.kind };
    }
  }
  if (businessNo) return { label: `Paybill ${businessNo}`, kind: "agency" };
  if (account) return { label: "Agency utility account", kind: "agency" };
  return { label: "", kind: "unknown" };
}

/** `Token: 1234 5678 9012 3456 7890` → `12345678901234567890`. */
function extractToken(text: string): string {
  const match = text.match(
    /token\s*(?:no\.?|number)?\s*[:#=-]?\s*((?:\d{4}[\s-]?){4,5}\d?)/i
  );
  if (!match) return "";
  const digits = match[1].replace(/\D/g, "");
  return digits.length >= 16 ? digits.slice(0, 20) : "";
}

/** `Units: 5.6kWh` / `5.6 units` → 5.6. */
function extractTokenUnits(text: string): number {
  const match = text.match(
    /(?:units?|kwh)\s*[:#=-]?\s*([\d]+(?:\.[\d]+)?)\s*(?:kwh|units?)?/i
  );
  if (match) {
    const value = Number(match[1]);
    if (Number.isFinite(value) && value > 0) return Math.round(value * 1000) / 1000;
  }
  const reverse = text.match(/([\d]+(?:\.[\d]+)?)\s*kwh/i);
  if (reverse) {
    const value = Number(reverse[1]);
    if (Number.isFinite(value) && value > 0) return Math.round(value * 1000) / 1000;
  }
  return 0;
}

/**
 * Parses a forwarded M-Pesa confirmation SMS for a utility bill.
 * Returns `null` when no transaction code could be read — the caller must
 * reject those instead of storing an unverifiable "proof".
 */
export function parseUtilityProofSms(rawMessage: string): ParsedUtilityProof | null {
  const parsed = parseMpesaMessage(rawMessage);
  const txCode = normalizeMpesaCode(parsed.mpesaCode);
  if (!txCode) return null;

  const accountReference = (parsed.accountReference ?? "").trim();
  const destinationAccount = extractDestination(parsed.normalizedText, accountReference);
  const businessNo = destinationAccount.match(/^(\d{5,7})\b/)?.[1] ?? "";
  const destination = classifyDestination(
    parsed.normalizedText,
    businessNo,
    accountReference
  );

  return {
    txCode,
    amount: Math.round((Number(parsed.amount) || 0) * 100) / 100,
    payerName: (parsed.senderName ?? "").trim(),
    payerPhone: (parsed.senderPhone ?? "").trim(),
    paidAt: parsed.paymentDate,
    destinationAccount,
    destinationLabel: destination.label,
    destinationKind: destination.kind,
    accountReference,
    tokenNo: extractToken(parsed.normalizedText),
    tokenUnits: extractTokenUnits(parsed.normalizedText),
    messageHash: parsed.messageHash,
  };
}

/**
 * Does the destination the money reached make sense for the bill it is being
 * filed against? A water bill settled through the KPLC postpaid paybill is a
 * warning an operator must see (the money may have gone to the wrong meter),
 * while an unknown rail is perfectly normal for an agency-collected utility.
 */
export function destinationWarning(
  kind: "water" | "power",
  destinationKind: UtilityDestinationKind
): string {
  if (destinationKind === "unknown" || destinationKind === "agency") return "";
  if (kind === "water") {
    return destinationKind === "water"
      ? ""
      : `This confirmation was paid to a ${destinationKind === "kplc_prepaid" ? "KPLC prepaid" : "KPLC"} rail, not the water account — check before crediting.`;
  }
  return destinationKind === "water"
    ? "This confirmation was paid to a water account, not the KPLC meter — check before crediting."
    : "";
}

export interface ProofClassification {
  status: ProofStatus;
  /** Running total credited to the bill after this proof. */
  paidTotal: number;
  /** Remaining balance after this proof (0 when settled or overpaid). */
  balance: number;
}

/**
 * Verifies the pasted proof against the billed amount.
 *
 * @param billedAmount   what the tenant owes for this bill (share / reading)
 * @param paidBefore     already-credited total on this bill
 * @param proofAmount    amount read from the SMS
 * @param expectedAmount optional amount the operator expected — when it
 *                       disagrees with the SMS the verdict is `amount_mismatch`
 *                       (still credited; the SMS is the source of truth, but a
 *                       human must look at it)
 * @param duplicate      true when this tx_code already exists for the agency
 */
export function classifyUtilityProof(input: {
  billedAmount: number;
  paidBefore: number;
  proofAmount: number;
  expectedAmount?: number | null;
  duplicate?: boolean;
}): ProofClassification {
  const billed = Math.max(0, Math.round((Number(input.billedAmount) || 0) * 100) / 100);
  const before = Math.max(0, Math.round((Number(input.paidBefore) || 0) * 100) / 100);
  const proof = Math.max(0, Math.round((Number(input.proofAmount) || 0) * 100) / 100);
  const paidTotal = Math.round((before + proof) * 100) / 100;

  if (input.duplicate) {
    return { status: "duplicate", paidTotal: before, balance: Math.max(0, billed - before) };
  }

  const expected = input.expectedAmount;
  if (
    expected !== undefined &&
    expected !== null &&
    Math.abs(Math.round(expected * 100) / 100 - proof) > 0.009
  ) {
    return {
      status: "amount_mismatch",
      paidTotal,
      balance: Math.max(0, billed - paidTotal),
    };
  }

  const balance = Math.round((billed - paidTotal) * 100) / 100;
  if (balance < -0.009) {
    return { status: "overpaid", paidTotal, balance: 0 };
  }
  if (balance > 0.009) {
    return { status: "partial_payment", paidTotal, balance };
  }
  return { status: "verified_full", paidTotal, balance: 0 };
}
