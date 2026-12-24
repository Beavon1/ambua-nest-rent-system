import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { applyC2bConfirmation, updateCallbackLog } from "@/lib/platform-billing";
import { prepareC2bConfirmationWebhook } from "@/lib/platform-billing-webhook";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * POST /api/webhooks/mpesa/c2b-confirmation — Daraja confirms money landed
 * in Till 9597373 (Beavon Atambo) from a manual Till payment.
 *
 * Hardened pipeline: raw-body + HTTPS + token/allowlist + strict C2B schema
 * + Till check, logged to `mpesa_callbacks` on both accepted and rejected
 * paths. `applyC2bConfirmation` then records the receipt (strictly unique,
 * inside one DB transaction — retries never double-credit) and auto-matches
 * by BillRefNumber or unique phone+exact-amount agency invoice. Unmatched
 * money waits for the platform-owner reconciliation queue at /super-admin.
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

  const prepared = await prepareC2bConfirmationWebhook(request);
  if (prepared.rejected) return prepared.response;

  const { parsed, rawBody, callbackId } = prepared;
  try {
    const result = await withDatabaseReady(() =>
      applyC2bConfirmation({ parsed, rawPayload: rawBody, callbackLogId: callbackId })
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
    await updateCallbackLog(callbackId, {
      processed: false,
      error: error instanceof Error ? error.message : "Processing failed",
    }).catch(() => undefined);
    // 500 → Safaricom retries; recording is idempotent by receipt number.
    return Response.json(
      { ResultCode: 1, ResultDesc: "Temporary failure — please retry" },
      { status: 500 }
    );
  }
}
