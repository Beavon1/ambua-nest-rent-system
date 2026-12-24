/**
 * Platform (agency) billing service — Till 9597373 payment automation.
 *
 * Partner agencies pay Ambua Nest Realty subscriptions / boosts / invoices
 * into M-Pesa Buy Goods Till 9597373 (registered to Beavon Atambo) and the
 * server reconciles automatically:
 *
 *   1. `initiatePlatformStkPush()` creates a `payment_intents` row, sends a
 *      Daraja Lipa na M-Pesa Online prompt against the Till
 *      (`CustomerBuyGoodsOnline`, PartyB = Till), and stores the
 *      `CheckoutRequestID`. With no Daraja credentials configured the intent
 *      stays PENDING as a *manual Till* intent instead (the portal shows the
 *      Till + reference instructions), so payment never hard-fails.
 *   2. The STK callback (`applyPlatformStkCallback`) and C2B confirmation
 *      (`applyC2bConfirmation`) both settle through ONE function inside ONE
 *      database transaction: insert into `mpesa_transactions` (strictly
 *      unique receipt — a retry can never double-credit), mark the intent
 *      PAID, mark the invoice PAID with its receipt number minted, and —
 *      for a subscription invoice — activate/extend the agency's plan.
 *   3. Unmatched C2B money lands in `mpesa_transactions` as UNMATCHED for
 *      the platform-owner reconciliation queue; manual matching reuses the
 *      same settlement path.
 *
 * SECRETS: Daraja consumer key/secret, passkey and callback token are read
 * from the environment only (via `mpesa-stk.ts`). Nothing here stores or
 * returns them; `platformBillingConfig()` exposes only the public Till
 * number/owner plus configured/problems booleans.
 *
 * This module is deliberately separate from the tenant rent rails
 * (`mpesa-stk.ts` / `mpesa-reconcile.ts`): different payer, different Till,
 * different idempotency domain.
 */
import crypto from "crypto";
import type { NextRequest } from "next/server";
import { and, desc, eq, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  agencies,
  authSessions,
  agencyEntitlements,
  agencyFeatureUsage,
  agencyInvoices,
  billingReminders,
  mpesaCallbacks,
  mpesaTransactions,
  paymentIntents,
  reconciliationAuditLog,
  type AgencyInvoiceRow,
  type MpesaTransactionRow,
  type PaymentIntentRow,
  type ReconciliationAuditLogRow,
} from "@/db/schema";
import { writeAuditLog } from "./audit";
import { buildSmsLink, formatKES } from "./format";
import {
  darajaAccessToken,
  darajaTimestamp,
  stkEnvironment,
  stkPassword,
} from "./mpesa-stk";
import { samePhone } from "./phone";
import { dispatchWhatsApp } from "./whatsapp-dispatch";
import {
  callbackBindingMatches,
  evaluateSettlementAmount,
  canonicalKenyanMsisdn,
  isBillingKillSwitch,
  maskPhone,
  maskPii,
  phoneHash,
  validateOutboundUrl,
} from "./platform-billing-security";
import {
  INTENT_EXPIRY_MS,
  PLAN_MONTHLY_PRICE_KES,
  PLATFORM_TILL_DEFAULT,
  PLATFORM_TILL_OWNER_DEFAULT,
  PLAN_UNIT_LIMITS,
  amountsEqual,
  generateInvoiceReference,
  generatePaymentReference,
  generateReceiptNumber,
  normalizeReceiptNumber,
  normalizeReference,
  roundMoney,
  type ParsedC2bPayload,
  type ParsedStkCallback,
} from "./platform-billing-core";
import {
  callbackEnvFromProcess,
  hashCallbackIp,
  rawBodyHash,
  verifyCallbackGuard,
  type CallbackVerification,
  type VerificationStatus,
} from "./platform-billing-guard";
import {
  BILLING_DUE_DAY_DEFAULT,
  BILLING_GRACE_DAYS_DEFAULT,
  DAY_MS,
  DEFAULT_INTENT_EXPIRY_POLICY,
  buildBillingReminderMessage,
  computeEntitlements,
  computeInvoiceSchedule,
  billingPeriodFor,
  monthlySubscriptionAmount,
  normalizePlanTier,
  resolveIntentExpiry,
  selectReminderStage,
  type EntitlementSnapshot,
  type FeatureKey,
  type IntentExpiryPolicy,
  type ReminderStage,
} from "./platform-billing-policies";

type TxClient = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class PlatformBillingError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/* ------------------------------------------------------------------ config */

/** Public Till details — safe for the browser (they are printed on receipts). */
export interface PlatformBillingPublicConfig {
  till: string;
  tillOwner: string;
  configured: boolean;
  problems: string[];
}

/**
 * Resolves the platform Till + Daraja configuration. The Till defaults to
 * 9597373 (`MPESA_PLATFORM_TILL` overrides); consumer credentials come from
 * the same Daraja app as the tenant STK rails. Callback URLs default to
 * this module's webhook routes under `NEXT_PUBLIC_APP_URL`; when
 * `MPESA_CALLBACK_TOKEN` is set, derived URLs carry it as `?token=` so
 * Safaricom presents it back to us.
 */
export function platformBillingConfig(): {
  till: string;
  tillOwner: string;
  stkCallbackUrl: string;
  c2bValidationUrl: string;
  c2bConfirmationUrl: string;
  configured: boolean;
  problems: string[];
} {
  const till = process.env.MPESA_PLATFORM_TILL?.trim() || PLATFORM_TILL_DEFAULT;
  const tillOwner =
    process.env.MPESA_PLATFORM_TILL_OWNER?.trim() || PLATFORM_TILL_OWNER_DEFAULT;
  const token = process.env.MPESA_CALLBACK_TOKEN?.trim() ?? "";
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "");
  const withToken = (url: string) =>
    token && url && !url.includes("token=")
      ? `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`
      : url;

  const rawStkCallbackUrl =
    process.env.MPESA_PLATFORM_STK_CALLBACK_URL?.trim() ||
    withToken(appUrl ? `${appUrl}/api/webhooks/mpesa/stk-callback` : "");
  const c2bValidationUrl =
    process.env.MPESA_PLATFORM_C2B_VALIDATION_URL?.trim() ||
    withToken(appUrl ? `${appUrl}/api/webhooks/mpesa/c2b-validation` : "");
  const c2bConfirmationUrl =
    process.env.MPESA_PLATFORM_C2B_CONFIRMATION_URL?.trim() ||
    withToken(appUrl ? `${appUrl}/api/webhooks/mpesa/c2b-confirmation` : "");

  const env = stkEnvironment();
  const problems: string[] = [];
  if (!env.consumerKey || !env.consumerSecret) {
    problems.push("Daraja consumer key/secret are not set");
  }
  if (!env.passkey) problems.push("Lipa Na M-Pesa passkey is not set");
  // SSRF guard: never hand an arbitrary/private callback URL to Daraja or
  // accept one from the environment.
  const stkUrlCheck = rawStkCallbackUrl ? validateOutboundUrl(rawStkCallbackUrl) : { ok: false, reason: "not set" };
  const stkCallbackUrl = stkUrlCheck.ok ? rawStkCallbackUrl : "";
  if (!stkCallbackUrl) {
    problems.push(
      stkUrlCheck.ok
        ? "STK callback URL is not set (set NEXT_PUBLIC_APP_URL)"
        : `STK callback URL blocked by SSRF guard: ${stkUrlCheck.reason}`
    );
  }
  for (const [label, url] of [
    ["C2B validation", c2bValidationUrl],
    ["C2B confirmation", c2bConfirmationUrl],
  ] as const) {
    if (url) {
      const check = validateOutboundUrl(url);
      if (!check.ok) problems.push(`${label} URL blocked by SSRF guard: ${check.reason}`);
    }
  }

  return {
    till,
    tillOwner,
    stkCallbackUrl,
    c2bValidationUrl,
    c2bConfirmationUrl,
    configured: problems.length === 0,
    problems,
  };
}

export function platformBillingPublicConfig(): PlatformBillingPublicConfig {
  const config = platformBillingConfig();
  return {
    till: config.till,
    tillOwner: config.tillOwner,
    configured: config.configured,
    problems: config.problems,
  };
}

/* --------------------------------------------------------------- webhooks */

/**
 * Logs every webhook payload BEFORE it is acted on (evidence + replay),
 * including rejected/spoofed/malformed requests so security events are
 * observable without ever mutating `agency_invoices`.
 */
export interface LogCallbackInput {
  kind: "stk_callback" | "c2b_validation" | "c2b_confirmation";
  tokenValid: boolean;
  ipHash: string;
  rawPayload: string;
  checkoutRequestId?: string;
  merchantRequestId?: string;
  mpesaReceiptNumber?: string;
  billRefNumber?: string;
  phone?: string;
  amount?: number;
  resultCode?: string;
  resultDesc?: string;
  businessShortCode?: string;
  rejected?: boolean;
  verificationStatus?: VerificationStatus | string;
  rejectionReason?: string;
  httpsValid?: boolean;
  requestMethod?: string;
  rawBodySha256?: string;
  schemaValid?: boolean;
}

export async function logMpesaCallback(input: LogCallbackInput) {
  const [row] = await db
    .insert(mpesaCallbacks)
    .values({
      id: `cb-${crypto.randomUUID().slice(0, 12)}`,
      kind: input.kind,
      checkoutRequestId: (input.checkoutRequestId ?? "").slice(0, 120),
      merchantRequestId: (input.merchantRequestId ?? "").slice(0, 120),
      mpesaReceiptNumber: normalizeReceiptNumber(input.mpesaReceiptNumber ?? "").slice(0, 60),
      billRefNumber: (input.billRefNumber ?? "").trim().slice(0, 60),
      phone: (input.phone ?? "").trim().slice(0, 40),
      amount: roundMoney(input.amount ?? 0),
      resultCode: (input.resultCode ?? "").slice(0, 20),
      resultDesc: (input.resultDesc ?? "").slice(0, 300),
      businessShortCode: (input.businessShortCode ?? "").trim().slice(0, 30),
      rawPayload: input.rawPayload.slice(0, 20000),
      ipHash: input.ipHash,
      tokenValid: input.tokenValid,
      rejected: Boolean(input.rejected),
      verificationStatus: (input.verificationStatus ?? "verified").slice(0, 40),
      rejectionReason: (input.rejectionReason ?? "").slice(0, 300),
      httpsValid: input.httpsValid ?? true,
      requestMethod: (input.requestMethod ?? "POST").slice(0, 12),
      rawBodySha256: (input.rawBodySha256 ?? rawBodyHash(input.rawPayload)).slice(0, 64),
      schemaValid: input.schemaValid ?? true,
      createdAt: new Date(),
    })
    .returning();
  return row;
}

export async function updateCallbackLog(
  callbackId: string,
  patch: {
    processed?: boolean;
    error?: string;
    paymentIntentId?: string;
    mpesaTransactionId?: string;
  }
): Promise<void> {
  if (!callbackId) return;
  await db
    .update(mpesaCallbacks)
    .set({
      ...(patch.processed !== undefined ? { processed: patch.processed } : {}),
      ...(patch.error !== undefined ? { error: patch.error.slice(0, 300) } : {}),
      ...(patch.paymentIntentId !== undefined
        ? { paymentIntentId: patch.paymentIntentId || null }
        : {}),
      ...(patch.mpesaTransactionId !== undefined
        ? { mpesaTransactionId: patch.mpesaTransactionId || null }
        : {}),
    })
    .where(eq(mpesaCallbacks.id, callbackId))
    .catch(() => undefined);
}

export interface CallbackGuard extends CallbackVerification {
  error: string;
}

/**
 * Webhook guard applied before any payload is trusted. Checks HTTPS transport,
 * optional IP allowlist (`MPESA_CALLBACK_ALLOWED_IPS`) + proxy-spoof headers,
 * optional shared secret (`MPESA_CALLBACK_TOKEN` as `?token=` or
 * `x-ambua-callback-token`, timing-safe compared), and JSON Content-Type.
 *
 * The caller logs the raw body + `verificationStatus` on BOTH outcomes; a
 * rejected guard NEVER reaches settlement.
 */
export function verifyPlatformCallback(request: NextRequest): CallbackGuard {
  const verification = verifyCallbackGuard(
    {
      method: request.method,
      protocol: request.nextUrl.protocol,
      host: request.nextUrl.host,
      forwardedProto: request.headers.get("x-forwarded-proto"),
      forwardedFor: request.headers.get("x-forwarded-for"),
      realIp: request.headers.get("x-real-ip"),
      queryToken: request.nextUrl.searchParams.get("token"),
      headerToken: request.headers.get("x-ambua-callback-token"),
      contentType: request.headers.get("content-type"),
    },
    callbackEnvFromProcess()
  );
  return { ...verification, error: verification.rejectionReason };
}

/** Best-effort callback metadata extractor for logging rejected payloads. */
export function rejectedCallbackHints(rawBody: string, kind: string) {
  try {
    const body = JSON.parse(rawBody) as Record<string, unknown>;
    const stk = (body?.Body as Record<string, unknown> | undefined)?.stkCallback as
      | Record<string, unknown>
      | undefined;
    if (kind === "stk_callback" && stk) {
      const items = (
        (stk.CallbackMetadata as Record<string, unknown> | undefined)?.Item as Array<
          Record<string, unknown>
        >
      ) ?? [];
      const read = (name: string) =>
        String(items.find((item) => item?.Name === name)?.Value ?? "").trim();
      return {
        checkoutRequestId: String(stk.CheckoutRequestID ?? "").slice(0, 120),
        merchantRequestId: String(stk.MerchantRequestID ?? "").slice(0, 120),
        mpesaReceiptNumber: normalizeReceiptNumber(read("MpesaReceiptNumber")),
        phone: read("PhoneNumber"),
        amount: roundMoney(Number(read("Amount")) || 0),
        resultCode: String(stk.ResultCode ?? "").slice(0, 20),
        resultDesc: String(stk.ResultDesc ?? "").slice(0, 300),
      };
    }
    return {
      mpesaReceiptNumber: normalizeReceiptNumber(String(body?.TransID ?? "")),
      billRefNumber: String(body?.BillRefNumber ?? "").trim().slice(0, 60),
      phone: String(body?.MSISDN ?? "").trim().slice(0, 40),
      amount: roundMoney(Number(String(body?.TransAmount ?? "").replace(/,/g, "")) || 0),
      businessShortCode: String(body?.BusinessShortCode ?? "").trim().slice(0, 30),
    };
  } catch {
    return {};
  }
}

/** Shared helper used by all three hardened webhook routes. */
export async function logRejectedCallback(args: {
  kind: "stk_callback" | "c2b_validation" | "c2b_confirmation";
  guard: CallbackGuard;
  status: VerificationStatus;
  reason: string;
  rawBody: string;
  hints?: Record<string, unknown>;
}): Promise<void> {
  const { guard, status, reason, rawBody, hints = {} } = args;
  await withDatabaseReady(() =>
    logMpesaCallback({
      kind: args.kind,
      tokenValid: guard.tokenValid,
      ipHash: guard.ipHash,
      rawPayload: rawBody.slice(0, 20000),
      rejected: true,
      verificationStatus: status,
      rejectionReason: reason.slice(0, 300),
      httpsValid: guard.httpsValid,
      requestMethod: "POST",
      rawBodySha256: rawBodyHash(rawBody),
      schemaValid: status !== "schema_invalid" && status !== "invalid_json",
      ...(hints.checkoutRequestId ? { checkoutRequestId: String(hints.checkoutRequestId) } : {}),
      ...(hints.merchantRequestId ? { merchantRequestId: String(hints.merchantRequestId) } : {}),
      ...(hints.mpesaReceiptNumber ? { mpesaReceiptNumber: String(hints.mpesaReceiptNumber) } : {}),
      ...(hints.billRefNumber ? { billRefNumber: String(hints.billRefNumber) } : {}),
      ...(hints.phone ? { phone: String(hints.phone) } : {}),
      ...(hints.businessShortCode ? { businessShortCode: String(hints.businessShortCode) } : {}),
      ...(hints.resultCode ? { resultCode: String(hints.resultCode) } : {}),
      ...(hints.resultDesc ? { resultDesc: String(hints.resultDesc) } : {}),
      ...(typeof hints.amount === "number" ? { amount: hints.amount } : {}),
      resultDesc: reason.slice(0, 300),
    })
  ).catch((error) => {
    console.error(`[platform-billing] Failed to log rejected ${args.kind}:`, maskPii(error instanceof Error ? error.message : String(error)));
  });
}

/* --------------------------------------------------------------- lifecycle config */

export interface BillingLifecycleConfig {
  till: string;
  tillOwner: string;
  dueDay: number;
  graceDays: number;
  portalUrl: string;
  reminderChannels: Array<"sms" | "whatsapp" | "email">;
  smsGatewayUrl: string;
  smsGatewayToken: string;
  emailGatewayUrl: string;
  emailGatewayToken: string;
  intentExpiryPolicy: IntentExpiryPolicy;
}

export function billingLifecycleConfig(): BillingLifecycleConfig {
  const dueDay = Number(process.env.BILLING_DUE_DAY ?? BILLING_DUE_DAY_DEFAULT);
  const graceDays = Number(process.env.BILLING_GRACE_DAYS ?? BILLING_GRACE_DAYS_DEFAULT);
  const channels = (process.env.BILLING_REMINDER_CHANNELS ?? "sms,whatsapp,email")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry): entry is "sms" | "whatsapp" | "email" =>
      entry === "sms" || entry === "whatsapp" || entry === "email"
    );
  return {
    till: process.env.MPESA_PLATFORM_TILL?.trim() || PLATFORM_TILL_DEFAULT,
    tillOwner:
      process.env.MPESA_PLATFORM_TILL_OWNER?.trim() || PLATFORM_TILL_OWNER_DEFAULT,
    dueDay: Number.isFinite(dueDay) ? dueDay : BILLING_DUE_DAY_DEFAULT,
    graceDays: Number.isFinite(graceDays) ? graceDays : BILLING_GRACE_DAYS_DEFAULT,
    portalUrl:
      (process.env.NEXT_PUBLIC_APP_URL ?? "https://portal.ambuanestrealty.co.ke").replace(
        /\/+$/,
        ""
      ),
    reminderChannels: channels.length ? channels : ["sms", "whatsapp", "email"],
    smsGatewayUrl: process.env.BILLING_REMINDER_SMS_URL?.trim() ?? "",
    smsGatewayToken: process.env.BILLING_REMINDER_SMS_TOKEN?.trim() ?? "",
    emailGatewayUrl: process.env.BILLING_REMINDER_EMAIL_URL?.trim() ?? "",
    emailGatewayToken: process.env.BILLING_REMINDER_EMAIL_TOKEN?.trim() ?? "",
    intentExpiryPolicy: { ...DEFAULT_INTENT_EXPIRY_POLICY },
  };
}

/* ---------------------------------------------------------------- invoices */

export interface CreateInvoiceInput {
  agencyId: string;
  kind: "subscription" | "boost" | "custom";
  description?: string;
  planTier?: string;
  months?: number;
  /** Platform-owner override; subscription invoices otherwise price server-side. */
  amount?: number;
  billingPeriod?: string;
  dueAt?: Date | null;
  graceEndsAt?: Date | null;
  autoGenerated?: boolean;
  notes?: string;
  createdByName: string;
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: string }).code;
  if (code === "23505") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /duplicate key|unique/i.test(message);
}

/** Creates a PENDING platform invoice for a partner agency. */
export async function createAgencyInvoice(
  input: CreateInvoiceInput
): Promise<AgencyInvoiceRow> {
  const agencyId = input.agencyId.trim();
  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);
  if (!agency) {
    throw new PlatformBillingError("AGENCY_NOT_FOUND", "Agency not found.", 404);
  }
  if (agency.isPlatformOwner) {
    throw new PlatformBillingError(
      "PLATFORM_OWNER",
      "The platform owner workspace does not buy its own platform invoices.",
      409
    );
  }

  const months = Math.min(12, Math.max(1, Math.round(input.months ?? 1) || 1));
  const planTier = (input.planTier ?? "").trim().toLowerCase();
  let amount = roundMoney(input.amount ?? 0);
  if (input.kind === "subscription") {
    if (!PLAN_MONTHLY_PRICE_KES[planTier]) {
      throw new PlatformBillingError(
        "INVALID_PLAN",
        "Choose a Starter, Pro or Unlimited plan for a subscription invoice.",
        400
      );
    }
    if (amount <= 0) amount = PLAN_MONTHLY_PRICE_KES[planTier] * months;
  }
  if (amount <= 0) {
    throw new PlatformBillingError("INVALID_AMOUNT", "Enter an amount greater than zero.", 400);
  }

  const now = new Date();
  const lifecycle = billingLifecycleConfig();
  const dueAt =
    input.dueAt !== undefined
      ? input.dueAt
      : new Date(now.getTime() + 3 * DAY_MS);
  const resolvedDueAt = dueAt ?? new Date(now.getTime() + 3 * DAY_MS);
  const graceEndsAt =
    input.graceEndsAt !== undefined
      ? input.graceEndsAt
      : new Date(resolvedDueAt.getTime() + lifecycle.graceDays * DAY_MS);
  const description =
    (input.description ?? "").trim() ||
    (input.kind === "subscription"
      ? `${planTier[0].toUpperCase()}${planTier.slice(1)} plan — ${months} month${months === 1 ? "" : "s"}`
      : input.kind === "boost"
        ? "Platform boost"
        : "Ambua Nest platform invoice");

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const [row] = await db
        .insert(agencyInvoices)
        .values({
          id: `inv-${crypto.randomUUID().slice(0, 12)}`,
          reference: generateInvoiceReference(now),
          agencyId,
          kind: input.kind,
          description: description.slice(0, 300),
          planTier: input.kind === "subscription" ? planTier : planTier,
          months,
          billingPeriod: (input.billingPeriod ?? "").trim().slice(0, 20),
          amount,
          currency: "KES",
          status: "PENDING",
          dueAt: resolvedDueAt,
          graceEndsAt,
          autoGenerated: Boolean(input.autoGenerated),
          createdByName: input.createdByName.slice(0, 160),
          notes: (input.notes ?? "").trim().slice(0, 500),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return row;
    } catch (error) {
      if (isUniqueViolation(error) && attempt < 4) continue;
      throw error;
    }
  }
  throw new PlatformBillingError("REFERENCE_COLLISION", "Could not mint a unique invoice reference.", 500);
}

/** Own-agency invoice list (or all agencies for the platform owner). */
export async function listAgencyInvoices(args: {
  agencyId: string | null;
  status?: string;
}): Promise<Array<{ invoice: AgencyInvoiceRow; latestIntent: PaymentIntentRow | null }>> {
  const conditions = [];
  if (args.agencyId) conditions.push(eq(agencyInvoices.agencyId, args.agencyId));
  if (args.status === "PENDING" || args.status === "PAID" || args.status === "CANCELLED") {
    conditions.push(eq(agencyInvoices.status, args.status));
  }
  const rows = conditions.length
    ? await db
        .select()
        .from(agencyInvoices)
        .where(and(...conditions))
        .orderBy(desc(agencyInvoices.createdAt))
        .limit(100)
    : await db
        .select()
        .from(agencyInvoices)
        .orderBy(desc(agencyInvoices.createdAt))
        .limit(100);

  const invoiceIds = rows.map((row) => row.id);
  const intents = invoiceIds.length
    ? await db
        .select()
        .from(paymentIntents)
        .where(inArray(paymentIntents.invoiceId, invoiceIds))
        .orderBy(desc(paymentIntents.createdAt))
        .limit(500)
    : [];
  const latestByInvoice = new Map<string, PaymentIntentRow>();
  for (const intent of intents) {
    if (!latestByInvoice.has(intent.invoiceId)) latestByInvoice.set(intent.invoiceId, intent);
  }
  return rows.map((invoice) => ({
    invoice,
    latestIntent: latestByInvoice.get(invoice.id) ?? null,
  }));
}

/* -------------------------------------------------------------------- STK */

export interface InitiateStkInput {
  agencyId: string;
  invoiceId: string;
  phone: string;
  /** Client Idempotency-Key (header or body). Retries replay the same intent. */
  idempotencyKey?: string;
  actorName: string;
}

export interface InitiateStkResult {
  ok: boolean;
  code: "CREATED" | "DUPLICATE" | "MANUAL_FALLBACK" | "PROVIDER_ERROR" | "INVALID_INPUT" | "NOT_PAYABLE" | "BILLING_PAUSED";
  error?: string;
  intent?: PaymentIntentRow;
  invoice?: AgencyInvoiceRow;
  fallbackMode: "stk" | "manual_till";
}

async function findIntentByIdempotencyKey(
  agencyId: string,
  key: string
): Promise<PaymentIntentRow | null> {
  if (!key) return null;
  const [row] = await db
    .select()
    .from(paymentIntents)
    .where(
      and(eq(paymentIntents.agencyId, agencyId), eq(paymentIntents.idempotencyKey, key))
    )
    .limit(1);
  return row ?? null;
}

/**
 * Creates a payment intent for a PENDING invoice and sends the STK Push to
 * the payer's phone against Till 9597373.
 *
 * Amount and Till are server-side only: the client chooses the invoice and
 * the phone; it can never name a price or a destination.
 */
export async function initiatePlatformStkPush(
  input: InitiateStkInput
): Promise<InitiateStkResult> {
  if (isBillingKillSwitch()) {
    return {
      ok: false,
      code: "BILLING_PAUSED",
      error: "M-Pesa billing is temporarily paused. Manual Till instructions remain available.",
      fallbackMode: "manual_till",
    };
  }
  const agencyId = input.agencyId.trim();
  const invoiceId = input.invoiceId.trim();
  // Strict 254XXXXXXXXX normalization — Daraja never sees an unnormalized MSISDN.
  const phone = canonicalKenyanMsisdn(input.phone);
  const idempotencyKey = (input.idempotencyKey ?? "").trim().slice(0, 120);
  const config = platformBillingConfig();

  if (!agencyId || !invoiceId) {
    return { ok: false, code: "INVALID_INPUT", error: "Agency and invoice are required.", fallbackMode: "manual_till" };
  }
  if (!phone) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      error: "Enter a valid Kenyan phone number, e.g. +254712345678.",
      fallbackMode: "manual_till",
    };
  }

  const replay = await findIntentByIdempotencyKey(agencyId, idempotencyKey);
  if (replay) {
    const [invoice] = await db
      .select()
      .from(agencyInvoices)
      .where(eq(agencyInvoices.id, replay.invoiceId))
      .limit(1);
    const terminal = replay.status === "FAILED" || replay.status === "EXPIRED" || replay.status === "TIMED_OUT";
    return {
      ok: !terminal,
      code: "DUPLICATE",
      error: terminal
        ? "That payment attempt already ended. A fresh STK Push will be sent on retry, or pay manually to the Till."
        : undefined,
      intent: replay,
      invoice: invoice ?? undefined,
      fallbackMode: replay.checkoutRequestId ? "stk" : "manual_till",
    };
  }

  const [invoice] = await db
    .select()
    .from(agencyInvoices)
    .where(and(eq(agencyInvoices.id, invoiceId), eq(agencyInvoices.agencyId, agencyId)))
    .limit(1);
  if (!invoice) {
    return { ok: false, code: "INVALID_INPUT", error: "Invoice not found in this agency.", fallbackMode: "manual_till" };
  }
  if (invoice.status !== "PENDING") {
    return {
      ok: false,
      code: "NOT_PAYABLE",
      error: `This invoice is ${invoice.status.toLowerCase()} and cannot be paid again.`,
      invoice,
      fallbackMode: "manual_till",
    };
  }

  // Double-click guard without a key: a fresh PENDING intent for the same
  // invoice + phone replays instead of buzzing the phone twice.
  const now = new Date();
  const recent = await db
    .select()
    .from(paymentIntents)
    .where(
      and(
        eq(paymentIntents.agencyId, agencyId),
        eq(paymentIntents.invoiceId, invoice.id),
        eq(paymentIntents.status, "PENDING")
      )
    )
    .orderBy(desc(paymentIntents.createdAt))
    .limit(5);
  const recentDuplicate = recent.find(
    (row) =>
      row.phone === phone && now.getTime() - row.createdAt.getTime() < 3 * 60 * 1000
  );
  if (recentDuplicate) {
    return { ok: true, code: "DUPLICATE", intent: recentDuplicate, invoice, fallbackMode: recentDuplicate.checkoutRequestId ? "stk" : "manual_till" };
  }

  const expiresAt = new Date(
    now.getTime() + (config.configured ? INTENT_EXPIRY_MS : 7 * 24 * 60 * 60 * 1000)
  );
  let intent: PaymentIntentRow | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 5 && !intent; attempt += 1) {
    try {
      const [row] = await db
        .insert(paymentIntents)
        .values({
          id: `pay-${crypto.randomUUID().slice(0, 12)}`,
          reference: generatePaymentReference(now),
          agencyId,
          invoiceId: invoice.id,
          amount: invoice.amount,
          currency: invoice.currency || "KES",
          status: "PENDING",
          method: "stk_push",
          phone,
          businessShortCode: config.till,
          idempotencyKey,
          expiresAt,
          createdByName: input.actorName.slice(0, 160),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      intent = row;
      // The BillRefNumber the payer quotes is the intent reference itself.
      await db
        .update(paymentIntents)
        .set({ billRefNumber: row.reference })
        .where(eq(paymentIntents.id, row.id));
      intent = { ...row, billRefNumber: row.reference };
    } catch (error) {
      lastError = error;
      if (!isUniqueViolation(error)) break;
      // Idempotency-key race: someone else's insert won — replay it.
      const raced = await findIntentByIdempotencyKey(agencyId, idempotencyKey);
      if (raced) {
        return { ok: true, code: "DUPLICATE", intent: raced, invoice, fallbackMode: raced.checkoutRequestId ? "stk" : "manual_till" };
      }
    }
  }
  if (!intent) {
    return {
      ok: false,
      code: "PROVIDER_ERROR",
      error: lastError instanceof Error ? lastError.message : "Could not create the payment intent.",
      invoice,
      fallbackMode: "manual_till",
    };
  }

  if (!config.configured) {
    const [updated] = await db
      .update(paymentIntents)
      .set({
        resultDesc: `STK Push is not configured (${config.problems.join("; ")}). Manual Till payment invited.`,
        updatedAt: now,
      })
      .where(eq(paymentIntents.id, intent.id))
      .returning();
    await writeAuditLog({
      agencyId,
      actorRole: "admin",
      actorName: input.actorName,
      action: "platform_billing.manual_fallback",
      entityType: "payment_intent",
      entityId: intent.id,
      summary: `${formatKES(invoice.amount)} invoice ${invoice.reference} — STK unavailable, manual Till ${config.till} instructions shown.`,
      metadata: { reference: intent.reference, problems: config.problems },
    });
    return { ok: true, code: "MANUAL_FALLBACK", intent: updated ?? intent, invoice, fallbackMode: "manual_till" };
  }

  const env = stkEnvironment();
  const timestamp = darajaTimestamp(now);
  const password = stkPassword({ shortcode: config.till, passkey: env.passkey, timestamp });

  try {
    const token = await darajaAccessToken(env);
    const response = await fetch(`${env.baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({
        BusinessShortCode: config.till,
        Password: password,
        Timestamp: timestamp,
        TransactionType: "CustomerBuyGoodsOnline",
        Amount: Math.round(invoice.amount),
        PartyA: phone,
        PartyB: config.till,
        PhoneNumber: phone,
        CallBackURL: config.stkCallbackUrl,
        // 12-char payment reference: also the manual-till BillRefNumber.
        AccountReference: intent.reference,
        TransactionDesc: `Ambua Nest ${invoice.kind} ${invoice.reference}`.slice(0, 60),
      }),
    });
    const payload = (await response.json().catch(() => ({}))) as {
      MerchantRequestID?: string;
      CheckoutRequestID?: string;
      ResponseCode?: string;
      ResponseDescription?: string;
      errorMessage?: string;
      errorCode?: string;
    };

    if (!response.ok || !payload.CheckoutRequestID) {
      const message =
        payload.errorMessage ||
        payload.ResponseDescription ||
        `Daraja rejected the STK Push (HTTP ${response.status}).`;
      const [failed] = await db
        .update(paymentIntents)
        .set({
          status: "FAILED",
          resultCode: String(payload.errorCode ?? payload.ResponseCode ?? "").slice(0, 20),
          resultDesc: message.slice(0, 300),
          attempts: 1,
          updatedAt: new Date(),
        })
        .where(eq(paymentIntents.id, intent.id))
        .returning();
      return { ok: false, code: "PROVIDER_ERROR", error: message, intent: failed ?? intent, invoice, fallbackMode: "manual_till" };
    }

    const [updated] = await db
      .update(paymentIntents)
      .set({
        merchantRequestId: payload.MerchantRequestID ?? "",
        checkoutRequestId: payload.CheckoutRequestID,
        attempts: 1,
        resultDesc: "STK Push sent — awaiting PIN confirmation.",
        updatedAt: new Date(),
      })
      .where(eq(paymentIntents.id, intent.id))
      .returning();

    await writeAuditLog({
      agencyId,
      actorRole: "admin",
      actorName: input.actorName,
      action: "platform_billing.stk_requested",
      entityType: "payment_intent",
      entityId: intent.id,
      summary: `${formatKES(invoice.amount)} STK Push to ${maskPhone(phone)} for invoice ${invoice.reference} (Till ${config.till}).`,
      metadata: { reference: intent.reference, checkoutRequestId: payload.CheckoutRequestID },
    });
    return { ok: true, code: "CREATED", intent: updated ?? intent, invoice, fallbackMode: "stk" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not reach Safaricom Daraja.";
    const [failed] = await db
      .update(paymentIntents)
      .set({ status: "FAILED", resultDesc: message.slice(0, 300), attempts: 1, updatedAt: new Date() })
      .where(eq(paymentIntents.id, intent.id))
      .returning();
    return { ok: false, code: "PROVIDER_ERROR", error: message, intent: failed ?? intent, invoice, fallbackMode: "manual_till" };
  }
}

/* --------------------------------------------------------------- settlement */

/** Activates/extends an agency plan for a settled subscription invoice. */
async function activatePlanWithinTx(
  tx: TxClient,
  invoice: AgencyInvoiceRow,
  now: Date
): Promise<void> {
  if (invoice.kind !== "subscription" || !invoice.planTier) return;
  const tier = normalizePlanTier(invoice.planTier);
  if (!PLAN_UNIT_LIMITS[tier]) return;
  const [agency] = await tx
    .select()
    .from(agencies)
    .where(eq(agencies.id, invoice.agencyId))
    .limit(1);
  if (!agency) return;
  const currentEnd = agency.subscriptionEndsAt;
  const base =
    currentEnd && currentEnd.getTime() > now.getTime() ? currentEnd : now;
  const months = Math.min(12, Math.max(1, invoice.months || 1));
  await tx
    .update(agencies)
    .set({
      planTier: tier,
      subscriptionStatus: "active",
      subscriptionEndsAt: new Date(base.getTime() + months * 30 * DAY_MS),
      maxUnitsLimit: PLAN_UNIT_LIMITS[tier],
      updatedAt: now,
    })
    .where(eq(agencies.id, invoice.agencyId));
}

/**
 * Grants feature entitlements from a PAID invoice inside the settlement
 * transaction. Boost invoices grant listing boosts (1 per KES 500); explicit
 * `feature:<key>:<qty>` tokens in invoice notes can grant either feature.
 * Idempotent on `(agency_id, invoice_id, feature_key)`.
 */
export function parseEntitlementGrants(
  invoice: Pick<AgencyInvoiceRow, "kind" | "amount" | "notes">
): Array<{ featureKey: FeatureKey; quantity: number }> {
  const grants = new Map<FeatureKey, number>();
  if (invoice.kind === "boost") {
    grants.set("listing_boost", Math.max(1, Math.floor(invoice.amount / 500)));
  }
  for (const match of invoice.notes.matchAll(/feature:(listing_boost|extra_caretaker_seats):(\d{1,3})/g)) {
    const key = match[1] as FeatureKey;
    grants.set(key, (grants.get(key) ?? 0) + Math.max(0, Number(match[2])));
  }
  return [...grants.entries()]
    .filter(([, quantity]) => quantity > 0)
    .map(([featureKey, quantity]) => ({ featureKey, quantity }));
}

async function grantEntitlementsWithinTx(
  tx: TxClient,
  invoice: AgencyInvoiceRow,
  now: Date
): Promise<void> {
  const grants = parseEntitlementGrants(invoice);
  if (grants.length === 0) return;
  const endsAt = invoice.graceEndsAt
    ? new Date(invoice.graceEndsAt.getTime() + 30 * DAY_MS)
    : new Date(now.getTime() + 30 * DAY_MS);
  for (const grant of grants) {
    await tx
      .insert(agencyEntitlements)
      .values({
        id: `ent-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: invoice.agencyId,
        invoiceId: invoice.id,
        featureKey: grant.featureKey,
        quantity: grant.quantity,
        startsAt: now,
        endsAt,
        status: "ACTIVE",
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [
          agencyEntitlements.agencyId,
          agencyEntitlements.invoiceId,
          agencyEntitlements.featureKey,
        ],
      });
  }
}

interface SettleArgs {
  intent: PaymentIntentRow;
  invoice: AgencyInvoiceRow;
  receipt: string;
  amount: number;
  phone: string;
  payerName: string;
  transactionType: "stk_push" | "c2b";
  businessShortCode: string;
  billRefNumber: string;
  transTime: Date | null;
  rawPayload: string;
  matchReason: string;
}

/**
 * THE settlement path (runs inside the caller's transaction):
 * insert the received-money row (unique receipt), flip intent + invoice to
 * PAID, mint the receipt number and activate any subscription plan — all or
 * nothing. A duplicate receipt inserts nothing and reports `duplicate`.
 */
async function settleWithinTx(
  tx: TxClient,
  args: SettleArgs
): Promise<{ transaction: MpesaTransactionRow; duplicate: boolean }> {
  const now = new Date();
  const receipt = normalizeReceiptNumber(args.receipt);

  // Atomic row-level locking: two concurrent callbacks (STK + C2B replay, or
  // two Safaricom deliveries) cannot both close the same intent/invoice.
  const [lockedIntent] = await tx
    .select()
    .from(paymentIntents)
    .where(eq(paymentIntents.id, args.intent.id))
    .for("update")
    .limit(1);
  if (!lockedIntent) {
    throw new PlatformBillingError("INTENT_LOCK_FAILED", "Payment intent no longer exists.", 409);
  }
  if (lockedIntent.status === "PAID") {
    const [existing] = await tx
      .select()
      .from(mpesaTransactions)
      .where(eq(mpesaTransactions.mpesaReceiptNumber, receipt))
      .limit(1);
    if (existing) return { transaction: existing, duplicate: true };
    throw new PlatformBillingError("ALREADY_PAID", "Payment intent was already settled.", 409);
  }
  const [lockedInvoice] = await tx
    .select()
    .from(agencyInvoices)
    .where(eq(agencyInvoices.id, args.invoice.id))
    .for("update")
    .limit(1);
  if (!lockedInvoice || lockedInvoice.status !== "PENDING") {
    throw new PlatformBillingError("NOT_PAYABLE", "Invoice is no longer payable.", 409);
  }
  if (lockedInvoice.agencyId !== lockedIntent.agencyId || lockedInvoice.id !== lockedIntent.invoiceId) {
    throw new PlatformBillingError("BINDING_MISMATCH", "Intent does not belong to this invoice.", 409);
  }
  if (isBillingKillSwitch()) {
    throw new PlatformBillingError("BILLING_PAUSED", "Auto-settlement is paused by the kill switch.", 423);
  }
  const amountDecision = evaluateSettlementAmount(lockedInvoice.amount, args.amount);
  if (!amountDecision.autoSettle) {
    throw new PlatformBillingError(
      "AMOUNT_REVIEW_REQUIRED",
      `${amountDecision.reason === "partial_payment" ? "Partial" : "Over"}payment must be reviewed before settling.`,
      409
    );
  }

  const payerPhone = (args.phone || lockedIntent.phone || "").trim().slice(0, 40);
  const [inserted] = await tx
    .insert(mpesaTransactions)
    .values({
      id: `mpx-${crypto.randomUUID().slice(0, 12)}`,
      mpesaReceiptNumber: receipt,
      agencyId: lockedInvoice.agencyId,
      invoiceId: lockedInvoice.id,
      paymentIntentId: lockedIntent.id,
      amount: roundMoney(args.amount),
      phone: payerPhone,
      phoneHash: phoneHash(payerPhone),
      senderName: (args.payerName || "").trim().slice(0, 120),
      billRefNumber: (args.billRefNumber || lockedIntent.reference).trim().slice(0, 60),
      businessShortCode: args.businessShortCode,
      transactionType: args.transactionType,
      transTime: args.transTime,
      matchStatus: "MATCHED",
      matchReason: args.matchReason,
      notes: "",
      rawPayload: args.rawPayload.slice(0, 20000),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: mpesaTransactions.mpesaReceiptNumber })
    .returning();

  if (!inserted) {
    const [existing] = await tx
      .select()
      .from(mpesaTransactions)
      .where(eq(mpesaTransactions.mpesaReceiptNumber, receipt))
      .limit(1);
    // Existing row is guaranteed by the unique index we just conflicted on.
    return { transaction: existing as MpesaTransactionRow, duplicate: true };
  }

  await tx
    .update(paymentIntents)
    .set({
      status: "PAID",
      mpesaReceiptNumber: receipt,
      phone: (args.phone || args.intent.phone || "").trim().slice(0, 40) || args.intent.phone,
      payerName: (args.payerName || args.intent.payerName || "").slice(0, 120),
      paidAt: args.transTime ?? now,
      resultCode: "0",
      resultDesc: "Payment confirmed by M-Pesa.",
      updatedAt: now,
    })
    .where(and(eq(paymentIntents.id, args.intent.id), ne(paymentIntents.status, "PAID")));

  const receiptNumber = args.invoice.receiptNumber || generateReceiptNumber(now);
  await tx
    .update(agencyInvoices)
    .set({
      status: "PAID",
      paidAt: args.transTime ?? now,
      mpesaReceiptNumber: receipt,
      receiptNumber,
      receiptGeneratedAt: args.invoice.receiptNumber ? args.invoice.receiptGeneratedAt : now,
      paymentIntentId: args.intent.id,
      updatedAt: now,
    })
    .where(
      and(eq(agencyInvoices.id, args.invoice.id), eq(agencyInvoices.status, "PENDING"))
    );

  await activatePlanWithinTx(tx, args.invoice, now);
  await grantEntitlementsWithinTx(tx, args.invoice, now);
  const [settled] = await tx
    .select()
    .from(mpesaTransactions)
    .where(eq(mpesaTransactions.id, inserted.id))
    .limit(1);
  return { transaction: settled ?? inserted, duplicate: false };
}

/** Records received money that does NOT settle anything (admin queue). */
async function insertUnmatchedWithinTx(
  tx: TxClient,
  args: Omit<SettleArgs, "intent" | "invoice"> & {
    intentId?: string;
    invoiceId?: string;
    agencyId?: string | null;
  } & { matchReason: string }
): Promise<{ transaction: MpesaTransactionRow; duplicate: boolean }> {
  const receipt = normalizeReceiptNumber(args.receipt);
  const [inserted] = await tx
    .insert(mpesaTransactions)
    .values({
      id: `mpx-${crypto.randomUUID().slice(0, 12)}`,
      mpesaReceiptNumber: receipt,
      agencyId: args.agencyId ?? null,
      invoiceId: args.invoiceId ?? null,
      paymentIntentId: args.intentId ?? null,
      amount: roundMoney(args.amount),
      phone: (args.phone ?? "").trim().slice(0, 40),
      phoneHash: phoneHash(args.phone ?? ""),
      senderName: (args.payerName || "").trim().slice(0, 120),
      billRefNumber: (args.billRefNumber ?? "").trim().slice(0, 60),
      businessShortCode: args.businessShortCode,
      transactionType: args.transactionType,
      transTime: args.transTime,
      matchStatus: "UNMATCHED",
      matchReason: args.matchReason,
      rawPayload: args.rawPayload.slice(0, 20000),
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing({ target: mpesaTransactions.mpesaReceiptNumber })
    .returning();
  if (inserted) return { transaction: inserted, duplicate: false };
  const [existing] = await tx
    .select()
    .from(mpesaTransactions)
    .where(eq(mpesaTransactions.mpesaReceiptNumber, receipt))
    .limit(1);
  return { transaction: existing as MpesaTransactionRow, duplicate: true };
}

async function auditSettlement(args: {
  agencyId: string;
  intentId: string;
  invoice: AgencyInvoiceRow;
  transaction: MpesaTransactionRow;
  via: string;
}): Promise<void> {
  await writeAuditLog({
    agencyId: args.agencyId,
    actorRole: "system",
    actorName: "M-Pesa platform billing",
    action: "platform_billing.invoice_paid",
    entityType: "agency_invoice",
    entityId: args.invoice.id,
    summary: `${formatKES(args.transaction.amount)} received via ${args.via} (${args.transaction.mpesaReceiptNumber}) — invoice ${args.invoice.reference} PAID.`,
    metadata: {
      receiptNumber: args.invoice.receiptNumber,
      paymentIntentId: args.intentId,
      mpesaTransactionId: args.transaction.id,
    },
  });
}

/* ------------------------------------------------------------ STK callback */

/** Applies a Daraja STK result to the matching payment intent. */
export async function applyPlatformStkCallback(args: {
  parsed: ParsedStkCallback;
  rawPayload: string;
  callbackLogId: string;
}): Promise<{
  matched: boolean;
  status?: string;
  intentId?: string;
  invoiceId?: string;
  transactionId?: string;
  duplicate?: boolean;
  settled?: boolean;
  error?: string;
}> {
  const { parsed, callbackLogId } = args;
  const config = platformBillingConfig();
  if (!parsed.checkoutRequestId) {
    await updateCallbackLog(callbackLogId, { processed: true, error: "Callback carried no CheckoutRequestID" });
    return { matched: false, error: "No CheckoutRequestID on callback" };
  }
  const [intent] = await db
    .select()
    .from(paymentIntents)
    .where(eq(paymentIntents.checkoutRequestId, parsed.checkoutRequestId))
    .limit(1);
  if (!intent) {
    await updateCallbackLog(callbackLogId, { processed: true, error: "Unknown CheckoutRequestID" });
    return { matched: false, error: "Unknown CheckoutRequestID" };
  }
  const [invoice] = await db
    .select()
    .from(agencyInvoices)
    .where(eq(agencyInvoices.id, intent.invoiceId))
    .limit(1);
  if (!invoice) {
    await updateCallbackLog(callbackLogId, { processed: true, paymentIntentId: intent.id, error: "Intent invoice missing" });
    return { matched: false, intentId: intent.id, error: "Intent invoice missing" };
  }

  if (intent.status === "PAID") {
    await updateCallbackLog(callbackLogId, {
      processed: true,
      paymentIntentId: intent.id,
      mpesaTransactionId: undefined,
    });
    return { matched: true, status: "PAID", intentId: intent.id, invoiceId: invoice.id, duplicate: true, settled: true };
  }

  // Both Daraja IDs are bound to the intent: a callback with a conflicting
  // MerchantRequestID cannot settle even if someone guessed the CheckoutRequestID.
  const binding = callbackBindingMatches(intent, parsed);
  if (!binding.ok) {
    await updateCallbackLog(callbackLogId, {
      processed: true,
      paymentIntentId: intent.id,
      error: `${binding.reason} — settlement refused`,
    });
    return {
      matched: true,
      status: intent.status,
      intentId: intent.id,
      invoiceId: invoice.id,
      settled: false,
      error: `${binding.reason} — settlement refused`,
    };
  }

  if (parsed.resultCode !== "0") {
    await db
      .update(paymentIntents)
      .set({
        status: "FAILED",
        resultCode: parsed.resultCode.slice(0, 20),
        resultDesc: (parsed.resultDesc || "STK Push did not complete.").slice(0, 300),
        updatedAt: new Date(),
      })
      .where(and(eq(paymentIntents.id, intent.id), ne(paymentIntents.status, "PAID")));
    await updateCallbackLog(callbackLogId, { processed: true, paymentIntentId: intent.id });
    return { matched: true, status: "FAILED", intentId: intent.id, invoiceId: invoice.id, settled: false };
  }

  // Paid — but a settlement row REQUIRES the receipt number (strict unique).
  const receipt = normalizeReceiptNumber(parsed.mpesaReceiptNumber);
  if (!receipt) {
    await db
      .update(paymentIntents)
      .set({
        resultDesc: "Daraja reported success without a receipt number — awaiting the confirmed callback.",
        updatedAt: new Date(),
      })
      .where(eq(paymentIntents.id, intent.id));
    await updateCallbackLog(callbackLogId, {
      processed: false,
      paymentIntentId: intent.id,
      error: "Paid STK callback without MpesaReceiptNumber",
    });
    return { matched: true, status: intent.status, intentId: intent.id, invoiceId: invoice.id, settled: false, error: "Paid callback without receipt number" };
  }

  const amount = parsed.amount > 0 ? parsed.amount : invoice.amount;
  const decision = evaluateSettlementAmount(invoice.amount, amount);
  const paused = isBillingKillSwitch();
  if (paused || !decision.autoSettle) {
    const holdReason = paused
      ? "kill_switch"
      : decision.reason === "partial_payment"
        ? "partial_payment"
        : "overpayment_review";
    const created = await db.transaction(async (tx) =>
      insertUnmatchedWithinTx(tx, {
        receipt,
        amount,
        phone: parsed.phone || intent.phone,
        payerName: "",
        transactionType: "stk_push",
        businessShortCode: config.till,
        billRefNumber: intent.reference,
        transTime: parsed.transTime,
        rawPayload: args.rawPayload,
        matchReason: holdReason,
        intentId: intent.id,
        invoiceId: invoice.id,
        agencyId: invoice.agencyId,
      })
    );
    await db
      .update(paymentIntents)
      .set({
        resultDesc: paused
          ? "Received during billing pause — held for admin reconciliation."
          : `Received KES ${roundMoney(amount).toFixed(2)} of KES ${roundMoney(invoice.amount).toFixed(2)} due — flagged for admin review.`,
        updatedAt: new Date(),
      })
      .where(eq(paymentIntents.id, intent.id));
    await updateCallbackLog(callbackLogId, {
      processed: true,
      paymentIntentId: intent.id,
      mpesaTransactionId: created.transaction.id,
      error: created.duplicate ? "Duplicate receipt (already recorded)" : `${holdReason} — unmatched`,
    });
    return {
      matched: true,
      status: intent.status,
      intentId: intent.id,
      invoiceId: invoice.id,
      transactionId: created.transaction.id,
      duplicate: created.duplicate,
      settled: false,
    };
  }

  const outcome = await db.transaction(async (tx) =>
    settleWithinTx(tx, {
      intent,
      invoice,
      receipt,
      amount,
      phone: parsed.phone || intent.phone,
      payerName: "",
      transactionType: "stk_push",
      businessShortCode: config.till,
      billRefNumber: intent.reference,
      transTime: parsed.transTime,
      rawPayload: args.rawPayload,
      matchReason: "stk_push",
    })
  );

  await updateCallbackLog(callbackLogId, {
    processed: true,
    paymentIntentId: intent.id,
    mpesaTransactionId: outcome.transaction.id,
    error: outcome.duplicate ? "Duplicate receipt (already recorded)" : "",
  });
  if (!outcome.duplicate) {
    const [paidInvoice] = await db
      .select()
      .from(agencyInvoices)
      .where(eq(agencyInvoices.id, invoice.id))
      .limit(1);
    await auditSettlement({
      agencyId: invoice.agencyId,
      intentId: intent.id,
      invoice: paidInvoice ?? invoice,
      transaction: outcome.transaction,
      via: "STK Push",
    });
  }
  return {
    matched: true,
    status: "PAID",
    intentId: intent.id,
    invoiceId: invoice.id,
    transactionId: outcome.transaction.id,
    duplicate: outcome.duplicate,
    settled: true,
  };
}

/** Best-effort Daraja STK-query for a still-PENDING intent (poll fallback). */
async function queryPlatformStkStatus(intent: PaymentIntentRow): Promise<void> {
  const config = platformBillingConfig();
  if (!config.configured || !intent.checkoutRequestId) return;
  const env = stkEnvironment();
  const timestamp = darajaTimestamp();
  const password = stkPassword({ shortcode: config.till, passkey: env.passkey, timestamp });
  const token = await darajaAccessToken(env);
  const response = await fetch(`${env.baseUrl}/mpesa/stkpushquery/v1/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({
      BusinessShortCode: config.till,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: intent.checkoutRequestId,
    }),
  });
  const json = (await response.json().catch(() => ({}))) as {
    ResultCode?: string;
    ResultDesc?: string;
  };
  await db
    .update(paymentIntents)
    .set({ lastQueriedAt: new Date(), updatedAt: new Date() })
    .where(eq(paymentIntents.id, intent.id));
  const code = String(json.ResultCode ?? "");
  if (!response.ok || code === "500.001.1001" || !code) return; // still waiting
  if (code === "0") {
    // The query endpoint returns no receipt number, so settlement waits for
    // the callback — which Daraja always sends after a successful query.
    await db
      .update(paymentIntents)
      .set({
        resultDesc: "Daraja query reports the payment succeeded — awaiting the confirmed callback with the M-Pesa receipt.",
        updatedAt: new Date(),
      })
      .where(eq(paymentIntents.id, intent.id));
    return;
  }
  await db
    .update(paymentIntents)
    .set({
      status: "FAILED",
      resultCode: code.slice(0, 20),
      resultDesc: (json.ResultDesc || "STK Push did not complete.").slice(0, 300),
      updatedAt: new Date(),
    })
    .where(and(eq(paymentIntents.id, intent.id), eq(paymentIntents.status, "PENDING")));
}

/**
 * Scheduled + lazy sweep of stale PENDING intents. Uses `expires_at` plus the
 * timeout grace from `resolveIntentExpiry`, and only updates rows still
 * PENDING so a concurrent callback can never be overwritten by the sweep.
 */
export async function sweepExpiredPaymentIntents(
  now: Date = new Date(),
  policy: IntentExpiryPolicy = billingLifecycleConfig().intentExpiryPolicy
): Promise<{ scanned: number; expired: number; timedOut: number; ids: string[] }> {
  const candidates = await db
    .select()
    .from(paymentIntents)
    .where(
      and(
        eq(paymentIntents.status, "PENDING"),
        isNotNull(paymentIntents.expiresAt)
      )
    )
    .orderBy(paymentIntents.expiresAt)
    .limit(500);
  let expired = 0;
  let timedOut = 0;
  const ids: string[] = [];
  for (const intent of candidates) {
    const decision = resolveIntentExpiry(intent, now, policy);
    if (!decision.status) continue;
    const [updated] = await db
      .update(paymentIntents)
      .set({
        status: decision.status,
        timedOutAt: decision.status === "TIMED_OUT" ? now : null,
        timeoutReason: decision.reason,
        resultDesc: decision.reason,
        updatedAt: now,
      })
      .where(and(eq(paymentIntents.id, intent.id), eq(paymentIntents.status, "PENDING")))
      .returning();
    if (updated) {
      ids.push(updated.id);
      if (updated.status === "TIMED_OUT") timedOut += 1;
      else expired += 1;
    }
  }
  return { scanned: candidates.length, expired, timedOut, ids };
}

/**
 * Server-side STK re-query for the modal's "Check Status / Re-query" control.
 * Rate limiting is enforced by the route; this function never trusts client
 * status fields, sweeps expiry and performs a fresh Daraja query when safe.
 */
export async function requeryPlatformStkStatus(
  reference: string,
  scopeAgencyId: string | null
): Promise<{
  intent: PaymentIntentRow;
  invoice: AgencyInvoiceRow;
  requeried: boolean;
  skipReason: string;
} | null> {
  const resolved = await resolveIntent(reference, scopeAgencyId);
  if (!resolved) return null;
  let { intent, invoice } = resolved;
  const now = new Date();
  const expiry = resolveIntentExpiry(intent, now);
  if (expiry.status) {
    const [updated] = await db
      .update(paymentIntents)
      .set({
        status: expiry.status,
        timedOutAt: expiry.status === "TIMED_OUT" ? now : null,
        timeoutReason: expiry.reason,
        resultDesc: expiry.reason,
        updatedAt: now,
      })
      .where(and(eq(paymentIntents.id, intent.id), eq(paymentIntents.status, "PENDING")))
      .returning();
    if (updated) intent = updated;
  }
  if (intent.status !== "PENDING") {
    return { intent, invoice, requeried: false, skipReason: "terminal_status" };
  }
  if (!intent.checkoutRequestId || !platformBillingConfig().configured) {
    return { intent, invoice, requeried: false, skipReason: "no_stk_checkout" };
  }
  if (
    intent.lastQueriedAt &&
    now.getTime() - intent.lastQueriedAt.getTime() < 10_000
  ) {
    return { intent, invoice, requeried: false, skipReason: "recently_queried" };
  }
  try {
    await queryPlatformStkStatus(intent);
  } catch (error) {
    await db
      .update(paymentIntents)
      .set({
        lastQueriedAt: new Date(),
        resultDesc: "Daraja status query was temporarily unavailable — try again shortly.",
        updatedAt: new Date(),
      })
      .where(eq(paymentIntents.id, intent.id))
      .catch(() => undefined);
    console.error("[requeryPlatformStkStatus] Daraja query failed:", maskPii(error instanceof Error ? error.message : String(error)));
  }
  const fresh = await resolveIntent(reference, scopeAgencyId);
  if (fresh) {
    intent = fresh.intent;
    invoice = fresh.invoice;
  }
  return { intent, invoice, requeried: true, skipReason: "" };
}

/* -------------------------------------------------------------------- C2B */

/**
 * Applies a C2B confirmation for a manual Till payment.
 *
 * Auto-match order: (1) BillRefNumber = payment reference, (2) BillRefNumber
 * = invoice reference, (3) unique agency-by-phone with an open invoice for
 * exactly the received amount. Anything else — wrong shortcode, underpaid,
 * ambiguous — is recorded UNMATCHED for the admin queue. The receipt's
 * UNIQUE index makes every retry a no-op.
 */
export async function applyC2bConfirmation(args: {
  parsed: ParsedC2bPayload;
  rawPayload: string;
  callbackLogId: string;
}): Promise<{
  duplicate: boolean;
  settled: boolean;
  matchStatus: string;
  matchReason: string;
  transactionId?: string;
  intentId?: string;
  invoiceId?: string;
  error?: string;
}> {
  const { parsed, callbackLogId } = args;
  const config = platformBillingConfig();
  const receipt = normalizeReceiptNumber(parsed.transId);
  if (!receipt) {
    await updateCallbackLog(callbackLogId, { processed: true, error: "C2B confirmation without TransID" });
    return { duplicate: false, settled: false, matchStatus: "UNMATCHED", matchReason: "missing_receipt", error: "C2B confirmation without TransID" };
  }

  const outcome = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(mpesaTransactions)
      .where(eq(mpesaTransactions.mpesaReceiptNumber, receipt))
      .limit(1);
    if (existing) {
      return {
        duplicate: true,
        settled: existing.matchStatus === "MATCHED",
        matchStatus: existing.matchStatus,
        matchReason: existing.matchReason,
        transactionId: existing.id,
        intentId: existing.paymentIntentId ?? undefined,
        invoiceId: existing.invoiceId ?? undefined,
        settledInvoice: null as AgencyInvoiceRow | null,
        settledIntentId: existing.paymentIntentId ?? "",
      };
    }

    const wrongShortcode =
      parsed.businessShortCode.trim() !== "" &&
      parsed.businessShortCode.trim() !== config.till;
    if (wrongShortcode) {
      const created = await insertUnmatchedWithinTx(tx, {
        receipt,
        amount: parsed.amount,
        phone: parsed.phone,
        payerName: parsed.senderName,
        transactionType: "c2b",
        businessShortCode: parsed.businessShortCode,
        billRefNumber: parsed.billRefNumber,
        transTime: parsed.transTime,
        rawPayload: args.rawPayload,
        matchReason: "wrong_short_code",
      });
      return { duplicate: created.duplicate, settled: false, matchStatus: "UNMATCHED", matchReason: "wrong_short_code", transactionId: created.transaction.id, settledInvoice: null, settledIntentId: "" };
    }

    const billRefNorm = normalizeReference(parsed.billRefNumber);
    let intent: PaymentIntentRow | null = null;
    let invoice: AgencyInvoiceRow | null = null;
    let matchReason = "";

    if (billRefNorm) {
      const [byIntent] = await tx
        .select()
        .from(paymentIntents)
        .where(sql`upper(replace(${paymentIntents.reference}, '-', '')) = ${billRefNorm}`)
        .limit(1);
      if (byIntent) {
        intent = byIntent;
        matchReason = "reference";
      } else {
        const [byInvoice] = await tx
          .select()
          .from(agencyInvoices)
          .where(sql`upper(replace(${agencyInvoices.reference}, '-', '')) = ${billRefNorm}`)
          .limit(1);
        if (byInvoice) {
          invoice = byInvoice;
          matchReason = "invoice_reference";
        }
      }
    }

    if (intent && !invoice) {
      const [found] = await tx
        .select()
        .from(agencyInvoices)
        .where(eq(agencyInvoices.id, intent.invoiceId))
        .limit(1);
      invoice = found ?? null;
    }

    if (!invoice && !intent && parsed.phone) {
      // Phone match: exactly one agency (by canonical owner phone OR its
      // SHA-256 phone hash fallback) with exactly one open invoice for the
      // received amount may auto-settle. Hashed lookup avoids a full-table
      // plaintext phone comparison and works when owner_phone is formatted
      // differently (index `idx_agencies_owner_phone_hash`).
      const canonical = canonicalKenyanMsisdn(parsed.phone);
      const normalizedHash = phoneHash(parsed.phone);
      const allAgencies = await tx
        .select({
          id: agencies.id,
          ownerPhone: agencies.ownerPhone,
          ownerPhoneHash: agencies.ownerPhoneHash,
        })
        .from(agencies);
      let agencyIds = allAgencies
        .filter((agency) => samePhone(agency.ownerPhone, parsed.phone))
        .map((agency) => agency.id);
      if (agencyIds.length === 0 && normalizedHash) {
        agencyIds = allAgencies
          .filter((agency) => agency.ownerPhoneHash === normalizedHash)
          .map((agency) => agency.id);
      }
      if (agencyIds.length === 0 && canonical) {
        // Fallback via a previous payment by the same canonical sender hash.
        const prior = await tx
          .select({ agencyId: mpesaTransactions.agencyId })
          .from(mpesaTransactions)
          .where(eq(mpesaTransactions.phoneHash, normalizedHash))
          .limit(50);
        agencyIds = Array.from(
          new Set(prior.map((row) => row.agencyId).filter((id): id is string => Boolean(id)))
        );
      }
      if (agencyIds.length === 1) {
        const open = await tx
          .select()
          .from(agencyInvoices)
          .where(
            and(
              eq(agencyInvoices.agencyId, agencyIds[0]),
              eq(agencyInvoices.status, "PENDING")
            )
          )
          .orderBy(desc(agencyInvoices.createdAt))
          .limit(20);
        const exact = open.filter((row) => amountsEqual(row.amount, parsed.amount));
        if (exact.length === 1) {
          invoice = exact[0];
          matchReason = "phone_amount";
        }
      }
    }

    if (!invoice) {
      const created = await insertUnmatchedWithinTx(tx, {
        receipt,
        amount: parsed.amount,
        phone: parsed.phone,
        payerName: parsed.senderName,
        transactionType: "c2b",
        businessShortCode: parsed.businessShortCode || config.till,
        billRefNumber: parsed.billRefNumber,
        transTime: parsed.transTime,
        rawPayload: args.rawPayload,
        matchReason: billRefNorm ? "bill_ref_unmatched" : "phone_unmatched",
      });
      return { duplicate: created.duplicate, settled: false, matchStatus: "UNMATCHED", matchReason: billRefNorm ? "bill_ref_unmatched" : "phone_unmatched", transactionId: created.transaction.id, settledInvoice: null, settledIntentId: "" };
    }

    if (invoice.status !== "PENDING") {
      const created = await insertUnmatchedWithinTx(tx, {
        receipt,
        amount: parsed.amount,
        phone: parsed.phone,
        payerName: parsed.senderName,
        transactionType: "c2b",
        businessShortCode: parsed.businessShortCode || config.till,
        billRefNumber: parsed.billRefNumber,
        transTime: parsed.transTime,
        rawPayload: args.rawPayload,
        matchReason: "invoice_already_paid",
        invoiceId: invoice.id,
        agencyId: invoice.agencyId,
        intentId: intent?.id,
      });
      return { duplicate: created.duplicate, settled: false, matchStatus: "UNMATCHED", matchReason: "invoice_already_paid", transactionId: created.transaction.id, settledInvoice: null, settledIntentId: "" };
    }

    // Kill switch: hold confirmed money in the review queue without creating
    // intents or auto-closing any invoice. Manual reconciliation stays open.
    if (isBillingKillSwitch()) {
      const created = await insertUnmatchedWithinTx(tx, {
        receipt,
        amount: parsed.amount,
        phone: parsed.phone,
        payerName: parsed.senderName,
        transactionType: "c2b",
        businessShortCode: parsed.businessShortCode || config.till,
        billRefNumber: parsed.billRefNumber,
        transTime: parsed.transTime,
        rawPayload: args.rawPayload,
        matchReason: "kill_switch",
        invoiceId: invoice.id,
        agencyId: invoice.agencyId,
        intentId: intent?.id,
      });
      return { duplicate: created.duplicate, settled: false, matchStatus: "UNMATCHED", matchReason: "kill_switch", transactionId: created.transaction.id, settledInvoice: null, settledIntentId: "" };
    }

    if (!intent) {
      const [open] = await tx
        .select()
        .from(paymentIntents)
        .where(
          and(
            eq(paymentIntents.invoiceId, invoice.id),
            ne(paymentIntents.status, "PAID")
          )
        )
        .orderBy(desc(paymentIntents.createdAt))
        .limit(1);
      intent = open ?? null;
    }
    if (!intent) {
      const now = new Date();
      const [createdIntent] = await tx
        .insert(paymentIntents)
        .values({
          id: `pay-${crypto.randomUUID().slice(0, 12)}`,
          reference: generatePaymentReference(now),
          agencyId: invoice.agencyId,
          invoiceId: invoice.id,
          amount: invoice.amount,
          currency: invoice.currency || "KES",
          status: "PENDING",
          method: "c2b_manual",
          phone: canonicalKenyanMsisdn(parsed.phone) || parsed.phone,
          payerName: parsed.senderName.slice(0, 120),
          businessShortCode: config.till,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      createdIntent.billRefNumber = createdIntent.reference;
      intent = createdIntent;
    }

    const amountDecision = evaluateSettlementAmount(invoice.amount, parsed.amount);
    if (!amountDecision.autoSettle) {
      const holdReason = amountDecision.reason === "partial_payment" ? "partial_payment" : "overpayment_review";
      const created = await insertUnmatchedWithinTx(tx, {
        receipt,
        amount: parsed.amount,
        phone: parsed.phone,
        payerName: parsed.senderName,
        transactionType: "c2b",
        businessShortCode: parsed.businessShortCode || config.till,
        billRefNumber: parsed.billRefNumber,
        transTime: parsed.transTime,
        rawPayload: args.rawPayload,
        matchReason: holdReason,
        invoiceId: invoice.id,
        agencyId: invoice.agencyId,
        intentId: intent.id,
      });
      return { duplicate: created.duplicate, settled: false, matchStatus: "UNMATCHED", matchReason: holdReason, transactionId: created.transaction.id, settledInvoice: null, settledIntentId: "" };
    }

    const settled = await settleWithinTx(tx, {
      intent,
      invoice,
      receipt,
      amount: parsed.amount,
      phone: parsed.phone,
      payerName: parsed.senderName,
      transactionType: "c2b",
      businessShortCode: parsed.businessShortCode || config.till,
      billRefNumber: parsed.billRefNumber || intent.reference,
      transTime: parsed.transTime,
      rawPayload: args.rawPayload,
      matchReason,
    });
    return {
      duplicate: settled.duplicate,
      settled: !settled.duplicate,
      matchStatus: settled.transaction.matchStatus,
      matchReason,
      transactionId: settled.transaction.id,
      settledInvoice: invoice,
      settledIntentId: intent.id,
    };
  });

  await updateCallbackLog(callbackLogId, {
    processed: true,
    paymentIntentId: outcome.settledIntentId || undefined,
    mpesaTransactionId: outcome.transactionId,
    error: outcome.duplicate ? "Duplicate receipt (already recorded)" : "",
  });
  if (outcome.settledInvoice && !outcome.duplicate) {
    const [paidInvoice] = await db
      .select()
      .from(agencyInvoices)
      .where(eq(agencyInvoices.id, outcome.settledInvoice.id))
      .limit(1);
    await auditSettlement({
      agencyId: outcome.settledInvoice.agencyId,
      intentId: outcome.settledIntentId,
      invoice: paidInvoice ?? outcome.settledInvoice,
      transaction: outcome.transactionId
        ? ((await db
            .select()
            .from(mpesaTransactions)
            .where(eq(mpesaTransactions.id, outcome.transactionId))
            .limit(1))[0] as MpesaTransactionRow)
        : ({} as MpesaTransactionRow),
      via: "manual Till payment (C2B)",
    });
  }
  return {
    duplicate: outcome.duplicate,
    settled: outcome.settled,
    matchStatus: outcome.matchStatus,
    matchReason: outcome.matchReason,
    transactionId: outcome.transactionId,
    intentId: outcome.settledIntentId || undefined,
    invoiceId: outcome.settledInvoice?.id,
  };
}

/* ------------------------------------------------------------------- reads */

/** Resolves an intent by payment reference, checkout id or invoice reference. */
async function resolveIntent(
  referenceRaw: string,
  scopeAgencyId: string | null
): Promise<{ intent: PaymentIntentRow; invoice: AgencyInvoiceRow } | null> {
  const raw = referenceRaw.trim();
  const norm = normalizeReference(raw);
  if (!raw) return null;
  const scope = scopeAgencyId
    ? eq(paymentIntents.agencyId, scopeAgencyId)
    : undefined;

  const byReference = scope
    ? await db
        .select()
        .from(paymentIntents)
        .where(and(scope, sql`upper(replace(${paymentIntents.reference}, '-', '')) = ${norm}`))
        .limit(1)
    : await db
        .select()
        .from(paymentIntents)
        .where(sql`upper(replace(${paymentIntents.reference}, '-', '')) = ${norm}`)
        .limit(1);
  let intent = byReference[0];
  if (!intent) {
    const byCheckout = scope
      ? await db
          .select()
          .from(paymentIntents)
          .where(and(scope, eq(paymentIntents.checkoutRequestId, raw)))
          .limit(1)
      : await db
          .select()
          .from(paymentIntents)
          .where(eq(paymentIntents.checkoutRequestId, raw))
          .limit(1);
    intent = byCheckout[0];
  }
  if (!intent) {
    const byInvoice = scope
      ? await db
          .select()
          .from(agencyInvoices)
          .where(
            and(
              eq(agencyInvoices.agencyId, scopeAgencyId as string),
              sql`upper(replace(${agencyInvoices.reference}, '-', '')) = ${norm}`
            )
          )
          .limit(1)
      : await db
          .select()
          .from(agencyInvoices)
          .where(sql`upper(replace(${agencyInvoices.reference}, '-', '')) = ${norm}`)
          .limit(1);
    const invoiceRow = byInvoice[0];
    if (invoiceRow) {
      const [latest] = await db
        .select()
        .from(paymentIntents)
        .where(eq(paymentIntents.invoiceId, invoiceRow.id))
        .orderBy(desc(paymentIntents.createdAt))
        .limit(1);
      intent = latest;
    }
  }
  if (!intent) return null;
  const [invoice] = await db
    .select()
    .from(agencyInvoices)
    .where(eq(agencyInvoices.id, intent.invoiceId))
    .limit(1);
  if (!invoice) return null;
  return { intent, invoice };
}

/**
 * Portal polling read: resolves the intent, lazily expires a stale PENDING
 * STK intent, best-effort queries Daraja once when no callback has landed,
 * and returns the fresh state. `scopeAgencyId` null = platform owner.
 */
export async function getPaymentStatus(
  reference: string,
  scopeAgencyId: string | null
): Promise<{ intent: PaymentIntentRow; invoice: AgencyInvoiceRow } | null> {
  let resolved = await resolveIntent(reference, scopeAgencyId);
  if (!resolved) return null;
  let { intent, invoice } = resolved;
  const now = new Date();

  const expiry = resolveIntentExpiry(intent, now);
  if (expiry.status) {
    const [expired] = await db
      .update(paymentIntents)
      .set({
        status: expiry.status,
        timedOutAt: expiry.status === "TIMED_OUT" ? now : null,
        timeoutReason: expiry.reason,
        resultDesc: expiry.reason,
        updatedAt: now,
      })
      .where(
        and(
          eq(paymentIntents.id, intent.id),
          eq(paymentIntents.status, "PENDING")
        )
      )
      .returning();
    if (expired) intent = expired;
  }

  if (intent.status === "PENDING" && intent.checkoutRequestId) {
    const createdRecently = now.getTime() - intent.createdAt.getTime() < 20_000;
    const queriedRecently =
      intent.lastQueriedAt !== null &&
      now.getTime() - intent.lastQueriedAt.getTime() < 30_000;
    if (!createdRecently && !queriedRecently) {
      await queryPlatformStkStatus(intent).catch(() => undefined);
      const refreshed = await resolveIntent(reference, scopeAgencyId);
      if (refreshed) {
        intent = refreshed.intent;
        invoice = refreshed.invoice;
      }
    }
  }
  return { intent, invoice };
}

export interface PlatformReceiptDto {
  receiptNumber: string;
  invoiceReference: string;
  paymentReference: string;
  agencyName: string;
  agencySlug: string;
  kind: string;
  description: string;
  planTier: string;
  months: number;
  amount: number;
  currency: string;
  status: string;
  till: string;
  tillOwner: string;
  mpesaReceiptNumber: string;
  phone: string;
  paidAt: string;
  generatedAt: string;
}

/** Receipt DTO for the printable view; mints a missing receipt number. */
export async function getPlatformReceipt(
  reference: string,
  scopeAgencyId: string | null
): Promise<PlatformReceiptDto | null> {
  const resolved = await resolveIntent(reference, scopeAgencyId);
  if (!resolved) return null;
  let { invoice } = resolved;
  const { intent } = resolved;
  if (scopeAgencyId && invoice.agencyId !== scopeAgencyId) return null;

  if (invoice.status === "PAID" && !invoice.receiptNumber) {
    const now = new Date();
    const [updated] = await db
      .update(agencyInvoices)
      .set({
        receiptNumber: generateReceiptNumber(now),
        receiptGeneratedAt: now,
        updatedAt: now,
      })
      .where(
        and(eq(agencyInvoices.id, invoice.id), eq(agencyInvoices.receiptNumber, ""))
      )
      .returning();
    if (updated) invoice = updated;
  }
  if (invoice.status !== "PAID") return null;

  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, invoice.agencyId))
    .limit(1);
  const config = platformBillingConfig();
  const settlingIntent =
    invoice.paymentIntentId && invoice.paymentIntentId !== intent.id
      ? ((await db
          .select()
          .from(paymentIntents)
          .where(eq(paymentIntents.id, invoice.paymentIntentId))
          .limit(1))[0] ?? intent)
      : intent;
  return {
    receiptNumber: invoice.receiptNumber,
    invoiceReference: invoice.reference,
    paymentReference: settlingIntent.reference,
    agencyName: agency?.name ?? "",
    agencySlug: agency?.slug ?? "",
    kind: invoice.kind,
    description: invoice.description,
    planTier: invoice.planTier,
    months: invoice.months,
    amount: invoice.amount,
    currency: invoice.currency || "KES",
    status: invoice.status,
    till: config.till,
    tillOwner: config.tillOwner,
    mpesaReceiptNumber: invoice.mpesaReceiptNumber || settlingIntent.mpesaReceiptNumber,
    phone: settlingIntent.phone,
    paidAt: (invoice.paidAt ?? settlingIntent.paidAt)?.toISOString() ?? "",
    generatedAt: (invoice.receiptGeneratedAt ?? invoice.paidAt)?.toISOString() ?? "",
  };
}

/* ------------------------------------------------------------ reconciliation */

export interface ReconciliationRow {
  transaction: MpesaTransactionRow;
  agencyName: string;
  candidateInvoices: Array<{
    id: string;
    reference: string;
    agencyName: string;
    amount: number;
    kind: string;
  }>;
}

export async function listReconciliationQueue(args: {
  status: string;
  limit?: number;
}): Promise<{ rows: ReconciliationRow[]; unmatchedCount: number; matchedCount: number }> {
  const status =
    args.status === "MATCHED" || args.status === "IGNORED" ? args.status : "UNMATCHED";
  const limit = Math.min(100, Math.max(1, args.limit ?? 50));
  const transactions = await db
    .select()
    .from(mpesaTransactions)
    .where(eq(mpesaTransactions.matchStatus, status))
    .orderBy(desc(mpesaTransactions.createdAt))
    .limit(limit);

  const [unmatchedCountRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(mpesaTransactions)
    .where(eq(mpesaTransactions.matchStatus, "UNMATCHED"));
  const [matchedCountRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(mpesaTransactions)
    .where(eq(mpesaTransactions.matchStatus, "MATCHED"));

  const agencyRows = await db
    .select({ id: agencies.id, name: agencies.name, ownerPhone: agencies.ownerPhone })
    .from(agencies);
  const agencyNameById = new Map(agencyRows.map((row) => [row.id, row.name]));
  const openInvoices = await db
    .select()
    .from(agencyInvoices)
    .where(eq(agencyInvoices.status, "PENDING"))
    .orderBy(desc(agencyInvoices.createdAt))
    .limit(200);

  const rows: ReconciliationRow[] = transactions.map((transaction) => {
    let candidates = openInvoices;
    if (transaction.invoiceId) {
      candidates = openInvoices.filter((row) => row.id === transaction.invoiceId);
    } else if (transaction.agencyId) {
      candidates = openInvoices.filter((row) => row.agencyId === transaction.agencyId);
    } else if (transaction.phone) {
      const ids = agencyRows
        .filter((agency) => samePhone(agency.ownerPhone, transaction.phone))
        .map((agency) => agency.id);
      candidates = openInvoices.filter((row) => ids.includes(row.agencyId));
    }
    // No hint matched: still offer the recent open invoices so the desk can
    // settle by payer confirmation (the match action itself is audited).
    if (candidates.length === 0) candidates = openInvoices;
    return {
      transaction,
      agencyName: transaction.agencyId ? agencyNameById.get(transaction.agencyId) ?? "" : "",
      candidateInvoices: candidates.slice(0, 10).map((row) => ({
        id: row.id,
        reference: row.reference,
        agencyName: agencyNameById.get(row.agencyId) ?? "",
        amount: row.amount,
        kind: row.kind,
      })),
    };
  });

  return {
    rows,
    unmatchedCount: Number(unmatchedCountRow?.count ?? 0),
    matchedCount: Number(matchedCountRow?.count ?? 0),
  };
}

/** Minimum length of a mandatory reconciliation note or audit reason. */
export const RECONCILIATION_NOTE_MIN = 8;

export function requireReconciliationNote(value: string, label = "Reconciliation note"): string {
  const clean = (value ?? "").trim();
  if (clean.length < RECONCILIATION_NOTE_MIN) {
    throw new PlatformBillingError(
      "NOTE_REQUIRED",
      `${label} is required (at least ${RECONCILIATION_NOTE_MIN} characters) so every manual decision is auditable.`,
      400
    );
  }
  return clean.slice(0, 500);
}

async function insertReconciliationAuditWithinTx(
  tx: TxClient,
  entry: {
    transaction: MpesaTransactionRow;
    action: "MATCH" | "UNMATCH" | "REVERSAL" | "IGNORE";
    matchedBy: string;
    matchedAt: Date;
    reconciliationNote: string;
    auditReason?: string;
    previousMatchStatus: string;
    newMatchStatus: string;
    invoiceId: string;
    previousInvoiceId: string;
    agencyId: string;
    /** Immutable session identity of the elevated actor who authorised this action. */
    actorId?: string;
    /** Explicit immutable reason (defaults to the note / audit reason). */
    reason?: string;
    /** Client IP recorded at the time of the action. */
    ip?: string;
  }
): Promise<ReconciliationAuditLogRow> {
  const [row] = await tx
    .insert(reconciliationAuditLog)
    .values({
      id: `ra-${crypto.randomUUID().slice(0, 12)}`,
      transactionId: entry.transaction.id,
      mpesaReceiptNumber: entry.transaction.mpesaReceiptNumber,
      action: entry.action,
      matchedBy: entry.matchedBy.slice(0, 160),
      matchedAt: entry.matchedAt,
      actorId: (entry.actorId ?? entry.matchedBy).slice(0, 160),
      reason: (entry.reason ?? entry.auditReason ?? entry.reconciliationNote).slice(0, 500),
      ip: (entry.ip ?? "").slice(0, 80),
      timestamp: entry.matchedAt,
      reconciliationNote: entry.reconciliationNote,
      auditReason: (entry.auditReason ?? "").slice(0, 500),
      previousMatchStatus: entry.previousMatchStatus,
      newMatchStatus: entry.newMatchStatus,
      invoiceId: entry.invoiceId,
      previousInvoiceId: entry.previousInvoiceId,
      agencyId: entry.agencyId,
      amount: entry.transaction.amount,
      createdAt: entry.matchedAt,
    })
    .returning();
  return row;
}

/**
 * Manual settlement of an unmatched transaction (admin queue action).
 * Requires `matchedBy`, `matchedAt` and a non-empty `reconciliationNote`, and
 * writes an immutable `reconciliation_audit_log` row inside the SAME atomic
 * transaction as the invoice settlement.
 */
export async function manualMatchTransaction(args: {
  transactionId: string;
  invoiceId: string;
  matchedBy: string;
  reconciliationNote: string;
  matchedAt?: Date;
  actorId?: string;
  ip?: string;
}): Promise<{
  transaction: MpesaTransactionRow;
  invoice: AgencyInvoiceRow;
  audit: ReconciliationAuditLogRow;
}> {
  const matchedBy = (args.matchedBy ?? "").trim();
  if (!matchedBy) {
    throw new PlatformBillingError("MATCHED_BY_REQUIRED", "matched_by is required.", 400);
  }
  const note = requireReconciliationNote(args.reconciliationNote);
  const matchedAt = args.matchedAt ?? new Date();

  const outcome = await db.transaction(async (tx) => {
    const [transaction] = await tx
      .select()
      .from(mpesaTransactions)
      .where(eq(mpesaTransactions.id, args.transactionId))
      .limit(1);
    if (!transaction) {
      throw new PlatformBillingError("NOT_FOUND", "Transaction not found.", 404);
    }
    if (transaction.matchStatus !== "UNMATCHED") {
      throw new PlatformBillingError(
        "ALREADY_RECONCILED",
        `This transaction is already ${transaction.matchStatus.toLowerCase()}.`,
        409
      );
    }
    const [invoice] = await tx
      .select()
      .from(agencyInvoices)
      .where(eq(agencyInvoices.id, args.invoiceId))
      .limit(1);
    if (!invoice) {
      throw new PlatformBillingError("INVOICE_NOT_FOUND", "Invoice not found.", 404);
    }
    if (invoice.status !== "PENDING") {
      throw new PlatformBillingError(
        "NOT_PAYABLE",
        `Invoice ${invoice.reference} is ${invoice.status.toLowerCase()}, not pending.`,
        409
      );
    }

    const [openIntent] = await tx
      .select()
      .from(paymentIntents)
      .where(
        and(
          eq(paymentIntents.invoiceId, invoice.id),
          ne(paymentIntents.status, "PAID")
        )
      )
      .orderBy(desc(paymentIntents.createdAt))
      .limit(1);
    let intent = openIntent ?? null;
    const now = matchedAt;
    if (!intent) {
      const [created] = await tx
        .insert(paymentIntents)
        .values({
          id: `pay-${crypto.randomUUID().slice(0, 12)}`,
          reference: generatePaymentReference(now),
          agencyId: invoice.agencyId,
          invoiceId: invoice.id,
          amount: invoice.amount,
          currency: invoice.currency || "KES",
          status: "PENDING",
          method: "c2b_manual",
          phone: canonicalKenyanMsisdn(transaction.phone) || transaction.phone,
          payerName: transaction.senderName,
          businessShortCode: transaction.businessShortCode || platformBillingConfig().till,
          billRefNumber: transaction.billRefNumber,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      intent = created;
    }

    const paidAt = transaction.transTime ?? now;
    const [updatedTx] = await tx
      .update(mpesaTransactions)
      .set({
        agencyId: invoice.agencyId,
        invoiceId: invoice.id,
        paymentIntentId: intent.id,
        matchStatus: "MATCHED",
        matchReason: "manual",
        reconciledByName: matchedBy.slice(0, 160),
        reconciledAt: now,
        matchedBy: matchedBy.slice(0, 160),
        matchedAt: now,
        reconciliationNote: note,
        notes: note,
        reversedAt: null,
        reversalReason: "",
        updatedAt: now,
      })
      .where(and(eq(mpesaTransactions.id, transaction.id), eq(mpesaTransactions.matchStatus, "UNMATCHED")))
      .returning();
    if (!updatedTx) {
      throw new PlatformBillingError("ALREADY_RECONCILED", "Transaction was reconciled concurrently.", 409);
    }

    await tx
      .update(paymentIntents)
      .set({
        status: "PAID",
        mpesaReceiptNumber: transaction.mpesaReceiptNumber,
        billRefNumber: intent.billRefNumber || transaction.billRefNumber,
        paidAt,
        resultCode: "0",
        resultDesc: "Settled manually by platform billing reconciliation.",
        updatedAt: now,
      })
      .where(eq(paymentIntents.id, intent.id));

    const receiptNumber = invoice.receiptNumber || generateReceiptNumber(now);
    const [updatedInvoice] = await tx
      .update(agencyInvoices)
      .set({
        status: "PAID",
        paidAt,
        mpesaReceiptNumber: transaction.mpesaReceiptNumber,
        receiptNumber,
        receiptGeneratedAt: invoice.receiptNumber ? invoice.receiptGeneratedAt : now,
        paymentIntentId: intent.id,
        updatedAt: now,
      })
      .where(and(eq(agencyInvoices.id, invoice.id), eq(agencyInvoices.status, "PENDING")))
      .returning();

    await activatePlanWithinTx(tx, invoice, now);
    await grantEntitlementsWithinTx(tx, invoice, now);
    const audit = await insertReconciliationAuditWithinTx(tx, {
      transaction: updatedTx,
      action: "MATCH",
      matchedBy,
      matchedAt: now,
      reconciliationNote: note,
      previousMatchStatus: "UNMATCHED",
      newMatchStatus: "MATCHED",
      invoiceId: invoice.id,
      previousInvoiceId: "",
      agencyId: invoice.agencyId,
      actorId: args.actorId,
      reason: note,
      ip: args.ip,
    });
    return { transaction: updatedTx, invoice: updatedInvoice, audit };
  });

  await writeAuditLog({
    agencyId: outcome.invoice.agencyId,
    actorRole: "admin",
    actorName: matchedBy,
    action: "platform_billing.manual_match",
    entityType: "mpesa_transaction",
    entityId: args.transactionId,
    summary: `Manually matched ${outcome.transaction.mpesaReceiptNumber} (${formatKES(outcome.transaction.amount)}) to invoice ${outcome.invoice.reference}.`,
    metadata: {
      invoiceId: outcome.invoice.id,
      receiptNumber: outcome.invoice.receiptNumber,
      reconciliationNote: note,
      auditLogId: outcome.audit.id,
    },
  });
  return outcome;
}

/** Parks an unmatched transaction as IGNORED (not platform income). */
export async function ignoreTransaction(args: {
  transactionId: string;
  matchedBy: string;
  reconciliationNote: string;
  matchedAt?: Date;
  actorId?: string;
  ip?: string;
}): Promise<{ transaction: MpesaTransactionRow; audit: ReconciliationAuditLogRow }> {
  const matchedBy = (args.matchedBy ?? "").trim();
  if (!matchedBy) {
    throw new PlatformBillingError("MATCHED_BY_REQUIRED", "matched_by is required.", 400);
  }
  const note = requireReconciliationNote(args.reconciliationNote);
  const matchedAt = args.matchedAt ?? new Date();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(mpesaTransactions)
      .where(eq(mpesaTransactions.id, args.transactionId))
      .limit(1);
    if (!existing) {
      throw new PlatformBillingError("NOT_FOUND", "Transaction not found.", 404);
    }
    if (existing.matchStatus !== "UNMATCHED") {
      throw new PlatformBillingError(
        "ALREADY_RECONCILED",
        `This transaction is already ${existing.matchStatus.toLowerCase()}.`,
        409
      );
    }
    const [updated] = await tx
      .update(mpesaTransactions)
      .set({
        matchStatus: "IGNORED",
        reconciledByName: matchedBy.slice(0, 160),
        reconciledAt: matchedAt,
        matchedBy: matchedBy.slice(0, 160),
        matchedAt,
        reconciliationNote: note,
        notes: note,
        updatedAt: matchedAt,
      })
      .where(and(eq(mpesaTransactions.id, args.transactionId), eq(mpesaTransactions.matchStatus, "UNMATCHED")))
      .returning();
    if (!updated) {
      throw new PlatformBillingError("ALREADY_RECONCILED", "Transaction was reconciled concurrently.", 409);
    }
    const audit = await insertReconciliationAuditWithinTx(tx, {
      transaction: updated,
      action: "IGNORE",
      matchedBy,
      matchedAt,
      reconciliationNote: note,
      previousMatchStatus: "UNMATCHED",
      newMatchStatus: "IGNORED",
      invoiceId: "",
      previousInvoiceId: "",
      agencyId: existing.agencyId ?? "",
      actorId: args.actorId,
      reason: note,
      ip: args.ip,
    });
    await writeAuditLog({
      agencyId: existing.agencyId ?? "",
      actorRole: "admin",
      actorName: matchedBy,
      action: "platform_billing.transaction_ignored",
      entityType: "mpesa_transaction",
      entityId: args.transactionId,
      summary: `Marked ${existing.mpesaReceiptNumber} (${formatKES(existing.amount)}) as ignored — not platform billing income.`,
      metadata: { reconciliationNote: note, auditLogId: audit.id },
    });
    return { transaction: updated, audit };
  });
}

/**
 * Reversal / unmatch of a manually MATCHED transaction. Only permitted with a
 * non-empty `auditReason`; appends a new immutable audit row (history is never
 * edited or deleted) and returns the paid invoice to PENDING.
 */
export async function unmatchTransaction(args: {
  transactionId: string;
  matchedBy: string;
  auditReason: string;
  matchedAt?: Date;
  actorId?: string;
  ip?: string;
}): Promise<{ transaction: MpesaTransactionRow; invoice: AgencyInvoiceRow | null; audit: ReconciliationAuditLogRow }> {
  const matchedBy = (args.matchedBy ?? "").trim();
  if (!matchedBy) {
    throw new PlatformBillingError("MATCHED_BY_REQUIRED", "matched_by is required.", 400);
  }
  const auditReason = requireReconciliationNote(args.auditReason, "Unmatch / reversal audit reason");
  const matchedAt = args.matchedAt ?? new Date();

  return db.transaction(async (tx) => {
    const [transaction] = await tx
      .select()
      .from(mpesaTransactions)
      .where(eq(mpesaTransactions.id, args.transactionId))
      .limit(1);
    if (!transaction) {
      throw new PlatformBillingError("NOT_FOUND", "Transaction not found.", 404);
    }
    if (transaction.matchStatus !== "MATCHED") {
      throw new PlatformBillingError(
        "NOT_MATCHED",
        `Only MATCHED transactions can be reversed (currently ${transaction.matchStatus.toLowerCase()}).`,
        409
      );
    }
    if (transaction.matchReason === "manual" && transaction.matchedBy) {
      // Manual matches still require an audit reason, which is checked above.
    }
    let invoice: AgencyInvoiceRow | null = null;
    const previousInvoiceId = transaction.invoiceId ?? "";
    if (previousInvoiceId) {
      const [found] = await tx
        .select()
        .from(agencyInvoices)
        .where(eq(agencyInvoices.id, previousInvoiceId))
        .limit(1);
      if (
        found &&
        found.status === "PAID" &&
        found.mpesaReceiptNumber === transaction.mpesaReceiptNumber
      ) {
        const [reverted] = await tx
          .update(agencyInvoices)
          .set({
            status: "PENDING",
            paidAt: null,
            mpesaReceiptNumber: "",
            receiptNumber: "",
            receiptGeneratedAt: null,
            paymentIntentId: "",
            updatedAt: matchedAt,
          })
          .where(
            and(
              eq(agencyInvoices.id, found.id),
              eq(agencyInvoices.status, "PAID"),
              eq(agencyInvoices.mpesaReceiptNumber, transaction.mpesaReceiptNumber)
            )
          )
          .returning();
        invoice = reverted ?? null;
        if (transaction.paymentIntentId) {
          await tx
            .update(paymentIntents)
            .set({
              status: "EXPIRED",
              mpesaReceiptNumber: "",
              paidAt: null,
              resultDesc: "Reversed by reconciliation audit.",
              updatedAt: matchedAt,
            })
            .where(eq(paymentIntents.id, transaction.paymentIntentId));
        }
        await tx
          .update(agencyEntitlements)
          .set({ status: "REVOKED", updatedAt: matchedAt })
          .where(
            and(
              eq(agencyEntitlements.invoiceId, found.id),
              eq(agencyEntitlements.status, "ACTIVE")
            )
          );
      } else if (found && found.status === "PAID") {
        throw new PlatformBillingError(
          "INVOICE_STATE_CHANGED",
          "The linked invoice is no longer settled by this receipt — reversal refused.",
          409
        );
      }
    }

    const [updated] = await tx
      .update(mpesaTransactions)
      .set({
        matchStatus: "UNMATCHED",
        matchReason: "reversed",
        invoiceId: null,
        paymentIntentId: null,
        matchedBy: "",
        matchedAt: null,
        reconciledByName: "",
        reconciledAt: null,
        reconciliationNote: "",
        notes: "",
        reversedAt: matchedAt,
        reversalReason: auditReason,
        updatedAt: matchedAt,
      })
      .where(
        and(eq(mpesaTransactions.id, transaction.id), eq(mpesaTransactions.matchStatus, "MATCHED"))
      )
      .returning();
    if (!updated) {
      throw new PlatformBillingError("ALREADY_RECONCILED", "Transaction changed concurrently.", 409);
    }
    const audit = await insertReconciliationAuditWithinTx(tx, {
      transaction: updated,
      action: "UNMATCH",
      matchedBy,
      matchedAt,
      reconciliationNote: "",
      auditReason,
      previousMatchStatus: "MATCHED",
      newMatchStatus: "UNMATCHED",
      invoiceId: "",
      previousInvoiceId,
      agencyId: transaction.agencyId ?? "",
      actorId: args.actorId,
      reason: auditReason,
      ip: args.ip,
    });
    await writeAuditLog({
      agencyId: transaction.agencyId ?? "",
      actorRole: "admin",
      actorName: matchedBy,
      action: "platform_billing.unmatch",
      entityType: "mpesa_transaction",
      entityId: transaction.id,
      summary: `Reversed manual match of ${transaction.mpesaReceiptNumber} (${formatKES(transaction.amount)}).`,
      metadata: { auditReason, previousInvoiceId, auditLogId: audit.id },
    });
    return { transaction: updated, invoice, audit };
  });
}

/** Read-only view of the immutable reconciliation audit trail. */
export async function listReconciliationAuditLog(limit = 50): Promise<ReconciliationAuditLogRow[]> {
  return db
    .select()
    .from(reconciliationAuditLog)
    .orderBy(desc(reconciliationAuditLog.createdAt))
    .limit(Math.min(100, Math.max(1, limit)));
}

/* ------------------------------------------------------- monthly lifecycle */

/**
 * Idempotent recurring monthly subscription invoice generator.
 *
 * One PENDING invoice per partner agency per `YYYY-MM` billing period,
 * protected by `uq_agency_invoices_agency_period` and an application check.
 * Each invoice carries a due date and a grace period used by reminders and
 * entitlement degradation. Safe to call repeatedly or concurrently.
 */
export async function generateMonthlyInvoices(
  period?: string,
  now: Date = new Date()
): Promise<{ period: string; created: AgencyInvoiceRow[]; skipped: number }> {
  const config = billingLifecycleConfig();
  const targetPeriod = period ?? billingPeriodFor(now);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(targetPeriod)) {
    throw new PlatformBillingError("INVALID_PERIOD", "Billing period must be YYYY-MM.", 400);
  }
  const schedule = computeInvoiceSchedule(targetPeriod, now, config);
  const partnerAgencies = await db
    .select()
    .from(agencies)
    .where(eq(agencies.isPlatformOwner, false));
  const existing = await db
    .select({ agencyId: agencyInvoices.agencyId })
    .from(agencyInvoices)
    .where(
      and(
        eq(agencyInvoices.kind, "subscription"),
        eq(agencyInvoices.billingPeriod, targetPeriod)
      )
    );
  const alreadyIssued = new Set(existing.map((row) => row.agencyId));
  const created: AgencyInvoiceRow[] = [];
  let skipped = 0;
  for (const agency of partnerAgencies) {
    if (agency.subscriptionStatus === "suspended") {
      skipped += 1;
      continue;
    }
    if (alreadyIssued.has(agency.id)) {
      skipped += 1;
      continue;
    }
    const tier = normalizePlanTier(agency.planTier);
    const amount = monthlySubscriptionAmount(tier) || PLAN_MONTHLY_PRICE_KES.starter;
    try {
      const invoice = await createAgencyInvoice({
        agencyId: agency.id,
        kind: "subscription",
        planTier: tier,
        months: 1,
        amount,
        billingPeriod: targetPeriod,
        dueAt: schedule.dueAt,
        graceEndsAt: schedule.graceEndsAt,
        autoGenerated: true,
        description: `${tier[0].toUpperCase()}${tier.slice(1)} plan — ${targetPeriod}`,
        notes: "Recurring monthly platform subscription invoice.",
        createdByName: "Ambua Nest recurring billing",
      });
      created.push(invoice);
      alreadyIssued.add(agency.id);
    } catch (error) {
      if (isUniqueViolation(error)) {
        skipped += 1;
        continue;
      }
      throw error;
    }
  }
  return { period: targetPeriod, created, skipped };
}

async function dispatchReminderHook(args: {
  channel: "sms" | "whatsapp" | "email";
  invoice: AgencyInvoiceRow;
  agency: typeof agencies.$inferSelect;
  stage: ReminderStage;
  subject: string;
  body: string;
  config: BillingLifecycleConfig;
}): Promise<{ status: string; providerRef: string; recipient: string; error: string }> {
  const { channel, invoice, agency, stage, subject, body, config } = args;
  if (channel === "sms") {
    const recipient = agency.ownerPhone || "";
    if (!recipient) return { status: "skipped", providerRef: "", recipient, error: "No owner phone" };
    if (config.smsGatewayUrl) {
      const urlCheck = validateOutboundUrl(config.smsGatewayUrl);
      if (!urlCheck.ok) {
        return { status: "failed", providerRef: "", recipient, error: `SSRF guard: ${urlCheck.reason}` };
      }
      try {
        const res = await fetch(config.smsGatewayUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(config.smsGatewayToken ? { Authorization: `Bearer ${config.smsGatewayToken}` } : {}),
          },
          cache: "no-store",
          body: JSON.stringify({ to: recipient, message: body, subject, invoiceReference: invoice.reference, stage }),
        });
        const ref = await res.text().catch(() => "");
        return {
          status: res.ok ? "sent" : "failed",
          providerRef: ref.slice(0, 200),
          recipient,
          error: res.ok ? "" : `SMS gateway HTTP ${res.status}`,
        };
      } catch (error) {
        return { status: "failed", providerRef: "", recipient, error: String(error).slice(0, 200) };
      }
    }
    // No SMS gateway configured: record the hand-off link for the billing desk.
    return { status: "queued", providerRef: buildSmsLink(recipient, body), recipient, error: "" };
  }
  if (channel === "whatsapp") {
    const recipient = agency.ownerPhone || "";
    if (!recipient) return { status: "skipped", providerRef: "", recipient, error: "No owner phone" };
    const outcome = await dispatchWhatsApp({
      agencyId: agency.id,
      to: recipient,
      body,
      idempotencyKey: `billing:${invoice.id}:${stage}`,
      relatedType: "reminder",
      urgent: stage === "final",
    }).catch((error) => ({
      outcome: "failed" as const,
      messageId: "",
      logId: "",
      error: String(error).slice(0, 200),
    }));
    const status =
      outcome.outcome === "sent" || outcome.outcome === "queued_quiet_hours"
        ? "queued"
        : outcome.outcome === "skipped_duplicate"
          ? "sent"
          : outcome.outcome;
    return {
      status,
      providerRef: outcome.messageId || outcome.logId || outcome.outcome,
      recipient,
      error: outcome.error || (status === "failed" ? outcome.outcome : ""),
    };
  }
  const recipient = agency.ownerEmail || agency.contactEmail || agency.email || "";
  if (!recipient) return { status: "skipped", providerRef: "", recipient, error: "No email address" };
  if (config.emailGatewayUrl) {
    const urlCheck = validateOutboundUrl(config.emailGatewayUrl);
    if (!urlCheck.ok) {
      return { status: "failed", providerRef: "", recipient, error: `SSRF guard: ${urlCheck.reason}` };
    }
    try {
      const res = await fetch(config.emailGatewayUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(config.emailGatewayToken ? { Authorization: `Bearer ${config.emailGatewayToken}` } : {}),
        },
        cache: "no-store",
        body: JSON.stringify({ to: recipient, subject, body, invoiceReference: invoice.reference, stage }),
      });
      const ref = await res.text().catch(() => "");
      return {
        status: res.ok ? "sent" : "failed",
        providerRef: ref.slice(0, 200),
        recipient,
        error: res.ok ? "" : `Email gateway HTTP ${res.status}`,
      };
    } catch (error) {
      return { status: "failed", providerRef: "", recipient, error: String(error).slice(0, 200) };
    }
  }
  return {
    status: "queued",
    providerRef: `mailto:${recipient}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`.slice(0, 2000),
    recipient,
    error: "",
  };
}

/**
 * Sends due / overdue / final-grace reminders via SMS, WhatsApp and email
 * hooks, idempotently per invoice + stage + channel (`billing_reminders`).
 */
export async function sendBillingReminders(now: Date = new Date()): Promise<{
  processed: number;
  hooksRecorded: number;
}> {
  const config = billingLifecycleConfig();
  const pending = await db
    .select()
    .from(agencyInvoices)
    .where(eq(agencyInvoices.status, "PENDING"))
    .orderBy(agencyInvoices.dueAt)
    .limit(200);
  const agencyRows = await db.select().from(agencies);
  const agencyById = new Map(agencyRows.map((row) => [row.id, row]));
  let processed = 0;
  let hooksRecorded = 0;

  for (const invoice of pending) {
    const stage = selectReminderStage(invoice, now, config.graceDays);
    if (!stage) continue;
    const agency = agencyById.get(invoice.agencyId);
    if (!agency || agency.isPlatformOwner) continue;
    const { subject, body } = buildBillingReminderMessage({
      stage,
      invoiceReference: invoice.reference,
      amount: invoice.amount,
      dueAt: invoice.dueAt ?? now,
      graceEndsAt: invoice.graceEndsAt,
      till: config.till,
      tillOwner: config.tillOwner,
      portalUrl: config.portalUrl,
    });
    for (const channel of config.reminderChannels) {
      const [claim] = await db
        .insert(billingReminders)
        .values({
          id: `brm-${crypto.randomUUID().slice(0, 12)}`,
          invoiceId: invoice.id,
          agencyId: invoice.agencyId,
          stage,
          channel,
          status: "queued",
          message: body.slice(0, 2000),
        })
        .onConflictDoNothing({
          target: [billingReminders.invoiceId, billingReminders.stage, billingReminders.channel],
        })
        .returning();
      if (!claim) continue; // this stage+channel already fired
      const result = await dispatchReminderHook({
        channel,
        invoice,
        agency,
        stage,
        subject,
        body,
        config,
      });
      await db
        .update(billingReminders)
        .set({
          status: result.status,
          providerRef: result.providerRef,
          recipient: result.recipient,
          error: result.error,
        })
        .where(eq(billingReminders.id, claim.id));
      hooksRecorded += 1;
    }
    await db
      .update(agencyInvoices)
      .set({
        reminderCount: (invoice.reminderCount ?? 0) + 1,
        lastRemindedAt: now,
        updatedAt: now,
      })
      .where(eq(agencyInvoices.id, invoice.id));
    processed += 1;
  }
  return { processed, hooksRecorded };
}

/* --------------------------------------------------- retention / deletion */

/**
 * Data-minimisation hooks aligned with the platform account-deletion policy.
 *
 * Financial evidence (amounts, M-Pesa receipt numbers, SHA-256 phone/digest
 * hashes, timestamps, immutable audit rows) is retained for reconciliation and
 * statutory record-keeping, while raw personal data (plaintext phone numbers,
 * sender names, raw callback payloads, user agents) is redacted after the
 * retention window or when a workspace is deleted. No financial proof is lost.
 */
export async function purgeExpiredBillingPii(
  retentionDays = 90,
  now: Date = new Date()
): Promise<{ callbacks: number; transactions: number; intents: number; sessions: number }> {
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  const [callbacks, transactions, intents, sessions] = await Promise.all([
    db
      .update(mpesaCallbacks)
      .set({ phone: "", rawPayload: "", amount: 0 })
      .where(and(lt(mpesaCallbacks.createdAt, cutoff), ne(mpesaCallbacks.phone, "")))
      .returning({ id: mpesaCallbacks.id }),
    db
      .update(mpesaTransactions)
      .set({ phone: "", senderName: "", rawPayload: "" })
      .where(
        and(
          lt(mpesaTransactions.createdAt, cutoff),
          eq(mpesaTransactions.matchStatus, "IGNORED")
        )
      )
      .returning({ id: mpesaTransactions.id }),
    db
      .update(paymentIntents)
      .set({ phone: "", payerName: "" })
      .where(
        and(
          lt(paymentIntents.createdAt, cutoff),
          inArray(paymentIntents.status, ["FAILED", "EXPIRED", "TIMED_OUT"])
        )
      )
      .returning({ id: paymentIntents.id }),
    db
      .update(authSessions)
      .set({ userAgent: "" })
      .where(and(lt(authSessions.createdAt, cutoff), ne(authSessions.userAgent, "")))
      .returning({ id: authSessions.id }),
  ]);
  return {
    callbacks: callbacks.length,
    transactions: transactions.length,
    intents: intents.length,
    sessions: sessions.length,
  };
}

/** Redacts personal data for one agency on workspace deletion. */
export async function redactAgencyBillingPii(agencyId: string): Promise<void> {
  const clean = agencyId.trim();
  if (!clean) return;
  await Promise.all([
    db
      .update(paymentIntents)
      .set({ phone: "", payerName: "" })
      .where(eq(paymentIntents.agencyId, clean)),
    db
      .update(mpesaTransactions)
      .set({ phone: "", senderName: "", rawPayload: "" })
      .where(eq(mpesaTransactions.agencyId, clean)),
    db
      .update(authSessions)
      .set({ userAgent: "", ipHash: "" })
      .where(eq(authSessions.agencyId, clean)),
  ]);
}

/** One-shot lifecycle sweep for the cron endpoint. */
export async function runPlatformBillingLifecycle(options?: {
  now?: Date;
  sweepIntents?: boolean;
  generateInvoices?: boolean;
  sendReminders?: boolean;
  purgePii?: boolean;
}): Promise<{
  ok: true;
  period: string;
  intents: { scanned: number; expired: number; timedOut: number };
  invoices: { created: number; skipped: number };
  reminders: { processed: number; hooksRecorded: number };
  piiPurged: { callbacks: number; transactions: number; intents: number; sessions: number };
}> {
  const now = options?.now ?? new Date();
  const config = billingLifecycleConfig();
  const intents = options?.sweepIntents === false
    ? { scanned: 0, expired: 0, timedOut: 0 }
    : await sweepExpiredPaymentIntents(now, config.intentExpiryPolicy);
  const invoices = options?.generateInvoices === false
    ? { created: 0, skipped: 0 }
    : await (async () => {
        const result = await generateMonthlyInvoices(billingPeriodFor(now), now);
        return { created: result.created.length, skipped: result.skipped };
      })();
  const reminders = options?.sendReminders === false
    ? { processed: 0, hooksRecorded: 0 }
    : await sendBillingReminders(now);
  const piiPurged = options?.purgePii === false
    ? { callbacks: 0, transactions: 0, intents: 0, sessions: 0 }
    : await purgeExpiredBillingPii(90, now);
  return {
    ok: true,
    period: billingPeriodFor(now),
    intents: { scanned: intents.scanned, expired: intents.expired, timedOut: intents.timedOut },
    invoices,
    reminders,
    piiPurged,
  };
}

/* ------------------------------------------------------------- entitlements */

export interface AgencyEntitlementsResult extends EntitlementSnapshot {
  agencyId: string;
  till: string;
  tillOwner: string;
}

/**
 * Feature entitlement snapshot tied to `agency_invoices.status = 'PAID'`.
 * Graceful degradation only pauses new boost / extra-seat usage; it NEVER
 * hides invoices, locks receipts or blocks the billing/payment screens.
 */
export async function getAgencyEntitlements(
  agencyId: string,
  now: Date = new Date()
): Promise<AgencyEntitlementsResult | null> {
  const [agency] = await db
    .select({ id: agencies.id, planTier: agencies.planTier })
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);
  if (!agency) return null;
  const [invoices, grants, usageRows] = await Promise.all([
    db
      .select()
      .from(agencyInvoices)
      .where(eq(agencyInvoices.agencyId, agencyId))
      .orderBy(desc(agencyInvoices.createdAt))
      .limit(200),
    db
      .select()
      .from(agencyEntitlements)
      .where(eq(agencyEntitlements.agencyId, agencyId)),
    db
      .select({ featureKey: agencyFeatureUsage.featureKey })
      .from(agencyFeatureUsage)
      .where(eq(agencyFeatureUsage.agencyId, agencyId)),
  ]);
  const usage: Partial<Record<FeatureKey, number>> = {};
  for (const row of usageRows) {
    if (row.featureKey === "listing_boost" || row.featureKey === "extra_caretaker_seats") {
      usage[row.featureKey] = (usage[row.featureKey] ?? 0) + 1;
    }
  }
  const config = billingLifecycleConfig();
  const snapshot = computeEntitlements({
    now,
    graceDays: config.graceDays,
    agencyPlanTier: agency.planTier,
    invoices,
    grants,
    usage,
  });
  return {
    ...snapshot,
    agencyId,
    till: config.till,
    tillOwner: config.tillOwner,
  };
}

/** Enforces the PAID-invoice gate for a gated feature (402 when degraded). */
export async function consumeAgencyFeature(args: {
  agencyId: string;
  featureKey: FeatureKey;
  actorName: string;
  note?: string;
}): Promise<{ ok: true; entitlementId: string; remaining: number }> {
  const snapshot = await getAgencyEntitlements(args.agencyId);
  if (!snapshot) {
    throw new PlatformBillingError("AGENCY_NOT_FOUND", "Agency not found.", 404);
  }
  const decision = snapshot.features[args.featureKey];
  if (!decision.allowed) {
    throw new PlatformBillingError(
      "ENTITLEMENT_REQUIRED",
      decision.reason || "A paid subscription in good standing is required for this feature.",
      402
    );
  }
  const [grant] = await db
    .select()
    .from(agencyEntitlements)
    .where(
      and(
        eq(agencyEntitlements.agencyId, args.agencyId),
        eq(agencyEntitlements.featureKey, args.featureKey),
        eq(agencyEntitlements.status, "ACTIVE")
      )
    )
    .orderBy(desc(agencyEntitlements.createdAt))
    .limit(1);
  const [usage] = await db
    .insert(agencyFeatureUsage)
    .values({
      id: `feu-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: args.agencyId,
      featureKey: args.featureKey,
      entitlementId: grant?.id ?? null,
      actorName: args.actorName.slice(0, 160),
      note: (args.note ?? "").trim().slice(0, 300),
    })
    .returning();
  await writeAuditLog({
    agencyId: args.agencyId,
    actorRole: "admin",
    actorName: args.actorName,
    action: "platform_billing.feature_used",
    entityType: "agency_entitlement",
    entityId: usage.id,
    summary: `${args.featureKey} used (remaining quota ${Math.max(0, decision.remaining - 1)}).`,
    metadata: { entitlementId: grant?.id ?? "", remaining: Math.max(0, decision.remaining - 1) },
  });
  return { ok: true, entitlementId: grant?.id ?? "", remaining: Math.max(0, decision.remaining - 1) };
}
