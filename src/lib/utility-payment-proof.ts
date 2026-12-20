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
  /** Account reference the payer typed, when present. */
  accountReference: string;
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

/**
 * Parses a forwarded M-Pesa confirmation SMS for a utility bill.
 * Returns `null` when no transaction code could be read — the caller must
 * reject those instead of storing an unverifiable "proof".
 */
export function parseUtilityProofSms(rawMessage: string): ParsedUtilityProof | null {
  const parsed = parseMpesaMessage(rawMessage);
  const txCode = normalizeMpesaCode(parsed.mpesaCode);
  if (!txCode) return null;

  return {
    txCode,
    amount: Math.round((Number(parsed.amount) || 0) * 100) / 100,
    payerName: (parsed.senderName ?? "").trim(),
    payerPhone: (parsed.senderPhone ?? "").trim(),
    paidAt: parsed.paymentDate,
    destinationAccount: extractDestination(parsed.normalizedText, parsed.accountReference),
    accountReference: (parsed.accountReference ?? "").trim(),
    messageHash: parsed.messageHash,
  };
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
