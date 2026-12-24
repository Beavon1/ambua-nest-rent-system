/**
 * Platform (agency) billing — pure core.
 *
 * Everything in this file is deterministic and dependency-free (no database,
 * no environment secrets) so it can be unit-tested with `tsx --test` and
 * safely imported anywhere. The database/Daraja service lives in
 * `platform-billing.ts`; the HTTP guard helpers live with it too, except the
 * pure string/IP comparisons below.
 *
 * Domain vocabulary (`drizzle/0016` + `drizzle/0017`):
 *   payment_intents.status  PENDING | PAID | FAILED | EXPIRED | TIMED_OUT
 *   agency_invoices.status  PENDING | PAID | CANCELLED
 *   mpesa_transactions      MATCHED | UNMATCHED | IGNORED
 */
import crypto from "crypto";

/** Ambua Nest Realty's Buy Goods Till. Public information — safe to print. */
export const PLATFORM_TILL_DEFAULT = "9597373";
/** Registered name of the Till holder; printed on receipts/instructions. */
export const PLATFORM_TILL_OWNER_DEFAULT = "Beavon Atambo";

export type PaymentIntentStatus = "PENDING" | "PAID" | "FAILED" | "EXPIRED" | "TIMED_OUT";
export type AgencyInvoiceStatus = "PENDING" | "PAID" | "CANCELLED";
export type MpesaMatchStatus = "MATCHED" | "UNMATCHED" | "IGNORED";
export type PaymentIntentMethod = "stk_push" | "c2b_manual";
export type InvoiceKind = "subscription" | "boost" | "custom";

export const PAYMENT_INTENT_STATUSES: PaymentIntentStatus[] = [
  "PENDING",
  "PAID",
  "FAILED",
  "EXPIRED",
  "TIMED_OUT",
];

/**
 * Monthly KES price per plan tier — the server-side price list for
 * self-service subscription invoices. Mirrors `src/lib/plans.ts`
 * (`PLANS.priceLabel`) and the `agencies.monthly_plan_price` default; a
 * client-supplied amount is never trusted for a subscription invoice.
 */
export const PLAN_MONTHLY_PRICE_KES: Record<string, number> = {
  starter: 1000,
  pro: 2500,
  unlimited: 5000,
};

/** Unit ceilings applied when a paid subscription invoice activates a plan. */
export const PLAN_UNIT_LIMITS: Record<string, number> = {
  starter: 100,
  pro: 500,
  unlimited: 100000,
};

/** PENDING STK intents stop polling as payable after this long. */
export const INTENT_EXPIRY_MS = 30 * 60 * 1000;

const REFERENCE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomSuffix(length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += REFERENCE_ALPHABET[crypto.randomInt(0, REFERENCE_ALPHABET.length)];
  }
  return out;
}

/** `YYMM` in East Africa Time (Kenya keeps a fixed +03:00 offset). */
export function referenceYearMonth(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "2-digit",
    month: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}${get("month")}`;
}

/** Display invoice reference, e.g. `ANR-INV-2612-8XK4P9`. */
export function generateInvoiceReference(date: Date = new Date()): string {
  return `ANR-INV-${referenceYearMonth(date)}-${randomSuffix(6)}`;
}

/**
 * Payment reference, exactly 12 chars (`ANB2612K7X9Q`): short enough to be
 * Daraja's AccountReference on an STK Push to a Till and to be typed as the
 * BillRefNumber/account reference on a manual Till payment. Collisions are
 * retried by the caller against the UNIQUE index.
 */
export function generatePaymentReference(date: Date = new Date()): string {
  return `ANB${referenceYearMonth(date)}${randomSuffix(5)}`;
}

/** Receipt number minted when an invoice is settled, e.g. `ANR-RCT-2612-…`. */
export function generateReceiptNumber(date: Date = new Date()): string {
  return `ANR-RCT-${referenceYearMonth(date)}-${randomSuffix(6)}`;
}

/** Canonical form for reference/BillRef comparisons. */
export function normalizeReference(raw: string | null | undefined): string {
  return (raw ?? "").trim().toUpperCase().replace(/[\s-]+/g, "");
}

/** Canonical M-Pesa receipt/code form (no spaces, upper-case). */
export function normalizeReceiptNumber(raw: string | null | undefined): string {
  return (raw ?? "").trim().toUpperCase().replace(/\s+/g, "");
}

/** Round to cents once, at the boundary; money is never compared raw. */
export function roundMoney(value: number): number {
  const amount = Math.round((Number(value) || 0) * 100) / 100;
  return Number.isFinite(amount) ? amount : 0;
}

function toCents(value: number): number {
  return Math.round((Number(value) || 0) * 100);
}

/** Exact-or-better settlement check (1 cent of rounding tolerance). */
export function amountsEqual(a: number, b: number): boolean {
  return Math.abs(toCents(a) - toCents(b)) <= 1;
}

/** True when what arrived settles what was owed (overpayment allowed). */
export function coversAmount(expected: number, received: number): boolean {
  return toCents(received) >= toCents(expected) - 1;
}

/** Timing-safe string equality for the callback token (length-safe). */
export function timingSafeStringEqual(a: string, b: string): boolean {
  const left = Buffer.from(a ?? "");
  const right = Buffer.from(b ?? "");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function ipv4ToInt(value: string): number | null {
  const parts = value.trim().split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    result = result * 256 + octet;
  }
  return result;
}

/**
 * Optional webhook IP allowlist check. Entries are exact IPv4 addresses or
 * CIDRs (`197.248.0.0/16`). Safaricom's egress ranges rotate and are not
 * published as a stable list, so this guard is OFF unless the operator sets
 * `MPESA_CALLBACK_ALLOWED_IPS` — the shared-secret token URL is the primary
 * guard (see docs/platform-billing.md). Returns true for an empty allowlist.
 */
export function ipMatchesAllowlist(
  ip: string | null | undefined,
  allowlist: string[]
): boolean {
  const clean = (ip ?? "").trim().replace(/^::ffff:/, "");
  if (allowlist.length === 0) return true;
  if (!clean) return false;
  const ipInt = ipv4ToInt(clean);
  if (ipInt === null) {
    // IPv6 / hostname forms: exact-match only.
    return allowlist.some((entry) => entry.trim() === clean);
  }
  for (const rawEntry of allowlist) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const [base, prefixRaw] = entry.split("/");
    const baseInt = ipv4ToInt(base);
    if (baseInt === null) continue;
    const prefix = prefixRaw === undefined ? 32 : Number(prefixRaw);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) continue;
    if (prefix === 0) return true;
    const mask = prefix === 32 ? 0xffffffff : (~0 << (32 - prefix)) >>> 0;
    if ((ipInt & mask) === (baseInt & mask)) return true;
  }
  return false;
}

/**
 * Daraja C2B `TransTime` (`YYYYMMDDHHmmss`, East Africa Time) → instant.
 * Returns null for anything unparseable rather than guessing UTC.
 */
export function darajaTransTimeToDate(
  value: string | number | null | undefined
): Date | null {
  const raw = String(value ?? "").trim();
  if (/^\d{14}$/.test(raw)) {
    const year = Number(raw.slice(0, 4));
    const month = Number(raw.slice(4, 6));
    const day = Number(raw.slice(6, 8));
    const hour = Number(raw.slice(8, 10));
    const minute = Number(raw.slice(10, 12));
    const second = Number(raw.slice(12, 14));
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) {
      return null;
    }
    // EAT is UTC+3 year-round: store the instant, display converts back.
    return new Date(Date.UTC(year, month - 1, day, hour - 3, minute, second));
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const date = new Date(raw);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

export interface ParsedStkCallback {
  merchantRequestId: string;
  checkoutRequestId: string;
  resultCode: string;
  resultDesc: string;
  mpesaReceiptNumber: string;
  amount: number;
  phone: string;
  /** Epoch-millis TransactionDate from Daraja, when present. */
  transTime: Date | null;
}

/**
 * Parses a Daraja Lipa Na M-Pesa Online callback body. Pure: callers log the
 * raw payload first, then act on this shape. Amount/phone stay ""/0 when
 * Daraja omits the metadata (every non-zero result).
 */
export function parseStkCallbackBody(body: unknown): ParsedStkCallback {
  const root = (body ?? {}) as {
    Body?: {
      stkCallback?: {
        MerchantRequestID?: string;
        CheckoutRequestID?: string;
        ResultCode?: number | string;
        ResultDesc?: string;
        CallbackMetadata?: { Item?: Array<{ Name?: string; Value?: string | number }> };
      };
    };
  };
  const callback = root.Body?.stkCallback;
  const items = callback?.CallbackMetadata?.Item ?? [];
  const read = (name: string) =>
    String(items.find((item) => item?.Name === name)?.Value ?? "").trim();
  const transDateRaw = read("TransactionDate");
  const epoch = /^\d{13}$/.test(transDateRaw) ? Number(transDateRaw) : NaN;
  return {
    merchantRequestId: String(callback?.MerchantRequestID ?? "").trim(),
    checkoutRequestId: String(callback?.CheckoutRequestID ?? "").trim(),
    resultCode: String(callback?.ResultCode ?? "").trim(),
    resultDesc: String(callback?.ResultDesc ?? "").trim(),
    mpesaReceiptNumber: normalizeReceiptNumber(read("MpesaReceiptNumber")),
    amount: roundMoney(Number(read("Amount")) || 0),
    phone: read("PhoneNumber"),
    transTime: Number.isFinite(epoch) ? new Date(epoch) : null,
  };
}

export interface ParsedC2bPayload {
  transId: string;
  amount: number;
  phone: string;
  senderName: string;
  billRefNumber: string;
  businessShortCode: string;
  transTime: Date | null;
}

/** Parses a Daraja C2B validation/confirmation body (same shape for both). */
export function parseC2bBody(body: unknown): ParsedC2bPayload {
  const root = (body ?? {}) as {
    TransID?: string;
    TransTime?: string | number;
    TransAmount?: string | number;
    BusinessShortCode?: string;
    BillRefNumber?: string;
    MSISDN?: string;
    FirstName?: string;
    MiddleName?: string;
    LastName?: string;
  };
  const amountRaw = String(root.TransAmount ?? "").replace(/,/g, "").trim();
  return {
    transId: normalizeReceiptNumber(String(root.TransID ?? "")),
    amount: roundMoney(Number(amountRaw) || 0),
    phone: String(root.MSISDN ?? "").trim(),
    senderName: [root.FirstName, root.MiddleName, root.LastName]
      .filter(Boolean)
      .join(" ")
      .trim()
      .slice(0, 120),
    billRefNumber: String(root.BillRefNumber ?? "").trim(),
    businessShortCode: String(root.BusinessShortCode ?? "").trim(),
    transTime: darajaTransTimeToDate(root.TransTime),
  };
}

/** Human label for an intent status (admin lists, receipts, toasts). */
export function intentStatusLabel(status: string): string {
  switch (status) {
    case "PAID":
      return "Paid";
    case "FAILED":
      return "Failed";
    case "EXPIRED":
      return "Expired";
    case "TIMED_OUT":
      return "Timed out";
    default:
      return "Pending";
  }
}

/** Human label for an invoice status. */
export function invoiceStatusLabel(status: string): string {
  switch (status) {
    case "PAID":
      return "Paid";
    case "CANCELLED":
      return "Cancelled";
    default:
      return "Pending";
  }
}
