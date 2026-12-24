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
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  agencyInvoices,
  mpesaCallbacks,
  mpesaTransactions,
  paymentIntents,
  type AgencyInvoiceRow,
  type MpesaTransactionRow,
  type PaymentIntentRow,
} from "@/db/schema";
import { writeAuditLog } from "./audit";
import { formatKES } from "./format";
import {
  darajaAccessToken,
  darajaTimestamp,
  stkEnvironment,
  stkPassword,
} from "./mpesa-stk";
import { normalizeKenyanPhone, samePhone, toWhatsAppMsisdn } from "./phone";
import { clientIpFromRequest } from "./rate-limit";
import { sha256 } from "./session";
import {
  INTENT_EXPIRY_MS,
  PLAN_MONTHLY_PRICE_KES,
  PLATFORM_TILL_DEFAULT,
  PLATFORM_TILL_OWNER_DEFAULT,
  PLAN_UNIT_LIMITS,
  amountsEqual,
  coversAmount,
  generateInvoiceReference,
  generatePaymentReference,
  generateReceiptNumber,
  ipMatchesAllowlist,
  normalizeReceiptNumber,
  normalizeReference,
  roundMoney,
  timingSafeStringEqual,
  type ParsedC2bPayload,
  type ParsedStkCallback,
} from "./platform-billing-core";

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

  const stkCallbackUrl =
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
  if (!stkCallbackUrl) problems.push("STK callback URL is not set (set NEXT_PUBLIC_APP_URL)");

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

/** Logs every webhook payload before it is acted on (evidence + replay). */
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

export interface CallbackGuard {
  ok: boolean;
  status: number;
  error: string;
  tokenValid: boolean;
  ip: string;
  ipHash: string;
}

/**
 * Webhook guard, applied before any payload is trusted or logged:
 *   1. Optional IP allowlist (`MPESA_CALLBACK_ALLOWED_IPS`, exact/CIDR) —
 *      off by default because Safaricom egress ranges rotate; see docs.
 *   2. Shared-secret callback token (`?token=` or `x-ambua-callback-token`),
 *      timing-safe compared. Safaricom does not sign callbacks, so the
 *      secret-bearing callback URL registered on the Daraja app IS the
 *      signature. Unset token = accepted (backward-compatible local dev),
 *      and `tokenValid` on the log row records which mode handled it.
 */
export function verifyPlatformCallback(request: NextRequest): CallbackGuard {
  const ip = clientIpFromRequest(request);
  const ipHash = ip ? sha256(ip) : "";
  const allowlist = (process.env.MPESA_CALLBACK_ALLOWED_IPS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!ipMatchesAllowlist(ip, allowlist)) {
    return { ok: false, status: 403, error: "Callback source is not allowlisted", tokenValid: false, ip, ipHash };
  }
  const configured = process.env.MPESA_CALLBACK_TOKEN?.trim() ?? "";
  if (!configured) {
    return { ok: true, status: 200, error: "", tokenValid: true, ip, ipHash };
  }
  const provided =
    request.nextUrl.searchParams.get("token") ??
    request.headers.get("x-ambua-callback-token") ??
    "";
  const valid = timingSafeStringEqual(provided, configured);
  return {
    ok: valid,
    status: valid ? 200 : 401,
    error: valid ? "" : "Invalid callback token",
    tokenValid: valid,
    ip,
    ipHash,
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
  const dueAt =
    input.dueAt !== undefined
      ? input.dueAt
      : new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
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
          dueAt,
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
  code: "CREATED" | "DUPLICATE" | "MANUAL_FALLBACK" | "PROVIDER_ERROR" | "INVALID_INPUT" | "NOT_PAYABLE";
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
  const agencyId = input.agencyId.trim();
  const invoiceId = input.invoiceId.trim();
  const phone = toWhatsAppMsisdn(input.phone) || normalizeKenyanPhone(input.phone);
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
    return {
      ok: replay.status !== "FAILED" && replay.status !== "EXPIRED",
      code: "DUPLICATE",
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
      summary: `${formatKES(invoice.amount)} STK Push to ${phone} for invoice ${invoice.reference} (Till ${config.till}).`,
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
  const tier = invoice.planTier;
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
      subscriptionEndsAt: new Date(base.getTime() + months * 30 * 24 * 60 * 60 * 1000),
      maxUnitsLimit: PLAN_UNIT_LIMITS[tier],
      updatedAt: now,
    })
    .where(eq(agencies.id, invoice.agencyId));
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
  const overpaid = roundMoney(args.amount) - roundMoney(args.invoice.amount);
  const [inserted] = await tx
    .insert(mpesaTransactions)
    .values({
      id: `mpx-${crypto.randomUUID().slice(0, 12)}`,
      mpesaReceiptNumber: receipt,
      agencyId: args.invoice.agencyId,
      invoiceId: args.invoice.id,
      paymentIntentId: args.intent.id,
      amount: roundMoney(args.amount),
      phone: (args.phone || args.intent.phone || "").trim().slice(0, 40),
      senderName: (args.payerName || "").trim().slice(0, 120),
      billRefNumber: (args.billRefNumber || args.intent.reference).trim().slice(0, 60),
      businessShortCode: args.businessShortCode,
      transactionType: args.transactionType,
      transTime: args.transTime,
      matchStatus: "MATCHED",
      matchReason: args.matchReason,
      notes:
        overpaid > 0.01
          ? `Overpaid by KES ${overpaid.toFixed(2)} — settled in full; excess held as platform credit.`
          : "",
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
    .where(eq(paymentIntents.id, args.intent.id));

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
    .where(eq(agencyInvoices.id, args.invoice.id));

  await activatePlanWithinTx(tx, args.invoice, now);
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

  const amount = parsed.amount > 0 ? parsed.amount : intent.amount;
  if (!coversAmount(intent.amount, amount)) {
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
        matchReason: "amount_mismatch",
        intentId: intent.id,
        invoiceId: invoice.id,
        agencyId: invoice.agencyId,
      })
    );
    await db
      .update(paymentIntents)
      .set({
        resultDesc: `Received KES ${roundMoney(amount).toFixed(2)} of KES ${roundMoney(intent.amount).toFixed(2)} due — flagged for reconciliation.`,
        updatedAt: new Date(),
      })
      .where(eq(paymentIntents.id, intent.id));
    await updateCallbackLog(callbackLogId, {
      processed: true,
      paymentIntentId: intent.id,
      mpesaTransactionId: created.transaction.id,
      error: created.duplicate ? "Duplicate receipt (already recorded)" : "Amount mismatch — unmatched",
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
      // Phone match: exactly one agency (by owner phone) with exactly one
      // open invoice for the received amount may auto-settle.
      const allAgencies = await tx
        .select({ id: agencies.id, ownerPhone: agencies.ownerPhone })
        .from(agencies);
      const agencyIds = allAgencies
        .filter((agency) => samePhone(agency.ownerPhone, parsed.phone))
        .map((agency) => agency.id);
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
          phone: toWhatsAppMsisdn(parsed.phone) || parsed.phone,
          payerName: parsed.senderName.slice(0, 120),
          businessShortCode: config.till,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      createdIntent.billRefNumber = createdIntent.reference;
      intent = createdIntent;
    }

    if (!coversAmount(invoice.amount, parsed.amount)) {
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
        matchReason: "amount_mismatch",
        invoiceId: invoice.id,
        agencyId: invoice.agencyId,
        intentId: intent.id,
      });
      return { duplicate: created.duplicate, settled: false, matchStatus: "UNMATCHED", matchReason: "amount_mismatch", transactionId: created.transaction.id, settledInvoice: null, settledIntentId: "" };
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

  if (
    intent.status === "PENDING" &&
    intent.expiresAt &&
    intent.expiresAt.getTime() < now.getTime() &&
    intent.method === "stk_push" &&
    intent.checkoutRequestId
  ) {
    const [expired] = await db
      .update(paymentIntents)
      .set({
        status: "EXPIRED",
        resultDesc: "STK Push expired without confirmation. Pay manually to the Till using the same reference.",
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

/** Manual settlement of an unmatched transaction (admin queue action). */
export async function manualMatchTransaction(args: {
  transactionId: string;
  invoiceId: string;
  actorName: string;
  note?: string;
}): Promise<{ transaction: MpesaTransactionRow; invoice: AgencyInvoiceRow }> {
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
    const now = new Date();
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
          phone: toWhatsAppMsisdn(transaction.phone) || transaction.phone,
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
        reconciledByName: args.actorName.slice(0, 160),
        reconciledAt: now,
        notes: (args.note ?? "").trim().slice(0, 500),
        updatedAt: now,
      })
      .where(eq(mpesaTransactions.id, transaction.id))
      .returning();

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
      .where(eq(agencyInvoices.id, invoice.id))
      .returning();

    await activatePlanWithinTx(tx, invoice, now);
    return { transaction: updatedTx, invoice: updatedInvoice };
  });

  await writeAuditLog({
    agencyId: outcome.invoice.agencyId,
    actorRole: "admin",
    actorName: args.actorName,
    action: "platform_billing.manual_match",
    entityType: "mpesa_transaction",
    entityId: args.transactionId,
    summary: `Manually matched ${outcome.transaction.mpesaReceiptNumber} (${formatKES(outcome.transaction.amount)}) to invoice ${outcome.invoice.reference}.`,
    metadata: { invoiceId: outcome.invoice.id, receiptNumber: outcome.invoice.receiptNumber },
  });
  return outcome;
}

/** Parks an unmatched transaction as IGNORED (not platform income). */
export async function ignoreTransaction(args: {
  transactionId: string;
  actorName: string;
  note?: string;
}): Promise<MpesaTransactionRow> {
  const [existing] = await db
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
  const now = new Date();
  const [updated] = await db
    .update(mpesaTransactions)
    .set({
      matchStatus: "IGNORED",
      reconciledByName: args.actorName.slice(0, 160),
      reconciledAt: now,
      notes: (args.note ?? "").trim().slice(0, 500),
      updatedAt: now,
    })
    .where(eq(mpesaTransactions.id, args.transactionId))
    .returning();
  await writeAuditLog({
    agencyId: existing.agencyId ?? "",
    actorRole: "admin",
    actorName: args.actorName,
    action: "platform_billing.transaction_ignored",
    entityType: "mpesa_transaction",
    entityId: args.transactionId,
    summary: `Marked ${existing.mpesaReceiptNumber} (${formatKES(existing.amount)}) as ignored — not platform billing income.`,
  });
  return updated;
}
