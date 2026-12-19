import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { applyStkCallback } from "@/lib/mpesa-stk";
import {
  checkRateLimit,
  clientIpFromRequest,
  rateLimitResponse,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

interface StkCallbackBody {
  Body?: {
    stkCallback?: {
      MerchantRequestID?: string;
      CheckoutRequestID?: string;
      ResultCode?: number | string;
      ResultDesc?: string;
      CallbackMetadata?: { Item?: Array<{ Name?: string; Value?: string | number }> };
    };
  };
}

function callbackAuthorized(request: NextRequest): boolean {
  const configured = process.env.MPESA_CALLBACK_TOKEN?.trim() ?? "";
  if (!configured) return true; // Safaricom does not sign callbacks
  const provided =
    request.nextUrl.searchParams.get("token") ??
    request.headers.get("x-ambua-callback-token") ??
    "";
  return provided === configured;
}

/**
 * Lipa Na M-Pesa Online callback.
 *
 * Safaricom posts the STK result here (the URL is `CallBackURL` on the request).
 * A paid result is ingested through the normal idempotent M-Pesa pipeline, so the
 * ledger row, receipt and STK request stay linked; anything else just moves the
 * request to `cancelled` / `timeout` / `failed`.
 *
 * Always answers 200 once the payload is understood — a 5xx makes Safaricom
 * retry, and a `pending` retry loop helps nobody.
 */
export async function GET() {
  return Response.json({
    ok: true,
    endpoint: "M-Pesa STK Push callback",
    statuses: ["paid", "cancelled", "timeout", "failed"],
  });
}

export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const limit = checkRateLimit({
    key: "mpesa-stk-callback",
    identity: ip,
    limit: 120,
    windowMs: 60 * 1000,
  });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

  if (!callbackAuthorized(request)) {
    return Response.json({ ok: false, error: "Invalid callback token" }, { status: 401 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as StkCallbackBody;
    const callback = body.Body?.stkCallback;
    if (!callback) {
      return Response.json({ ok: false, error: "Not an STK callback" }, { status: 400 });
    }

    const items = callback.CallbackMetadata?.Item ?? [];
    const read = (name: string) =>
      String(items.find((item) => item.Name === name)?.Value ?? "").trim();

    const result = await withDatabaseReady(() =>
      applyStkCallback({
        merchantRequestId: callback.MerchantRequestID ?? "",
        checkoutRequestId: callback.CheckoutRequestID ?? "",
        resultCode: callback.ResultCode,
        resultDesc: callback.ResultDesc ?? "",
        mpesaReceiptNumber: read("MpesaReceiptNumber"),
        amount: Number(read("Amount")) || 0,
        phone: read("PhoneNumber"),
      })
    );

    return Response.json({
      ok: true,
      matched: result.matched,
      status: result.status ?? "",
      requestId: result.requestId ?? "",
      paymentId: result.paymentId ?? "",
      duplicate: Boolean(result.duplicate),
    });
  } catch (error) {
    console.error("[POST /api/mpesa/stk-callback] Error:", error);
    // 500 tells Safaricom to retry — safe, because the callback is idempotent.
    return Response.json(
      { ok: false, error: "Temporary failure processing the STK callback" },
      { status: 500 }
    );
  }
}
