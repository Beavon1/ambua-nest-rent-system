/**
 * M-Pesa STK Push (Safaricom Daraja "Lipa Na M-Pesa Online").
 *
 * THE RULE: secrets never leave the server. The consumer key/secret, the
 * Lipa Na M-Pesa passkey and the callback token are read from the environment
 * only — they are never stored in the database, never returned to the browser
 * and never printed in an error message.
 *
 * Flow:
 *   1. `requestStkPush()` → OAuth token → `/mpesa/stkpush/v1/processrequest`.
 *      The returned `CheckoutRequestID` is our idempotency key.
 *   2. Safaricom posts the result to `/api/mpesa/stk-callback`, which calls
 *      `applyStkCallback()`: the request row advances to
 *      `paid` / `cancelled` / `timeout` / `failed`, and a `paid` result is
 *      ingested through the normal M-Pesa pipeline, so the ledger row, receipt
 *      and STK request stay linked by `mpesaReceiptNumber`.
 *   3. When no callback arrives, `queryStkStatus()` asks Daraja directly
 *      (`/mpesa/stkpushquery/v1/query`) — the "STK query fallback".
 *
 * Rail capability: a rail that cannot take an STK Push (bank, cash, or a
 * landlord's personal number) is reported as `manual_whatsapp` so staff send
 * the copy-ready prompt instead of pretending a prompt was delivered.
 */
import crypto from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { plots, stkPushRequests, tenants } from "@/db/schema";
import { formatKES, getCurrentPeriod, getTodayISO, normalizeMpesaCode } from "./format";
import { toWhatsAppMsisdn } from "./phone";
import { ingestMpesaConfirmation } from "./mpesa-reconcile";
import { isReceivingMode, type ChargeType, type ReceivingMode } from "./payment-rails";
import { writeAuditLog } from "./audit";

export type StkStatus = "pending" | "paid" | "cancelled" | "timeout" | "failed";
export type StkDestination = "till" | "paybill" | "landlord_number";
export type StkFallbackMode = "stk" | "manual_whatsapp";

export const STK_STATUSES: StkStatus[] = [
  "pending",
  "paid",
  "cancelled",
  "timeout",
  "failed",
];

export interface StkEnvironment {
  consumerKey: string;
  consumerSecret: string;
  passkey: string;
  shortcode: string;
  /** `CustomerPayBillOnline` | `CustomerBuyGoodsOnline` */
  shortcodeType: string;
  callbackUrl: string;
  baseUrl: string;
  configured: boolean;
  /** Human readable reasons why STK is unavailable. */
  problems: string[];
}

/**
 * Reads the Daraja configuration. Nothing here is ever sent to a client — the
 * API layer may only expose `configured` / `problems`.
 */
export function stkEnvironment(): StkEnvironment {
  const consumerKey =
    process.env.MPESA_CONSUMER_KEY?.trim() || process.env.DARAJA_CONSUMER_KEY?.trim() || "";
  const consumerSecret =
    process.env.MPESA_CONSUMER_SECRET?.trim() ||
    process.env.DARAJA_CONSUMER_SECRET?.trim() ||
    "";
  const passkey = process.env.MPESA_STK_PASSKEY?.trim() || process.env.DARAJA_PASSKEY?.trim() || "";
  const shortcode =
    process.env.MPESA_STK_SHORTCODE?.trim() || process.env.MPESA_SHORTCODE?.trim() || "";
  const shortcodeType =
    process.env.MPESA_STK_SHORTCODE_TYPE?.trim() === "CustomerBuyGoodsOnline"
      ? "CustomerBuyGoodsOnline"
      : "CustomerPayBillOnline";
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "");
  const callbackUrl =
    process.env.MPESA_STK_CALLBACK_URL?.trim() ||
    (appUrl ? `${appUrl}/api/mpesa/stk-callback` : "");
  const baseUrl =
    process.env.DARAJA_BASE_URL?.trim() ||
    (process.env.MPESA_ENVIRONMENT?.trim() === "production"
      ? "https://api.safaricom.co.ke"
      : "https://sandbox.safaricom.co.ke");

  const problems: string[] = [];
  if (!consumerKey || !consumerSecret) problems.push("Daraja consumer key/secret are not set");
  if (!passkey) problems.push("Lipa Na M-Pesa passkey is not set");
  if (!shortcode) problems.push("STK shortcode is not set");
  if (!callbackUrl) problems.push("STK callback URL is not set");

  return {
    consumerKey,
    consumerSecret,
    passkey,
    shortcode,
    shortcodeType,
    callbackUrl,
    baseUrl,
    configured: problems.length === 0,
    problems,
  };
}

/** Daraja timestamp `YYYYMMDDHHmmss` in East Africa Time. */
export function darajaTimestamp(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}${get("month")}${get("day")}${get("hour")}${get("minute")}${get("second")}`;
}

/** Base64(shortcode + passkey + timestamp) — computed per request, never stored. */
export function stkPassword(input: {
  shortcode: string;
  passkey: string;
  timestamp: string;
}): string {
  return Buffer.from(`${input.shortcode}${input.passkey}${input.timestamp}`).toString("base64");
}

let cachedToken: { token: string; expiresAt: number; key: string } | null = null;

/** OAuth token, cached in-process for its lifetime (minus a safety margin). */
export async function darajaAccessToken(
  env: StkEnvironment = stkEnvironment()
): Promise<string> {
  const cacheKey = `${env.baseUrl}:${env.consumerKey}`;
  if (cachedToken && cachedToken.key === cacheKey && cachedToken.expiresAt > Date.now()) {
    return cachedToken.token;
  }
  const auth = Buffer.from(`${env.consumerKey}:${env.consumerSecret}`).toString("base64");
  const response = await fetch(
    `${env.baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
    { headers: { Authorization: `Basic ${auth}` }, cache: "no-store" }
  );
  const json = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: string | number;
  };
  if (!response.ok || !json.access_token) {
    throw new Error(
      `Daraja OAuth failed (HTTP ${response.status}). Check MPESA_CONSUMER_KEY / MPESA_CONSUMER_SECRET.`
    );
  }
  const ttl = (Number(json.expires_in) || 3599) * 1000;
  cachedToken = {
    token: json.access_token,
    expiresAt: Date.now() + Math.max(ttl - 60_000, 30_000),
    key: cacheKey,
  };
  return json.access_token;
}

/** Maps Daraja's result codes onto our four terminal statuses. */
export function classifyStkResult(resultCode: string | number | undefined): {
  status: StkStatus;
  label: string;
} {
  const code = String(resultCode ?? "").trim();
  switch (code) {
    case "0":
      return { status: "paid", label: "Payment confirmed" };
    case "1032":
      return { status: "cancelled", label: "Cancelled by the customer" };
    case "1037":
      return { status: "timeout", label: "No response from the phone (timeout)" };
    case "1":
      return { status: "failed", label: "Insufficient M-Pesa balance" };
    case "2001":
      return { status: "failed", label: "Wrong M-Pesa PIN" };
    case "1019":
      return { status: "failed", label: "Transaction expired" };
    case "1001":
      return { status: "failed", label: "Another transaction is in progress" };
    case "1025":
    case "9999":
      return { status: "failed", label: "M-Pesa is busy — try again" };
    case "1011":
      return { status: "failed", label: "Invalid recipient / shortcode" };
    default:
      return {
        status: code ? "failed" : "pending",
        label: code ? `Prompt failed (code ${code})` : "Awaiting the customer's PIN",
      };
  }
}

/**
 * Whether a rail can be prompted with STK Push.
 *
 * Paybill and Till can; bank, cash and a landlord's personal number cannot —
 * those are `manual_whatsapp` fallbacks (copy-ready prompt + wa.me link).
 */
export function stkCapabilityForDestination(input: {
  rail: ReceivingMode | "";
  destination: StkDestination;
  env?: StkEnvironment;
}): { capable: boolean; fallbackMode: StkFallbackMode; reason: string } {
  const env = input.env ?? stkEnvironment();
  if (input.destination === "landlord_number") {
    return {
      capable: false,
      fallbackMode: "manual_whatsapp",
      reason: "A landlord's personal number cannot be prompted — send the manual/WhatsApp prompt.",
    };
  }
  if (input.rail && !isReceivingMode(input.rail)) {
    return { capable: false, fallbackMode: "manual_whatsapp", reason: "Unknown receiving rail." };
  }
  if (input.rail === "bank" || input.rail === "cash") {
    return {
      capable: false,
      fallbackMode: "manual_whatsapp",
      reason:
        input.rail === "bank"
          ? "Bank transfers cannot be prompted — send the bank details on WhatsApp."
          : "Cash has no prompt — issue the receipt when the tenant pays.",
    };
  }
  if (!env.configured) {
    return {
      capable: false,
      fallbackMode: "manual_whatsapp",
      reason: `STK Push is not configured on this deployment (${env.problems.join("; ")}).`,
    };
  }
  return { capable: true, fallbackMode: "stk", reason: "" };
}

export interface StkRequestInput {
  agencyId: string;
  plotId?: string;
  tenantId?: string;
  chargeType: ChargeType;
  amount: number;
  phone: string;
  /** `paybill` receives into the Paybill; `till` into Buy Goods. */
  rail?: ReceivingMode | "";
  destination?: StkDestination;
  /** Paybill/till number to prompt against (defaults to the STK shortcode). */
  businessNo?: string;
  accountReference?: string;
  notes?: string;
  actorName: string;
}

export interface StkRequestResult {
  ok: boolean;
  error?: string;
  code?: "INVALID_INPUT" | "NOT_CONFIGURED" | "MANUAL_FALLBACK" | "DUPLICATE" | "PROVIDER_ERROR";
  request?: typeof stkPushRequests.$inferSelect;
  fallbackMode: StkFallbackMode;
  /** Copy-ready instruction when the rail cannot be prompted. */
  manualPrompt?: string;
}

function safeAmount(value: number): number {
  const amount = Math.round((Number(value) || 0) * 100) / 100;
  return amount > 0 ? amount : 0;
}

/**
 * Creates the request row and sends the prompt.
 *
 * Idempotency: an identical *pending* request for the same tenant, charge type
 * and amount within 3 minutes is returned instead of prompting twice — the
 * tenant's phone must not buzz repeatedly because a button was double-clicked.
 */
export async function requestStkPush(input: StkRequestInput): Promise<StkRequestResult> {
  const amount = safeAmount(input.amount);
  const phone = toWhatsAppMsisdn(input.phone) || "";
  const env = stkEnvironment();
  const destination: StkDestination = input.destination ?? "paybill";
  const capability = stkCapabilityForDestination({
    rail: input.rail ?? "",
    destination,
    env,
  });

  if (!input.agencyId) {
    return { ok: false, error: "Agency scope is missing.", code: "INVALID_INPUT", fallbackMode: "manual_whatsapp" };
  }
  if (amount <= 0) {
    return { ok: false, error: "Enter an amount greater than zero.", code: "INVALID_INPUT", fallbackMode: "manual_whatsapp" };
  }
  if (!phone) {
    return {
      ok: false,
      error: "The tenant's phone number is missing or not a valid Kenyan number.",
      code: "INVALID_INPUT",
      fallbackMode: "manual_whatsapp",
    };
  }

  const now = new Date();

  if (!capability.capable) {
    // Record the intent so the fallback is visible on the payments page.
    const [created] = await db
      .insert(stkPushRequests)
      .values({
        id: `stk-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: input.agencyId,
        plotId: input.plotId ?? "",
        tenantId: input.tenantId ?? "",
        chargeType: input.chargeType,
        amount,
        phone,
        destination,
        destinationRef: input.businessNo ?? "",
        accountReference: (input.accountReference ?? "").slice(0, 60),
        fallbackMode: "manual_whatsapp",
        status: "failed",
        resultDesc: capability.reason,
        requestedByName: input.actorName,
        notes: (input.notes ?? "").slice(0, 400),
        completedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await writeAuditLog({
      agencyId: input.agencyId,
      actorRole: "admin",
      actorName: input.actorName,
      action: "mpesa.stk_unsupported",
      entityType: "stk_push_request",
      entityId: created?.id ?? "",
      summary: `STK Push not available for ${input.chargeType} (${destination}); manual prompt offered instead.`,
      metadata: { reason: capability.reason },
    });

    return {
      ok: false,
      error: capability.reason,
      code: "MANUAL_FALLBACK",
      request: created,
      fallbackMode: "manual_whatsapp",
      manualPrompt: capability.reason,
    };
  }

  // ---- double-click guard -------------------------------------------------
  const recent = await db
    .select()
    .from(stkPushRequests)
    .where(
      and(
        eq(stkPushRequests.agencyId, input.agencyId),
        eq(stkPushRequests.tenantId, input.tenantId ?? ""),
        eq(stkPushRequests.chargeType, input.chargeType),
        eq(stkPushRequests.status, "pending")
      )
    )
    .limit(10);
  const duplicate = recent.find(
    (row) =>
      Math.abs(row.amount - amount) < 0.01 &&
      now.getTime() - row.createdAt.getTime() < 3 * 60 * 1000
  );
  if (duplicate) {
    return {
      ok: true,
      request: duplicate,
      fallbackMode: "stk",
      error: "A prompt for this amount was just sent — wait for the tenant's PIN.",
      code: "DUPLICATE",
    };
  }

  const shortcode = (input.businessNo ?? "").trim() || env.shortcode;
  const timestamp = darajaTimestamp(now);
  const password = stkPassword({ shortcode, passkey: env.passkey, timestamp });
  const transactionType =
    destination === "till" ? "CustomerBuyGoodsOnline" : env.shortcodeType;

  let payload: {
    MerchantRequestID?: string;
    CheckoutRequestID?: string;
    ResponseCode?: string;
    ResponseDescription?: string;
    errorMessage?: string;
  } = {};

  try {
    const token = await darajaAccessToken(env);
    const response = await fetch(`${env.baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({
        BusinessShortCode: shortcode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: transactionType,
        Amount: Math.round(amount),
        PartyA: phone,
        PartyB: shortcode,
        PhoneNumber: phone,
        CallBackURL: env.callbackUrl,
        AccountReference: (input.accountReference || "RENT").slice(0, 12),
        TransactionDesc: `${input.chargeType} ${input.accountReference || ""}`.slice(0, 60),
      }),
    });
    payload = (await response.json().catch(() => ({}))) as typeof payload;
    if (!response.ok) {
      const message =
        payload.errorMessage || `Daraja rejected the STK Push (HTTP ${response.status})`;
      const [failed] = await db
        .insert(stkPushRequests)
        .values({
          id: `stk-${crypto.randomUUID().slice(0, 12)}`,
          agencyId: input.agencyId,
          plotId: input.plotId ?? "",
          tenantId: input.tenantId ?? "",
          chargeType: input.chargeType,
          amount,
          phone,
          destination,
          destinationRef: shortcode,
          accountReference: (input.accountReference ?? "").slice(0, 60),
          fallbackMode: "manual_whatsapp",
          status: "failed",
          resultDesc: message.slice(0, 300),
          requestedByName: input.actorName,
          completedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return {
        ok: false,
        error: message,
        code: "PROVIDER_ERROR",
        request: failed,
        fallbackMode: "manual_whatsapp",
      };
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not reach Safaricom Daraja.";
    const [failed] = await db
      .insert(stkPushRequests)
      .values({
        id: `stk-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: input.agencyId,
        plotId: input.plotId ?? "",
        tenantId: input.tenantId ?? "",
        chargeType: input.chargeType,
        amount,
        phone,
        destination,
        destinationRef: shortcode,
        accountReference: (input.accountReference ?? "").slice(0, 60),
        fallbackMode: "manual_whatsapp",
        status: "failed",
        resultDesc: message.slice(0, 300),
        requestedByName: input.actorName,
        completedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return {
      ok: false,
      error: message,
      code: "PROVIDER_ERROR",
      request: failed,
      fallbackMode: "manual_whatsapp",
    };
  }

  const [created] = await db
    .insert(stkPushRequests)
    .values({
      id: `stk-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      plotId: input.plotId ?? "",
      tenantId: input.tenantId ?? "",
      chargeType: input.chargeType,
      amount,
      phone,
      destination,
      destinationRef: shortcode,
      accountReference: (input.accountReference ?? "").slice(0, 60),
      fallbackMode: "stk",
      status: "pending",
      merchantRequestId: payload.MerchantRequestID ?? "",
      checkoutRequestId: payload.CheckoutRequestID ?? "",
      attempts: 1,
      requestedByName: input.actorName,
      notes: (input.notes ?? "").slice(0, 400),
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.actorName,
    action: "mpesa.stk_requested",
    entityType: "stk_push_request",
    entityId: created?.id ?? "",
    summary: `${formatKES(amount)} ${input.chargeType} STK Push sent to ${phone}.`,
    metadata: {
      checkoutRequestId: payload.CheckoutRequestID ?? "",
      destination,
      shortcode,
    },
  });

  return { ok: true, request: created, fallbackMode: "stk" };
}

export interface StkCallbackInput {
  merchantRequestId?: string;
  checkoutRequestId?: string;
  resultCode?: string | number;
  resultDesc?: string;
  mpesaReceiptNumber?: string;
  amount?: number;
  phone?: string;
}

/**
 * Applies a Daraja STK result to its request row and, when paid, ingests the
 * payment into the ledger.
 *
 * Idempotent: a repeated callback finds the row already `paid` with a payment id
 * and returns without writing anything. Unknown checkout ids are ignored (the
 * caller answers 200 so Safaricom stops retrying).
 */
export async function applyStkCallback(input: StkCallbackInput): Promise<{
  ok: boolean;
  matched: boolean;
  status?: StkStatus;
  requestId?: string;
  paymentId?: string;
  duplicate?: boolean;
  error?: string;
}> {
  const checkoutRequestId = (input.checkoutRequestId ?? "").trim();
  if (!checkoutRequestId) {
    return { ok: false, matched: false, error: "Callback carried no CheckoutRequestID" };
  }

  const [row] = await db
    .select()
    .from(stkPushRequests)
    .where(eq(stkPushRequests.checkoutRequestId, checkoutRequestId))
    .limit(1);

  if (!row) return { ok: true, matched: false, error: "Unknown CheckoutRequestID" };

  const decoded = classifyStkResult(input.resultCode);
  const receipt = normalizeMpesaCode(input.mpesaReceiptNumber ?? "");
  const now = new Date();

  // Already settled and linked to a payment → nothing to do.
  if (row.status === "paid" && row.paymentId) {
    return {
      ok: true,
      matched: true,
      status: "paid",
      requestId: row.id,
      paymentId: row.paymentId,
      duplicate: true,
    };
  }

  if (decoded.status !== "paid") {
    await db
      .update(stkPushRequests)
      .set({
        status: decoded.status,
        resultCode: String(input.resultCode ?? "").slice(0, 10),
        resultDesc: (input.resultDesc || decoded.label).slice(0, 300),
        completedAt: now,
        updatedAt: now,
      })
      .where(and(eq(stkPushRequests.id, row.id), eq(stkPushRequests.agencyId, row.agencyId)));

    await writeAuditLog({
      agencyId: row.agencyId,
      actorRole: "system",
      actorName: "M-Pesa STK callback",
      action: `mpesa.stk_${decoded.status}`,
      entityType: "stk_push_request",
      entityId: row.id,
      summary: `${formatKES(row.amount)} ${row.chargeType} prompt for ${row.phone}: ${decoded.label}.`,
    });

    return { ok: true, matched: true, status: decoded.status, requestId: row.id };
  }

  // Paid: ingest through the normal (idempotent) M-Pesa pipeline.
  const paymentDate = getTodayISO();
  const rawMessage =
    `${receipt || "STK"} Confirmed. Ksh${(Number(input.amount) || row.amount).toFixed(2)} ` +
    `received from ${input.phone || row.phone} on ${paymentDate}` +
    `${row.accountReference ? ` Account ${row.accountReference}` : ""}.`;

  const ingested = await ingestMpesaConfirmation({
    agencyId: row.agencyId,
    source: "callback",
    rawMessage,
    mpesaReceiptNumber: receipt,
    amount: Number(input.amount) || row.amount,
    senderPhone: input.phone || row.phone,
    senderName: "",
    accountReference: row.accountReference,
    paymentDate,
    billingPeriod: getCurrentPeriod(),
    forcedTenantId: row.tenantId || undefined,
    autoPost: true,
    actor: null,
    actorName: "M-Pesa STK callback",
  });

  const paymentId = ingested.payment?.id ?? "";

  await db
    .update(stkPushRequests)
    .set({
      status: "paid",
      resultCode: String(input.resultCode ?? "0"),
      resultDesc: (input.resultDesc || decoded.label).slice(0, 300),
      mpesaReceiptNumber: receipt,
      paymentId,
      completedAt: now,
      updatedAt: now,
    })
    .where(and(eq(stkPushRequests.id, row.id), eq(stkPushRequests.agencyId, row.agencyId)));

  // Stamp the ledger row so the payment page can show where it came from.
  if (paymentId) {
    const { payments } = await import("@/db/schema");
    await db
      .update(payments)
      .set({
        paymentMode: "mpesa_stk_push",
        chargeType: row.chargeType,
        stkPushRequestId: row.id,
        updatedAt: now,
      })
      .where(and(eq(payments.id, paymentId), eq(payments.agencyId, row.agencyId)))
      .catch(() => undefined);
  }

  return {
    ok: true,
    matched: true,
    status: "paid",
    requestId: row.id,
    paymentId,
    duplicate: ingested.duplicate,
  };
}

/**
 * STK query fallback: asks Daraja what happened when no callback arrived, and
 * applies the answer through the same path as a callback.
 */
export async function queryStkStatus(input: {
  agencyId: string;
  requestId: string;
}): Promise<{
  ok: boolean;
  error?: string;
  status?: StkStatus;
  resultDesc?: string;
  applied?: boolean;
}> {
  const [row] = await db
    .select()
    .from(stkPushRequests)
    .where(
      and(eq(stkPushRequests.id, input.requestId), eq(stkPushRequests.agencyId, input.agencyId))
    )
    .limit(1);

  if (!row) return { ok: false, error: "STK request not found." };
  if (!row.checkoutRequestId) {
    return { ok: false, error: "This request has no CheckoutRequestID to query.", status: row.status as StkStatus };
  }

  const env = stkEnvironment();
  if (!env.configured) {
    return { ok: false, error: `STK is not configured (${env.problems.join("; ")}).` };
  }

  const timestamp = darajaTimestamp();
  const password = stkPassword({
    shortcode: row.destinationRef || env.shortcode,
    passkey: env.passkey,
    timestamp,
  });

  try {
    const token = await darajaAccessToken(env);
    const response = await fetch(`${env.baseUrl}/mpesa/stkpushquery/v1/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({
        BusinessShortCode: row.destinationRef || env.shortcode,
        Password: password,
        Timestamp: timestamp,
        CheckoutRequestID: row.checkoutRequestId,
      }),
    });
    const json = (await response.json().catch(() => ({}))) as {
      ResultCode?: string;
      ResultDesc?: string;
      errorMessage?: string;
    };

    await db
      .update(stkPushRequests)
      .set({ lastQueriedAt: new Date(), updatedAt: new Date() })
      .where(eq(stkPushRequests.id, row.id));

    if (!response.ok) {
      return {
        ok: false,
        error: json.errorMessage || `Daraja query failed (HTTP ${response.status}).`,
      };
    }

    // ResultCode 500.001.1001 means "still waiting for the customer".
    const code = String(json.ResultCode ?? "");
    if (code === "500.001.1001") {
      return { ok: true, status: "pending", resultDesc: json.ResultDesc || "Waiting for the customer's PIN." };
    }

    const applied = await applyStkCallback({
      merchantRequestId: row.merchantRequestId,
      checkoutRequestId: row.checkoutRequestId,
      resultCode: json.ResultCode,
      resultDesc: json.ResultDesc,
    });

    return {
      ok: true,
      status: applied.status ?? "pending",
      resultDesc: json.ResultDesc ?? "",
      applied: Boolean(applied.matched),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not reach Safaricom Daraja.",
    };
  }
}

/** Extracts the tenant phone/unit context a prompt needs. */
export async function loadStkContext(agencyId: string, tenantId: string) {
  const [row] = await db
    .select({
      tenant: tenants,
      plot: plots,
    })
    .from(tenants)
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .where(and(eq(tenants.id, tenantId), eq(tenants.agencyId, agencyId)))
    .limit(1);
  return row ?? null;
}

/** Short label used in lists and audit lines. */
export function stkStatusLabel(status: string): string {
  switch (status) {
    case "paid":
      return "Paid";
    case "cancelled":
      return "Cancelled";
    case "timeout":
      return "Timed out";
    case "failed":
      return "Failed";
    default:
      return "Pending";
  }
}
