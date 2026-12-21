import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { issueReceiptVerification, resolveReceiptVerification } from "@/lib/receipt-verification";
import {
  checkFailureRateLimit,
  checkRateLimit,
  clientIpFromRequest,
  rateLimitResponse,
  recordRateLimitFailure,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const issueSchema = z.object({
  paymentId: z.string().trim().min(1, "Choose the receipt"),
  expiresInDays: z.coerce.number().int().min(1).max(3650).optional().default(180),
});

function baseUrl(request: NextRequest): string {
  const configured = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  const proto = request.headers.get("x-forwarded-proto") ?? "https";
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
  return host ? `${proto}://${host}` : "";
}

/**
 * POST /api/receipt-verify — mint a scoped, revocable verification link for one
 * receipt (admin, own agency, own plot scope).
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["admin"], "issue receipt verification links");
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = issueSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid verification request" },
        { status: 400 }
      );
    }

    const result = await issueReceiptVerification({
      agencyId: actor.agencyId,
      paymentId: parsed.data.paymentId,
      issuedBy: actor.actorName || "Admin",
      expiresInDays: parsed.data.expiresInDays,
      ip: request.headers.get("x-forwarded-for") ?? "",
    });

    if (!result.ok) {
      return Response.json({ error: result.error }, { status: 404 });
    }

    return Response.json(
      {
        ok: true,
        token: result.token,
        verifyUrl: `${baseUrl(request)}${result.path}`,
        expiresAt: result.expiresAt,
      },
      { status: 201 }
    );
  });
}

/**
 * GET /api/receipt-verify?token=… — resolve a verification token (public).
 * Returns only that single receipt; no plot, statement or other unit is reachable.
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const ip = clientIpFromRequest(request);
    const failGate = checkFailureRateLimit({
      key: "receipt-verify",
      identity: ip,
      limit: 10,
      windowMs: 15 * 60 * 1000,
    });
    if (!failGate.ok) return rateLimitResponse(failGate.retryAfterMs);
    const reqGate = checkRateLimit({
      key: "receipt-verify-req",
      identity: ip,
      limit: 60,
      windowMs: 60 * 1000,
    });
    if (!reqGate.ok) return rateLimitResponse(reqGate.retryAfterMs);

    const token = new URL(request.url).searchParams.get("token") ?? "";
    const resolved = await resolveReceiptVerification(token);
    if (!resolved.ok) {
      recordRateLimitFailure({
        key: "receipt-verify",
        identity: ip,
        windowMs: 15 * 60 * 1000,
      });
      return Response.json(
        { valid: false, error: resolved.error, code: resolved.code },
        { status: resolved.code === "NOT_FOUND" ? 404 : 410, headers: { "Cache-Control": "no-store" } }
      );
    }
    return Response.json(
      { valid: true, receipt: resolved.receipt, views: resolved.views, expiresAt: resolved.expiresAt },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
