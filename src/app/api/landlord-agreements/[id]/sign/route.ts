import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { signLandlordAgreement } from "@/lib/landlord-agreements";
import {
  checkFailureRateLimit,
  checkRateLimit,
  clientIpFromRequest,
  rateLimitResponse,
  recordRateLimitFailure,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const signSchema = z.object({
  token: z.string().trim().min(10, "Missing signing token").max(200),
  signerName: z.string().trim().min(3, "Enter your full name").max(120),
  signerPhone: z.string().trim().min(9, "Enter your phone number").max(30),
  signatureData: z.string().trim().min(1, "Sign the agreement").max(200_000),
  signatureMethod: z.enum(["typed", "drawn"]).optional().default("typed"),
});

/**
 * POST /api/landlord-agreements/[id]/sign
 *
 * Public (scoped-token) e-signature endpoint: the token in the body is the
 * authority, `[id]` is used for logging only. Signing burns the token and
 * records the immutable document hash.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ip = clientIpFromRequest(request);
  const failGate = checkFailureRateLimit({
    key: "landlord-agreement-sign",
    identity: ip,
    limit: 10,
    windowMs: 15 * 60 * 1000,
  });
  if (!failGate.ok) return rateLimitResponse(failGate.retryAfterMs);
  const reqGate = checkRateLimit({
    key: "landlord-agreement-sign-req",
    identity: ip,
    limit: 30,
    windowMs: 5 * 60 * 1000,
  });
  if (!reqGate.ok) return rateLimitResponse(reqGate.retryAfterMs);

  const { id } = await params;
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const parsed = signSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid signature payload" },
        { status: 400 }
      );
    }
    if (id && id !== "sign" && !parsed.data.token) {
      return Response.json({ error: "Missing signing token." }, { status: 400 });
    }

    const result = await signLandlordAgreement({
      token: parsed.data.token,
      signerName: parsed.data.signerName,
      signerPhone: parsed.data.signerPhone,
      signatureData: parsed.data.signatureData,
      signatureMethod: parsed.data.signatureMethod,
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    if (!result.ok) {
      if (result.code === "NOT_FOUND") {
        recordRateLimitFailure({
          key: "landlord-agreement-sign",
          identity: ip,
          windowMs: 15 * 60 * 1000,
        });
      }
      const status =
        result.code === "NOT_FOUND" ? 404 : result.code === "ALREADY_SIGNED" ? 409 : 400;
      return Response.json({ error: result.error, code: result.code }, { status });
    }

    return Response.json({
      ok: true,
      agreementId: result.agreementId,
      documentHash: result.documentHash,
      signedAt: result.signedAt,
      message:
        "Signed. Ambua Nest Realty and you can both download the stamped A4 copy.",
    });
  });
}
