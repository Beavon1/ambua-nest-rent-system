import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext } from "@/lib/rbac";
import { reallocatePayment } from "@/lib/payment-adjustments";
import { requireLedgerAdmin, requirePaymentInScope } from "@/lib/payment-route-guard";
import { sanitizePlainLine } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const allocationsSchema = z.object({
  allocations: z
    .array(
      z.object({
        category: z.enum(["rent", "deposit", "water", "other"]),
        amount: z.coerce.number().positive("Every allocation must be greater than 0."),
        billingPeriod: z
          .string()
          .trim()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose a billing month for every allocation."),
      })
    )
    .min(1, "Add at least one allocation.")
    .max(12, "A payment can be split into at most 12 allocations."),
  reason: z.string().trim().min(5, "Give a short reason for the audit trail.").max(300),
});

/**
 * PUT /api/payments/[id]/allocations — replace what a payment was for.
 *
 * One allocation changes its category / billing month; two or more split it.
 * All lines keep the same transaction reference and must add up to the original
 * amount exactly.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request, body);
    const denied = await requireLedgerAdmin(actor, "edit or split payments");
    if (denied) return denied;

    const parsed = allocationsSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message, code: "INVALID_INPUT" },
        { status: 400 }
      );
    }
    const scopeErr = await requirePaymentInScope(actor, id, "edit this payment");
    if (scopeErr) return scopeErr;

    const result = await reallocatePayment({
      agencyId: actor.agencyId,
      paymentId: id,
      lines: parsed.data.allocations,
      reason: sanitizePlainLine(parsed.data.reason, 300),
      actor,
    });
    if (!result.ok) {
      return Response.json(
        { error: result.error, code: result.code },
        { status: result.status }
      );
    }
    return Response.json({ ok: true, paymentIds: result.paymentIds, total: result.total });
  });
}
