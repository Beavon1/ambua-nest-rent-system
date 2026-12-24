import { after, NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { applyPlatformStkCallback, updateCallbackLog } from "@/lib/platform-billing";
import { prepareStkWebhook } from "@/lib/platform-billing-webhook";
import { maskPii } from "@/lib/platform-billing-security";
import { webhookRateLimit } from "@/lib/platform-billing-rate-limit";
import { clientIpFromRequest } from "@/lib/rate-limit";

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
  const limited = webhookRateLimit(ip, "stk-callback");
  if (limited) return limited;

  const prepared = await prepareStkWebhook(request);
  if (prepared.rejected) return prepared.response;

  const { parsed, rawBody, callbackId } = prepared;
  // Fast 200 ACK: Daraja times out slow callbacks and retries them. Settlement
  // runs asynchronously after the response, still in ONE idempotent DB
  // transaction guarded by the unique M-Pesa receipt and FOR UPDATE row locks.
  after(async () => {
    try {
      await withDatabaseReady(() =>
        applyPlatformStkCallback({ parsed, rawPayload: rawBody, callbackLogId: callbackId })
      );
    } catch (error) {
      console.error(
        "[POST /api/webhooks/mpesa/stk-callback] Settlement error:",
        maskPii(error instanceof Error ? error.message : String(error))
      );
      await updateCallbackLog(callbackId, {
        processed: false,
        error: maskPii(error instanceof Error ? error.message : "Processing failed"),
      }).catch(() => undefined);
    }
  });

  return Response.json(
    {
      ok: true,
      accepted: true,
      message: "Callback acknowledged; settlement is being processed asynchronously.",
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
