/**
 * Platform billing security core — pure, deterministic, dependency-free.
 *
 * Controls implemented here (and enforced by the service/route/middleware
 * layers that import it):
 *
 *   * `MPESA_BILLING_KILL_SWITCH` — immediate pause on STK Push initiation and
 *     C2B/STK auto-settlement, without blocking the manual review queue.
 *   * Strict canonical `254XXXXXXXXX` phone normalization, SHA-256 phone
 *     hashing for PII-safe C2B lookup, and log masking.
 *   * Exact-amount auto-settlement: partial and overpaid callbacks are flagged
 *     for admin review instead of auto-closing invoices.
 *   * Explicit rejection of client-supplied payment amount/currency/Till/daraja
 *     identifiers on `POST /api/payments/stk-push`.
 *   * CORS origin lock to the two official Ambua Nest Realty hosts.
 *   * SSRF guard for Daraja callback URLs and reminder gateway URLs.
 *   * Agency-scope decision helper for anti-IDOR assertions.
 */
import crypto from "crypto";
import { ipMatchesAllowlist } from "./platform-billing-core";
import {
  ALLOWED_CORS_ORIGINS,
  corsHeadersForOrigin,
  isAllowedOrigin,
  isBillingKillSwitch,
} from "./platform-billing-edge-security";

export {
  ALLOWED_CORS_ORIGINS,
  corsHeadersForOrigin,
  isAllowedOrigin,
  isBillingKillSwitch,
};

/** Hosts permitted as outbound Daraja/reminder destinations by default. */
const DEFAULT_OUTBOUND_HOSTS = [
  "portal.ambuanestrealty.co.ke",
  "www.ambuanestrealty.co.ke",
  "api.safaricom.co.ke",
  "sandbox.safaricom.co.ke",
] as const;

/** Hosts permitted for local development / simulator testing. */
const DEV_ALLOWED_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "host.docker.internal"]);

export type SettlementDecisionReason =
  | "exact"
  | "partial_payment"
  | "overpayment_review"
  | "amount_mismatch";

export interface SettlementDecision {
  /** True only when received equals the invoice amount to the cent. */
  autoSettle: boolean;
  reason: SettlementDecisionReason;
  shortfall: number;
  excess: number;
}

function toCents(value: number): number {
  return Math.round((Number(value) || 0) * 100);
}

/**
 * Exact-or-within-one-cent settlement decision. Both partial payments and
 * overpayments are held in `mpesa_transactions` as UNMATCHED for platform-owner
 * review; neither auto-closes an invoice.
 */
export function evaluateSettlementAmount(expected: number, received: number): SettlementDecision {
  const due = toCents(expected);
  const paid = toCents(received);
  const delta = paid - due;
  const shortfall = delta < 0 ? Math.abs(delta) / 100 : 0;
  const excess = delta > 0 ? delta / 100 : 0;
  if (Math.abs(delta) <= 1) {
    return { autoSettle: true, reason: "exact", shortfall: 0, excess: 0 };
  }
  if (delta < 0) {
    return { autoSettle: false, reason: "partial_payment", shortfall, excess: 0 };
  }
  return { autoSettle: false, reason: "overpayment_review", shortfall: 0, excess };
}

/** Client fields that must never be accepted on an STK Push request. */
export const FORBIDDEN_CLIENT_PAYMENT_FIELDS = [
  "amount",
  "currency",
  "till",
  "businessShortCode",
  "partyB",
  "accountReference",
  "checkoutRequestId",
  "merchantRequestId",
  "status",
  "mpesaReceiptNumber",
] as const;

/** Returns the forbidden payment fields present in a client payload. */
export function forbiddenClientPaymentFields(body: unknown): string[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  const record = body as Record<string, unknown>;
  return FORBIDDEN_CLIENT_PAYMENT_FIELDS.filter((field) => record[field] !== undefined);
}

/**
 * Strict Kenyan MSISDN → `254XXXXXXXXX`. Unlike `normalizeKenyanPhone`, this
 * rejects anything that is not an exact 12-digit Kenyan number so Daraja never
 * receives an unnormalized PartyA/PhoneNumber.
 */
export function canonicalKenyanMsisdn(raw: string | null | undefined): string {
  const cleaned = (raw ?? "").trim().replace(/[\s()-]/g, "");
  if (!cleaned) return "";
  let digits = cleaned.startsWith("+") ? cleaned.slice(1) : cleaned;
  if (digits.startsWith("00254")) digits = digits.slice(2);
  if (digits.startsWith("254") && digits.length === 12) {
    // accept as-is
  } else if (digits.startsWith("0") && digits.length === 10) {
    digits = `254${digits.slice(1)}`;
  } else if (/^[17]\d{8}$/.test(digits)) {
    digits = `254${digits}`;
  }
  return /^254[17]\d{8}$/.test(digits) ? digits : "";
}

/** SHA-256 of the canonical `254XXXXXXXXX` phone — PII-safe equality lookup. */
export function phoneHash(raw: string | null | undefined): string {
  const canonical = canonicalKenyanMsisdn(raw);
  return canonical ? crypto.createHash("sha256").update(canonical).digest("hex") : "";
}

/** Log-safe phone display, e.g. `+254 7•• ••• 678`. */
export function maskPhone(raw: string | null | undefined): string {
  const canonical = canonicalKenyanMsisdn(raw);
  if (!canonical) return "[REDACTED]";
  const local = canonical.slice(3);
  return `+254 ${local[0]}•• ••• ${local.slice(-3)}`;
}

/** Replaces Kenyan phone numbers in arbitrary log/error text before printing. */
export function maskPii(text: string): string {
  return String(text ?? "")
    .replace(/\+?254[\s-]?[17]\d[\s-]?\d{3}[\s-]?\d{4}/g, (match) => maskPhone(match))
    .replace(/(?:\+?254|0)[17]\d{8}/g, (match) => maskPhone(match))
    .replace(/(?:token|password|secret|authorization)=[^\s&"']+/gi, "$1=[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
}

function isIpLiteral(hostname: string): boolean {
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return true;
  return hostname.includes(":") || hostname.startsWith("[");
}

/**
 * SSRF guard for URLs the server itself fetches (Daraja callback URLs and
 * reminder gateways). Defaults to an explicit host allowlist; never accepts
 * raw IP literals, userinfo, or non-HTTPS URLs in production.
 */
export function validateOutboundUrl(
  raw: string | null | undefined,
  env: Record<string, string | undefined> = process.env
): { ok: boolean; reason: string } {
  const value = (raw ?? "").trim();
  if (!value) return { ok: false, reason: "URL is empty" };
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, reason: "URL is malformed" };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const extraHosts = (env.MPESA_ALLOWED_OUTBOUND_HOSTS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const allowedHosts = new Set<string>([
    ...DEFAULT_OUTBOUND_HOSTS,
    ...extraHosts,
    ...(env.NODE_ENV === "production" ? [] : Array.from(DEV_ALLOWED_HOSTS)),
  ]);
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "URL credentials are not allowed" };
  }
  if (isIpLiteral(host)) {
    return { ok: false, reason: "IP literal destinations are not allowed" };
  }
  if (parsed.protocol !== "https:" && !(env.NODE_ENV !== "production" && parsed.protocol === "http:")) {
    return { ok: false, reason: "Outbound URLs must use HTTPS" };
  }
  if (!allowedHosts.has(host)) {
    return { ok: false, reason: `Outbound host ${host} is not allowlisted` };
  }
  // IPv4-mapped / obfuscated hostnames must never resolve to private ranges.
  if (ipMatchesAllowlist(host, ["127.0.0.0/8", "10.0.0.0/8", "169.254.0.0/16", "192.168.0.0/16", "::1", "localhost"])) {
    return { ok: false, reason: "Outbound host resolves to a private network" };
  }
  return { ok: true, reason: "" };
}

/**
 * Verifies both Daraja identifiers against the stored payment intent before
 * a callback may settle. The CheckoutRequestID is the primary lookup key;
 * MerchantRequestID must also agree when both sides carry one.
 */
export function callbackBindingMatches(
  intent: {
    checkoutRequestId?: string | null;
    merchantRequestId?: string | null;
  },
  callback: {
    checkoutRequestId?: string | null;
    merchantRequestId?: string | null;
  }
): { ok: boolean; reason: "" | "checkout_mismatch" | "merchant_mismatch" } {
  const intentCheckout = (intent.checkoutRequestId ?? "").trim();
  const callbackCheckout = (callback.checkoutRequestId ?? "").trim();
  if (!callbackCheckout || (intentCheckout && intentCheckout !== callbackCheckout)) {
    return { ok: false, reason: "checkout_mismatch" };
  }
  const intentMerchant = (intent.merchantRequestId ?? "").trim();
  const callbackMerchant = (callback.merchantRequestId ?? "").trim();
  if (intentMerchant && callbackMerchant && intentMerchant !== callbackMerchant) {
    return { ok: false, reason: "merchant_mismatch" };
  }
  return { ok: true, reason: "" };
}

/** Pure anti-IDOR decision used by the billing endpoints and tests. */
export function agencyAccessDecision(args: {
  actorAgencyId: string | null | undefined;
  resourceAgencyId: string | null | undefined;
  isPlatformOwner?: boolean;
}): { allowed: boolean; status: 200 | 403 | 404 } {
  if (args.isPlatformOwner) return { allowed: true, status: 200 };
  const actor = (args.actorAgencyId ?? "").trim();
  const resource = (args.resourceAgencyId ?? "").trim();
  if (!actor) return { allowed: false, status: 403 };
  if (!resource) return { allowed: false, status: 403 };
  if (actor !== resource) return { allowed: false, status: 404 };
  return { allowed: true, status: 200 };
}
