import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolvePrimaryAgencyId } from "@/lib/rbac";
import {
  ingestMpesaConfirmation,
  resolveAgencyForCallback,
  parseReasons,
} from "@/lib/mpesa-reconcile";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import { applyStkCallback } from "@/lib/mpesa-stk";

export const dynamic = "force-dynamic";

/**
 * M-Pesa (Daraja) confirmation endpoint.
 *
 * Accepts the three shapes Safaricom actually sends:
 *   1. STK Push callback  — { Body: { stkCallback: { CallbackMetadata: … } } }
 *   2. C2B confirmation   — { TransID, TransAmount, MSISDN, BillRefNumber … }
 *   3. A normalised body  — { mpesaReceiptNumber, amount, senderPhone, accountReference }
 *
 * Every confirmation is recorded once in `mpesa_ingestion_events`; a retried
 * callback returns 200 with `duplicate: true` and never credits the unit twice.
 * Confident matches are posted to the ledger automatically — ambiguous, unknown
 * or phone-less matches go to the Needs Review queue instead.
 */

interface StkCallbackItem {
  Name?: string;
  Value?: string | number;
}

interface MpesaCallbackBody {
  // STK Push
  Body?: {
    stkCallback?: {
      MerchantRequestID?: string;
      CheckoutRequestID?: string;
      ResultCode?: number | string;
      ResultDesc?: string;
      CallbackMetadata?: { Item?: StkCallbackItem[] };
    };
  };
  // C2B confirmation / validation
  TransID?: string;
  TransTime?: string;
  TransAmount?: string | number;
  BusinessShortCode?: string;
  BillRefNumber?: string;
  MSISDN?: string;
  FirstName?: string;
  MiddleName?: string;
  LastName?: string;
  // Normalised short form
  mpesaReceiptNumber?: string;
  amount?: string | number;
  senderPhone?: string;
  senderName?: string;
  accountReference?: string;
  shortcode?: string;
  rawMessage?: string;
}

function isoFromDarajaTimestamp(value: string | number | undefined): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  // C2B: 20260403101500
  if (/^\d{14}$/.test(raw)) {
    return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  }
  // STK: epoch millis
  if (/^\d{13}$/.test(raw)) {
    const date = new Date(Number(raw));
    return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
  }
  // ISO date already
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  return "";
}

function readStkItems(body: MpesaCallbackBody): Record<string, string> {
  const items = body.Body?.stkCallback?.CallbackMetadata?.Item ?? [];
  const map: Record<string, string> = {};
  for (const item of items) {
    if (!item?.Name) continue;
    map[item.Name] = String(item.Value ?? "");
  }
  return map;
}

function authorizedCallback(request: NextRequest): boolean {
  const configured = process.env.MPESA_CALLBACK_TOKEN?.trim() ?? "";
  if (!configured) return true; // Safaricom does not sign C2B callbacks
  const provided =
    request.nextUrl.searchParams.get("token") ??
    request.headers.get("x-ambua-callback-token") ??
    "";
  return provided === configured;
}

export async function GET() {
  return Response.json({
    ok: true,
    endpoint: "M-Pesa confirmation callback",
    accepts: ["stk_push", "c2b_confirmation", "normalised"],
  });
}

export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);

  const limit = checkRateLimit({
    key: "mpesa-callback",
    identity: ip,
    limit: 120,
    windowMs: 60 * 1000,
  });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

  if (!authorizedCallback(request)) {
    return Response.json(
      { ok: false, error: "Invalid callback token" },
      { status: 401 }
    );
  }

  try {
    const body = (await request.json().catch(() => ({}))) as MpesaCallbackBody;
    const stk = body.Body?.stkCallback;
    const stkItems = readStkItems(body);

    // A non-zero STK ResultCode means the customer cancelled or the prompt
    // failed — acknowledge it, but never treat it as money received. Close the
    // matching `stk_push_requests` row so Settings → Payments does not sit on a
    // prompt that will never be paid.
    if (stk && Number(stk.ResultCode ?? 0) !== 0) {
      const closed = await applyStkCallback({
        checkoutRequestId: stk.CheckoutRequestID ?? "",
        merchantRequestId: stk.MerchantRequestID ?? "",
        resultCode: Number(stk.ResultCode ?? 0),
        resultDesc: stk.ResultDesc ?? "",
      }).catch(() => null);
      return Response.json({
        ok: true,
        ignored: true,
        reason: stk.ResultDesc || `STK result code ${stk.ResultCode}`,
        stkRequestId: closed?.requestId ?? "",
        stkStatus: closed?.status ?? "",
      });
    }

    const receipt = (
      body.mpesaReceiptNumber ||
      body.TransID ||
      stkItems.MpesaReceiptNumber ||
      ""
    ).trim();

    const amountRaw =
      body.amount ?? body.TransAmount ?? stkItems.Amount ?? 0;
    const amount = Number(String(amountRaw).replace(/,/g, "")) || 0;

    const senderPhone = (
      body.senderPhone ||
      body.MSISDN ||
      stkItems.PhoneNumber ||
      ""
    ).trim();

    const senderName =
      body.senderName ||
      [body.FirstName, body.MiddleName, body.LastName]
        .filter(Boolean)
        .join(" ")
        .trim();

    const accountReference = (
      body.accountReference ||
      body.BillRefNumber ||
      ""
    ).trim();

    const paymentDate =
      isoFromDarajaTimestamp(body.TransTime) ||
      isoFromDarajaTimestamp(stkItems.TransactionDate) ||
      new Date().toISOString().slice(0, 10);

    const rawMessage =
      (body.rawMessage || "").trim() ||
      `${receipt || "MPESA"} Confirmed. Ksh${amount.toFixed(2)} received from ${
        senderName || "CUSTOMER"
      }${senderPhone ? ` ${senderPhone}` : ""} on ${paymentDate}${
        accountReference ? ` Account ${accountReference}` : ""
      }.`;

    const fallbackAgencyId = await withDatabaseReady(() => resolvePrimaryAgencyId());
    const shortcode = body.shortcode || body.BusinessShortCode || "";
    const agencyId = await withDatabaseReady(() =>
      resolveAgencyForCallback(shortcode, fallbackAgencyId)
    );

    if (!receipt && amount <= 0) {
      return Response.json(
        { ok: false, error: "Callback carried neither a receipt number nor an amount" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(() =>
      ingestMpesaConfirmation({
        agencyId,
        source: "callback",
        rawMessage,
        mpesaReceiptNumber: receipt,
        amount,
        senderPhone,
        senderName,
        accountReference,
        paymentDate,
        billingPeriod: paymentDate.slice(0, 7),
        autoPost: true,
        actor: null,
        actorName: "M-Pesa callback",
      })
    );

    if (result.duplicate) {
      // Safaricom retries aggressively; a duplicate is a success for them.
      return Response.json({
        ok: true,
        duplicate: true,
        eventId: result.event.id,
        status: result.event.status,
        paymentId: result.event.paymentId || null,
      });
    }

    return Response.json({
      ok: true,
      duplicate: false,
      eventId: result.event.id,
      status: result.event.status,
      paymentId: result.event.paymentId || null,
      autoPosted: result.event.status === "matched",
      needsReview: result.event.status === "needs_review",
      reasons: parseReasons(result.event.reviewReasons),
    });
  } catch (error) {
    console.error("[POST /api/mpesa/webhook] Error:", error);
    // 500 tells Safaricom to retry — safe, because ingestion is idempotent.
    return Response.json(
      { ok: false, error: "Failed to record M-Pesa confirmation" },
      { status: 500 }
    );
  }
}
