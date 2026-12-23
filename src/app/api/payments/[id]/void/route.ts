import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext } from "@/lib/rbac";
import { voidPayment } from "@/lib/payment-adjustments";
import { requireLedgerAdmin, requirePaymentInScope } from "@/lib/payment-route-guard";
import { sanitizePlainLine } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const voidSchema = z.object({
  reason: z.string().trim().min(5, "Give a short reason for the audit trail.").max(400),
});

/**
 * POST /api/payments/[id]/void — void a duplicate or mistaken payment.
 *
 * The row (and every line of its split, if any) stays on file with the staff
 * member, time and reason, and drops out of every balance and total.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request, body);
    const denied = await requireLedgerAdmin(actor, "void payments");
    if (denied) return denied;

    const parsed = voidSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message, code: "REASON_REQUIRED" },
        { status: 400 }
      );
    }
    const scopeErr = await requirePaymentInScope(actor, id, "void this payment");
    if (scopeErr) return scopeErr;

    const result = await voidPayment({
      agencyId: actor.agencyId,
      paymentId: id,
      reason: sanitizePlainLine(parsed.data.reason, 400),
      actor,
    });
    if (!result.ok) {
      return Response.json(
        { error: result.error, code: result.code },
        { status: result.status }
      );
    }
    return Response.json({ ok: true, voidedIds: result.voidedIds, total: result.total });
  });
}
