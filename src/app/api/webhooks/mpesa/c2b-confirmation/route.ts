import { after, NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { applyC2bConfirmation, updateCallbackLog } from "@/lib/platform-billing";
import { prepareC2bConfirmationWebhook } from "@/lib/platform-billing-webhook";
import { maskPii } from "@/lib/platform-billing-security";
import { webhookRateLimit } from "@/lib/platform-billing-rate-limit";
import { clientIpFromRequest } from "@/lib/rate-limit";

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
  const limited = webhookRateLimit(ip, "c2b-confirmation");
  if (limited) return limited;

  const prepared = await prepareC2bConfirmationWebhook(request);
  if (prepared.rejected) return prepared.response;

  const { parsed, rawBody, callbackId } = prepared;
  // Fast 200 ACK for Daraja; idempotent settlement runs after the response.
  after(async () => {
    try {
      await withDatabaseReady(() =>
        applyC2bConfirmation({ parsed, rawPayload: rawBody, callbackLogId: callbackId })
      );
    } catch (error) {
      console.error(
        "[POST /api/webhooks/mpesa/c2b-confirmation] Settlement error:",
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
      ResultCode: 0,
      ResultDesc: "Confirmation received successfully",
      ok: true,
      accepted: true,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
