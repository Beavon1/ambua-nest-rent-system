import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { parseC2bBody } from "@/lib/platform-billing-core";
import { logMpesaCallback, updateCallbackLog, verifyPlatformCallback } from "@/lib/platform-billing";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * POST /api/webhooks/mpesa/c2b-validation — Daraja asks before accepting a
 * customer-to-business payment into Till 9597373.
 *
 * Policy: accept (ResultCode 0) and log. Validation carries no money yet,
 * so NO transaction is created here — the confirmation endpoint is the only
 * place money is recorded. Answering quickly with acceptance keeps the
 * customer prompt smooth; the audit row preserves the enquiry either way.
 */
export async function GET() {
  return Response.json({
    ok: true,
    endpoint: "Platform billing M-Pesa C2B validation (Till 9597373)",
  });
}

export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const limit = checkRateLimit({
    key: "platform-c2b-validation",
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

  try {
    const body = (await request.json().catch(() => ({}))) as unknown;
    const parsed = parseC2bBody(body);
    const logged = await withDatabaseReady(() =>
      logMpesaCallback({
        kind: "c2b_validation",
        tokenValid: guard.tokenValid,
        ipHash: guard.ipHash,
        rawPayload: JSON.stringify(body ?? {}),
        mpesaReceiptNumber: parsed.transId,
        billRefNumber: parsed.billRefNumber,
        phone: parsed.phone,
        amount: parsed.amount,
        businessShortCode: parsed.businessShortCode,
      })
    );
    await updateCallbackLog(logged.id, { processed: true });
    return Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
  } catch (error) {
    console.error("[POST /api/webhooks/mpesa/c2b-validation] Error:", error);
    // A failed log must not block the customer's payment at the prompt.
    return Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
  }
}
