import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { parseC2bBody } from "@/lib/platform-billing-core";
import {
  applyC2bConfirmation,
  logMpesaCallback,
  updateCallbackLog,
  verifyPlatformCallback,
} from "@/lib/platform-billing";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * POST /api/webhooks/mpesa/c2b-confirmation — Daraja confirms money landed
 * in Till 9597373 from a manual Till payment.
 *
 * The raw payload is logged first; then `applyC2bConfirmation` records the
 * receipt (strictly unique — retries never double-credit) and auto-matches
 * by BillRefNumber (= payment reference, then invoice reference), finally by
 * a unique phone+exact-amount agency invoice. Anything unmatched is kept
 * for the platform-owner reconciliation queue at /super-admin.
 */
export async function GET() {
  return Response.json({
    ok: true,
    endpoint: "Platform billing M-Pesa C2B confirmation (Till 9597373)",
  });
}

export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const limit = checkRateLimit({
    key: "platform-c2b-confirmation",
    identity: ip,
    limit: 120,
    windowMs: 60 * 1000,
  });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

  const guard = verifyPlatformCallback(request);
  if (!guard.ok) {
    return Response.json(
      { ResultCode: 1, ResultDesc: "Unauthorized" },
      { status: guard.status }
    );
  }

  let callbackId = "";
  try {
    const body = (await request.json().catch(() => ({}))) as unknown;
    const rawPayload = JSON.stringify(body ?? {});
    const parsed = parseC2bBody(body);

    const logged = await withDatabaseReady(() =>
      logMpesaCallback({
        kind: "c2b_confirmation",
        tokenValid: guard.tokenValid,
        ipHash: guard.ipHash,
        rawPayload,
        mpesaReceiptNumber: parsed.transId,
        billRefNumber: parsed.billRefNumber,
        phone: parsed.phone,
        amount: parsed.amount,
        businessShortCode: parsed.businessShortCode,
      })
    );
    callbackId = logged.id;

    const result = await withDatabaseReady(() =>
      applyC2bConfirmation({ parsed, rawPayload, callbackLogId: callbackId })
    );

    return Response.json({
      ResultCode: 0,
      ResultDesc: "Confirmation received successfully",
      ok: true,
      duplicate: result.duplicate,
      settled: result.settled,
      matchStatus: result.matchStatus,
      matchReason: result.matchReason,
      transactionId: result.transactionId ?? "",
    });
  } catch (error) {
    console.error("[POST /api/webhooks/mpesa/c2b-confirmation] Error:", error);
    if (callbackId) {
      await updateCallbackLog(callbackId, {
        processed: false,
        error: error instanceof Error ? error.message : "Processing failed",
      }).catch(() => undefined);
    }
    // 500 → Safaricom retries; recording is idempotent by receipt number.
    return Response.json(
      { ResultCode: 1, ResultDesc: "Temporary failure — please retry" },
      { status: 500 }
    );
  }
}
