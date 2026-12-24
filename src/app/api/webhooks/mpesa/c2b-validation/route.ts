import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { updateCallbackLog } from "@/lib/platform-billing";
import { prepareC2bValidationWebhook } from "@/lib/platform-billing-webhook";
import { clientIpFromRequest } from "@/lib/rate-limit";
import { webhookRateLimit } from "@/lib/platform-billing-rate-limit";
import { maskPii } from "@/lib/platform-billing-security";

export const dynamic = "force-dynamic";

/**
 * POST /api/webhooks/mpesa/c2b-validation — Daraja asks before accepting a
 * customer-to-business payment into Till 9597373 (Beavon Atambo).
 *
 * Hardened pipeline: HTTPS + token/allowlist + strict C2B schema + Till
 * shortcode check, with raw-body logging of accepted and rejected requests.
 * Validation carries no money yet, so NO transaction is created here — the
 * confirmation endpoint is the only place money is recorded. Answering quickly
 * with acceptance keeps the customer prompt smooth; the audit row preserves
 * the enquiry either way.
 */
export async function GET() {
  return Response.json({
    ok: true,
    endpoint: "Platform billing M-Pesa C2B validation (Till 9597373)",
  });
}

export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const limited = webhookRateLimit(ip, "c2b-validation");
  if (limited) return limited;

  const prepared = await prepareC2bValidationWebhook(request);
  if (prepared.rejected) return prepared.response;

  try {
    await withDatabaseReady(() => updateCallbackLog(prepared.callbackId, { processed: true }));
    return Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
  } catch (error) {
    console.error(
      "[POST /api/webhooks/mpesa/c2b-validation] Error:",
      maskPii(error instanceof Error ? error.message : String(error))
    );
    // A failed bookkeeping update must not block the customer's payment at the prompt.
    return Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
  }
}
