import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { applyPlatformStkCallback, updateCallbackLog } from "@/lib/platform-billing";
import { prepareStkWebhook } from "@/lib/platform-billing-webhook";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * POST /api/webhooks/mpesa/stk-callback — Daraja result for a platform
 * billing STK Push (Till 9597373, Beavon Atambo).
 *
 * Hardened pipeline (`prepareStkWebhook`): raw-body SHA-256 + HTTPS check +
 * optional IP allowlist + optional timing-safe shared secret + strict zod
 * schema & success-metadata invariants. Every request (including rejected
 * spoofs/malformed payloads) is logged into `mpesa_callbacks` with
 * `rejected` / `verification_status` before any settlement is considered.
 * Settlement itself is one atomic DB transaction keyed on the strictly unique
 * `mpesa_receipt_number`, so Safaricom retries are harmless no-ops.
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

  const prepared = await prepareStkWebhook(request);
  if (prepared.rejected) return prepared.response;

  const { parsed, rawBody, callbackId } = prepared;
  try {
    const result = await withDatabaseReady(() =>
      applyPlatformStkCallback({ parsed, rawPayload: rawBody, callbackLogId: callbackId })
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
    await updateCallbackLog(callbackId, {
      processed: false,
      error: error instanceof Error ? error.message : "Processing failed",
    }).catch(() => undefined);
    // 500 → Safaricom retries; settlement is idempotent by receipt number.
    return Response.json(
      { ok: false, error: "Temporary failure processing the STK callback" },
      { status: 500 }
    );
  }
}
