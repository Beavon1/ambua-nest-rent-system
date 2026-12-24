import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { parseStkCallbackBody } from "@/lib/platform-billing-core";
import {
  applyPlatformStkCallback,
  logMpesaCallback,
  updateCallbackLog,
  verifyPlatformCallback,
} from "@/lib/platform-billing";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * POST /api/webhooks/mpesa/stk-callback — Daraja result for a platform
 * billing STK Push (Till 9597373).
 *
 * Guard: optional IP allowlist + `MPESA_CALLBACK_TOKEN` secret (`?token=` on
 * the registered CallBackURL or `x-ambua-callback-token`), timing-safe
 * compared. The raw payload is logged to `mpesa_callbacks` BEFORE anything
 * is acted on; settlement itself is one transaction keyed by the strictly
 * unique M-Pesa receipt, so Safaricom retries are harmless no-ops.
 *
 * Answers 200 for understood outcomes (including unknown checkout ids and
 * duplicates) so Safaricom stops retrying; 500 only on processing failure.
 */
export async function GET() {
  return Response.json({
    ok: true,
    endpoint: "Platform billing M-Pesa STK callback (Till 9597373)",
    accepts: ["stk_push"],
  });
}

export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const limit = checkRateLimit({
    key: "platform-stk-callback",
    identity: ip,
    limit: 120,
    windowMs: 60 * 1000,
  });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

  const guard = verifyPlatformCallback(request);
  if (!guard.ok) {
    return Response.json(
      { ok: false, error: guard.error, code: "UNAUTHORIZED_CALLBACK" },
      { status: guard.status }
    );
  }

  let callbackId = "";
  try {
    const body = (await request.json().catch(() => ({}))) as unknown;
    const rawPayload = JSON.stringify(body ?? {});
    const parsed = parseStkCallbackBody(body);

    const logged = await withDatabaseReady(() =>
      logMpesaCallback({
        kind: "stk_callback",
        tokenValid: guard.tokenValid,
        ipHash: guard.ipHash,
        rawPayload,
        checkoutRequestId: parsed.checkoutRequestId,
        merchantRequestId: parsed.merchantRequestId,
        mpesaReceiptNumber: parsed.mpesaReceiptNumber,
        phone: parsed.phone,
        amount: parsed.amount,
        resultCode: parsed.resultCode,
        resultDesc: parsed.resultDesc,
      })
    );
    callbackId = logged.id;

    const result = await withDatabaseReady(() =>
      applyPlatformStkCallback({ parsed, rawPayload, callbackLogId: callbackId })
    );

    return Response.json({
      ok: true,
      matched: result.matched,
      status: result.status ?? "",
      intentId: result.intentId ?? "",
      invoiceId: result.invoiceId ?? "",
      transactionId: result.transactionId ?? "",
      duplicate: Boolean(result.duplicate),
      settled: Boolean(result.settled),
    });
  } catch (error) {
    console.error("[POST /api/webhooks/mpesa/stk-callback] Error:", error);
    if (callbackId) {
      await updateCallbackLog(callbackId, {
        processed: false,
        error: error instanceof Error ? error.message : "Processing failed",
      }).catch(() => undefined);
    }
    // 500 → Safaricom retries; settlement is idempotent by receipt number.
    return Response.json(
      { ok: false, error: "Temporary failure processing the STK callback" },
      { status: 500 }
    );
  }
}
