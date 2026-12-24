/**
 * Platform billing webhook guard & strict payload schemas.
 *
 * Pure and dependency-free apart from zod + node:crypto so it can be unit
 * tested without a database or Next.js runtime. Every webhook (STK callback,
 * C2B validation, C2B confirmation) is checked in the SAME order:
 *
 *   1. HTTP method / HTTPS transport (env `MPESA_REQUIRE_HTTPS`).
 *   2. IP allowlist (`MPESA_CALLBACK_ALLOWED_IPS`) + proxy-spoof detection.
 *   3. Shared secret (`MPESA_CALLBACK_TOKEN` in `?token=` or
 *      `x-ambua-callback-token`), timing-safe compared.
 *   4. Content-Type and raw body size limit.
 *   5. Strict zod schema + Daraja semantic invariants (receipt, amount, phone,
 *      Till/shortcode).
 *
 * Callers log the raw body + `verificationStatus` into `mpesa_callbacks` on
 * BOTH the accepted and rejected paths. No rejected request ever reaches
 * settlement, so `agency_invoices` cannot be mutated by spoofed payloads.
 */
import crypto from "crypto";
import { z } from "zod";
import {
  PLATFORM_TILL_DEFAULT,
  darajaTransTimeToDate,
  ipMatchesAllowlist,
  normalizeReceiptNumber,
  roundMoney,
  timingSafeStringEqual,
  type ParsedC2bPayload,
  type ParsedStkCallback,
} from "./platform-billing-core";

export type WebhookKind = "stk_callback" | "c2b_validation" | "c2b_confirmation";

export type VerificationStatus =
  | "verified"
  | "token_invalid"
  | "ip_denied"
  | "ip_spoof_suspected"
  | "insecure_transport"
  | "invalid_method"
  | "content_type_invalid"
  | "body_too_large"
  | "invalid_json"
  | "schema_invalid"
  | "shortcode_mismatch";

/** Daraja callbacks are small; cap raw-body logging to protect the DB. */
export const MAX_WEBHOOK_BODY_BYTES = 32 * 1024;

export const stkCallbackSchema = z.object({
  Body: z.object({
    stkCallback: z.object({
      MerchantRequestID: z.string().trim().min(1).max(120),
      CheckoutRequestID: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .regex(/^[A-Za-z0-9_-]+$/, "Malformed CheckoutRequestID"),
      ResultCode: z.union([z.number().int(), z.string().regex(/^-?\d{1,6}$/)]),
      ResultDesc: z.string().max(300).optional().default(""),
      CallbackMetadata: z
        .object({
          Item: z
            .array(
              z.object({
                Name: z.string().trim().min(1).max(60),
                Value: z.union([z.string().max(120), z.number().finite()]).optional(),
              })
            )
            .max(20),
        })
        .optional(),
    }),
  }),
});

export const c2bSchema = z.object({
  TransactionType: z.string().max(60).optional(),
  TransID: z
    .string()
    .trim()
    .min(6, "TransID is too short")
    .max(30)
    .regex(/^[A-Za-z0-9-]+$/, "Malformed TransID"),
  TransTime: z.union([z.string().regex(/^\d{14}$/, "Malformed TransTime"), z.number().int()]),
  TransAmount: z.union([
    z.string().regex(/^\d{1,10}(?:,\d{3})*(?:\.\d{1,2})?$/, "Malformed TransAmount"),
    z.number().finite().positive(),
  ]),
  BusinessShortCode: z.union([
    z.string().regex(/^\d{5,12}$/, "Malformed BusinessShortCode"),
    z.number().int().positive(),
  ]),
  BillRefNumber: z.union([z.string().max(60), z.number().int()]).optional().default(""),
  MSISDN: z.union([
    z.string().regex(/^\d{9,15}$/, "Malformed MSISDN"),
    z.number().int().positive(),
  ]),
  FirstName: z.string().max(60).optional(),
  MiddleName: z.string().max(60).optional(),
  LastName: z.string().max(60).optional(),
  OrgAccountBalance: z.string().max(60).optional(),
  ThirdPartyTransID: z.string().max(60).optional(),
});

export interface WebhookPayloadCheck<T> {
  ok: boolean;
  status: VerificationStatus;
  reason: string;
  parsed: T | null;
  /** Best-effort audit fields extracted even from a rejected payload. */
  hints: {
    checkoutRequestId?: string;
    merchantRequestId?: string;
    mpesaReceiptNumber?: string;
    billRefNumber?: string;
    phone?: string;
    amount?: number;
    resultCode?: string;
    resultDesc?: string;
    businessShortCode?: string;
  };
}

function failed<T>(
  status: VerificationStatus,
  reason: string,
  hints: WebhookPayloadCheck<T>["hints"] = {}
): WebhookPayloadCheck<T> {
  return { ok: false, status, reason, parsed: null, hints };
}

function parseJsonBody(rawBody: string): unknown | null {
  try {
    return JSON.parse(rawBody) as unknown;
  } catch {
    return null;
  }
}

/**
 * Strict STK callback check. A ResultCode 0 callback MUST carry a valid
 * M-Pesa receipt number, a positive amount and a Kenyan MSISDN; a failed
 * callback MUST NOT carry success metadata (blocks forged paid callbacks).
 */
export function validateStkWebhookPayload(rawBody: string): WebhookPayloadCheck<ParsedStkCallback> {
  const body = parseJsonBody(rawBody);
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return failed("invalid_json", "STK callback body is not a JSON object");
  }
  const schema = stkCallbackSchema.safeParse(body);
  if (!schema.success) {
    const issue = schema.error.issues[0];
    return failed(
      "schema_invalid",
      `STK callback schema invalid at ${issue?.path.join(".") || "root"}: ${issue?.message ?? "unknown"}`
    );
  }
  const cb = schema.data.Body.stkCallback;
  const items = cb.CallbackMetadata?.Item ?? [];
  const read = (name: string) =>
    String(items.find((item) => item.Name === name)?.Value ?? "").trim();
  const hints = {
    checkoutRequestId: cb.CheckoutRequestID,
    merchantRequestId: cb.MerchantRequestID,
    resultCode: String(cb.ResultCode),
    resultDesc: cb.ResultDesc,
    mpesaReceiptNumber: normalizeReceiptNumber(read("MpesaReceiptNumber")),
    phone: read("PhoneNumber"),
    amount: roundMoney(Number(read("Amount")) || 0),
  };
  const resultCode = String(cb.ResultCode);

  if (resultCode !== "0") {
    if (hints.mpesaReceiptNumber || hints.amount > 0) {
      return failed(
        "schema_invalid",
        "Failed STK callback cannot carry success metadata",
        hints
      );
    }
    return {
      ok: true,
      status: "verified",
      reason: "",
      hints,
      parsed: {
        merchantRequestId: cb.MerchantRequestID,
        checkoutRequestId: cb.CheckoutRequestID,
        resultCode,
        resultDesc: cb.ResultDesc,
        mpesaReceiptNumber: "",
        amount: 0,
        phone: "",
        transTime: null,
      },
    };
  }

  const receipt = normalizeReceiptNumber(read("MpesaReceiptNumber"));
  if (!/^[A-Z0-9]{6,20}$/.test(receipt)) {
    return failed("schema_invalid", "Paid STK callback has an invalid MpesaReceiptNumber", hints);
  }
  const amount = roundMoney(Number(read("Amount")));
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) {
    return failed("schema_invalid", "Paid STK callback has an invalid Amount", hints);
  }
  const phone = read("PhoneNumber");
  if (!/^\d{9,15}$/.test(phone)) {
    return failed("schema_invalid", "Paid STK callback has an invalid PhoneNumber", hints);
  }
  const transDateRaw = read("TransactionDate");
  const epoch = /^\d{13}$/.test(transDateRaw) ? Number(transDateRaw) : NaN;
  const transTime = Number.isFinite(epoch) ? new Date(epoch) : null;

  return {
    ok: true,
    status: "verified",
    reason: "",
    hints,
    parsed: {
      merchantRequestId: cb.MerchantRequestID,
      checkoutRequestId: cb.CheckoutRequestID,
      resultCode,
      resultDesc: cb.ResultDesc,
      mpesaReceiptNumber: receipt,
      amount,
      phone,
      transTime,
    },
  };
}

/**
 * Strict C2B validation/confirmation check. Validates TransID, TransTime (EAT),
 * TransAmount, MSISDN and that BusinessShortCode is the configured Till.
 * Excess Daraja fields (TransactionType, OrgAccountBalance, …) are ignored.
 */
export function validateC2bWebhookPayload(
  rawBody: string,
  expectedTill: string = PLATFORM_TILL_DEFAULT
): WebhookPayloadCheck<ParsedC2bPayload> {
  const body = parseJsonBody(rawBody);
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return failed("invalid_json", "C2B body is not a JSON object");
  }
  const schema = c2bSchema.safeParse(body);
  if (!schema.success) {
    const issue = schema.error.issues[0];
    return failed(
      "schema_invalid",
      `C2B schema invalid at ${issue?.path.join(".") || "root"}: ${issue?.message ?? "unknown"}`
    );
  }
  const data = schema.data;
  const transId = normalizeReceiptNumber(data.TransID);
  const amount = roundMoney(Number(String(data.TransAmount).replace(/,/g, "")));
  const shortcode = String(data.BusinessShortCode).trim();
  const phone = String(data.MSISDN).trim();
  const billRefNumber = String(data.BillRefNumber ?? "").trim();
  const senderName = [data.FirstName, data.MiddleName, data.LastName]
    .filter(Boolean)
    .join(" ")
    .trim()
    .slice(0, 120);
  const transTime = darajaTransTimeToDate(data.TransTime);
  const hints = {
    mpesaReceiptNumber: transId,
    amount,
    phone,
    billRefNumber,
    businessShortCode: shortcode,
  };

  if (!transTime) {
    return failed("schema_invalid", "C2B TransTime could not be parsed as EAT", hints);
  }
  if (amount <= 0 || amount > 100_000_000) {
    return failed("schema_invalid", "C2B TransAmount is outside the allowed range", hints);
  }
  if (shortcode !== expectedTill.trim()) {
    return failed(
      "shortcode_mismatch",
      `C2B BusinessShortCode ${shortcode} is not the platform Till ${expectedTill}`,
      hints
    );
  }
  return {
    ok: true,
    status: "verified",
    reason: "",
    hints,
    parsed: {
      transId,
      amount,
      phone,
      senderName,
      billRefNumber,
      businessShortCode: shortcode,
      transTime,
    },
  };
}

export interface CallbackRequestMeta {
  method: string;
  protocol: string;
  host: string;
  forwardedProto: string | null;
  forwardedFor: string | null;
  realIp: string | null;
  queryToken: string | null;
  headerToken: string | null;
  contentType: string | null;
}

export interface CallbackEnv {
  token: string;
  allowedIps: string[];
  requireHttps: boolean;
  trustProxy: boolean;
  till: string;
}

export interface CallbackVerification {
  ok: boolean;
  status: number;
  verificationStatus: VerificationStatus;
  rejectionReason: string;
  tokenValid: boolean;
  httpsValid: boolean;
  ip: string;
  ipHash: string;
}

export function hashCallbackIp(ip: string): string {
  return ip ? crypto.createHash("sha256").update(ip).digest("hex") : "";
}

export function rawBodyHash(rawBody: string): string {
  return crypto.createHash("sha256").update(rawBody).digest("hex");
}

function isLocalHost(host: string): boolean {
  const clean = (host ?? "").split(":")[0]?.toLowerCase() ?? "";
  return clean === "localhost" || clean === "127.0.0.1" || clean === "::1" || clean.endsWith(".local");
}

/** Reads the webhook guard env vars. HTTPS is required in production. */
export function callbackEnvFromProcess(): CallbackEnv {
  const explicitHttps = process.env.MPESA_REQUIRE_HTTPS?.trim().toLowerCase();
  const requireHttps =
    explicitHttps === "true"
      ? true
      : explicitHttps === "false"
        ? false
        : process.env.NODE_ENV === "production";
  return {
    token: process.env.MPESA_CALLBACK_TOKEN?.trim() ?? "",
    allowedIps: (process.env.MPESA_CALLBACK_ALLOWED_IPS ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
    requireHttps,
    trustProxy: (process.env.MPESA_CALLBACK_TRUST_PROXY ?? "true").trim() !== "false",
    till: process.env.MPESA_PLATFORM_TILL?.trim() || PLATFORM_TILL_DEFAULT,
  };
}

/** True when the callback arrived over TLS (directly or via a proxy). */
export function verifyHttpsTransport(meta: CallbackRequestMeta, env: CallbackEnv): boolean {
  const forwarded = (meta.forwardedProto ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
  const isHttps =
    forwarded === "https" || (meta.protocol ?? "").toLowerCase() === "https:";
  if (isHttps) return true;
  // Local dev / simulator posts plain HTTP to localhost; production requires TLS.
  return !env.requireHttps && isLocalHost(meta.host ?? "");
}

/**
 * Extracts the caller IP, preferring the proxy-verified `x-real-ip` when the
 * forward chain disagrees. When an allowlist is configured, a disagreeing
 * `x-forwarded-for` is rejected as a spoof attempt instead of being trusted.
 */
export function extractCallbackIp(
  meta: CallbackRequestMeta,
  trustProxy = true
): { ip: string; spoofSuspected: boolean } {
  const xff = (meta.forwardedFor ?? "").split(",")[0]?.trim() ?? "";
  const realIp = (meta.realIp ?? "").trim();
  if (!trustProxy) return { ip: realIp || xff, spoofSuspected: false };
  if (xff && realIp && xff !== realIp) {
    // Prefer x-real-ip: on Render/Nginx it is set by the edge, while
    // x-forwarded-for is client-supplied and can be forged.
    return { ip: realIp, spoofSuspected: true };
  }
  return { ip: xff || realIp, spoofSuspected: false };
}

function result(
  ok: boolean,
  status: number,
  verificationStatus: VerificationStatus,
  rejectionReason: string,
  extras: Partial<CallbackVerification>
): CallbackVerification {
  return {
    ok,
    status,
    verificationStatus,
    rejectionReason,
    tokenValid: false,
    httpsValid: true,
    ip: "",
    ipHash: "",
    ...extras,
  };
}

/** Full pre-settlement guard. Pure: takes request metadata + env snapshot. */
export function verifyCallbackGuard(
  meta: CallbackRequestMeta,
  env: CallbackEnv
): CallbackVerification {
  const httpsValid = verifyHttpsTransport(meta, env);
  const { ip, spoofSuspected } = extractCallbackIp(meta, env.trustProxy);
  const ipHash = hashCallbackIp(ip);
  const base = { ip, ipHash, httpsValid };

  if (meta.method.toUpperCase() !== "POST") {
    return result(false, 405, "invalid_method", "Only POST callbacks are accepted", base);
  }
  if (!httpsValid && env.requireHttps) {
    return result(
      false,
      403,
      "insecure_transport",
      "M-Pesa callbacks must arrive over HTTPS",
      base
    );
  }
  if (spoofSuspected && env.allowedIps.length > 0) {
    return result(
      false,
      403,
      "ip_spoof_suspected",
      "Conflicting x-forwarded-for / x-real-ip headers",
      base
    );
  }
  if (!ipMatchesAllowlist(ip, env.allowedIps)) {
    return result(false, 403, "ip_denied", "Callback source is not allowlisted", base);
  }
  const tokenValid = env.token
    ? timingSafeStringEqual(meta.queryToken ?? meta.headerToken ?? "", env.token)
    : true;
  if (!tokenValid) {
    return result(false, 401, "token_invalid", "Invalid callback token", {
      ...base,
      tokenValid,
    });
  }
  const contentType = (meta.contentType ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return result(false, 415, "content_type_invalid", "Expected application/json", {
      ...base,
      tokenValid,
    });
  }
  return result(true, 200, "verified", "", { ...base, tokenValid });
}

export function rawBodyTooLarge(rawBody: string): boolean {
  return Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BODY_BYTES;
}
