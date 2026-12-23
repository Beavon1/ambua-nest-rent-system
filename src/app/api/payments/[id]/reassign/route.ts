import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { plots, tenants } from "@/db/schema";
import { assertPlotScope, resolveActorContext } from "@/lib/rbac";
import { reassignPayment, sendCorrectionNote } from "@/lib/payment-reassign";
import { requireLedgerAdmin, requirePaymentInScope } from "@/lib/payment-route-guard";
import { sanitizePlainLine } from "@/lib/sanitize";
import { dispatchWhatsAppReceipt } from "@/lib/whatsapp-receipt";

export const dynamic = "force-dynamic";

const reassignSchema = z.object({
  fromTenantId: z.string().trim().min(1).max(120),
  toTenantId: z.string().trim().min(1, "Choose the correct unit.").max(120),
  reason: z.string().trim().min(5, "Give a short reason for the audit trail.").max(300),
  /** WhatsApp the first tenant that the payment came off their account. */
  notifyOriginal: z.boolean().optional().default(false),
  /** WhatsApp the receipt to the tenant the payment now belongs to. */
  sendReceipt: z.boolean().optional().default(false),
});

/**
 * POST /api/payments/[id]/reassign — move a misposted payment to another unit.
 *
 * Agency admins only (owner / office manager), and both plots must be ones they
 * may work on. The transaction code and row stay the same.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request, body);
    const denied = await requireLedgerAdmin(actor, "move payments between units");
    if (denied) return denied;

    const parsed = reassignSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message, code: "INVALID_INPUT" },
        { status: 400 }
      );
    }
    const scopeErr = await requirePaymentInScope(actor, id, "move this payment");
    if (scopeErr) return scopeErr;
    const [target] = await db
      .select({ plot: plots })
      .from(tenants)
      .innerJoin(plots, eq(plots.id, tenants.plotId))
      .where(and(eq(tenants.id, parsed.data.toTenantId), eq(tenants.agencyId, actor.agencyId)))
      .limit(1);
    if (!target) {
      return Response.json(
        { error: "The unit to move this payment to was not found.", code: "UNIT_NOT_FOUND" },
        { status: 404 }
      );
    }
    const targetErr = assertPlotScope(actor, target.plot, "move a payment to this plot");
    if (targetErr) return targetErr;

    const result = await reassignPayment({
      agencyId: actor.agencyId,
      paymentId: id,
      fromTenantId: parsed.data.fromTenantId,
      toTenantId: parsed.data.toTenantId,
      reason: sanitizePlainLine(parsed.data.reason, 300),
      actor,
    });
    if (!result.ok) {
      return Response.json({ error: result.error, code: result.code }, { status: result.status });
    }

    // The move is saved; a message that fails to send is reported, not thrown.
    const failed = (error: unknown) => ({
      outcome: "failed" as const,
      error: error instanceof Error ? error.message : "WhatsApp message failed.",
      waLink: "",
    });
    const correction = parsed.data.notifyOriginal
      ? await sendCorrectionNote({
          agencyId: actor.agencyId,
          paymentId: id,
          from: result.from,
          total: result.total,
        }).catch(failed)
      : null;
    const receipt = parsed.data.sendReceipt
      ? await dispatchWhatsAppReceipt({
          paymentId: id,
          mode: "cloud",
          actorRole: "admin",
          actorName: actor.actorName || "Agency Admin",
        })
          .then((sent) => ({ outcome: sent.status, error: sent.error, waLink: sent.waLink }))
          .catch(failed)
      : null;

    return Response.json({
      ok: true,
      paymentIds: result.paymentIds,
      total: result.total,
      from: { ...result.from, phone: undefined },
      to: { ...result.to, phone: undefined },
      warnings: result.warnings,
      correction,
      receipt,
    });
  });
}
