import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { plots } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { isPlotAccessibleByActor, resolveActorContext, type ActorContext } from "@/lib/rbac";
import { findDuplicatePayments, voidPayment } from "@/lib/payment-adjustments";
import { requireLedgerAdmin } from "@/lib/payment-route-guard";
import { sanitizePlainLine } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

async function scan(actor: ActorContext) {
  const agencyPlots = await db.select().from(plots).where(eq(plots.agencyId, actor.agencyId));
  return findDuplicatePayments({
    agencyId: actor.agencyId,
    plotIds: agencyPlots.filter((plot) => isPlotAccessibleByActor(actor, plot)).map((p) => p.id),
  });
}

/** GET /api/payments/duplicates — live rows that look like the same payment. */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = await requireLedgerAdmin(actor, "review duplicate payments");
    if (denied) return denied;
    return Response.json(
      { groups: await scan(actor) },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

const cleanupSchema = z.object({
  key: z.string().trim().min(1).max(300),
  keepId: z.string().trim().min(1, "Choose which payment to keep.").max(80),
  reason: z.string().trim().min(5, "Give a short reason for the audit trail.").max(400),
});

/**
 * POST /api/payments/duplicates — keep one entry of a flagged group, void the
 * rest. The group is recomputed here, so a stale screen can never void a row
 * that is no longer a duplicate.
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request, body);
    const denied = await requireLedgerAdmin(actor, "void duplicate payments");
    if (denied) return denied;

    const parsed = cleanupSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message, code: "INVALID_INPUT" },
        { status: 400 }
      );
    }
    const group = (await scan(actor)).find((item) => item.key === parsed.data.key);
    if (!group || !group.entries.some((entry) => entry.paymentId === parsed.data.keepId)) {
      return Response.json(
        { error: "These payments are no longer flagged. Refresh and check again.", code: "STALE" },
        { status: 409 }
      );
    }

    const reason = sanitizePlainLine(parsed.data.reason, 400);
    const voidedIds: string[] = [];
    for (const entry of group.entries) {
      if (entry.paymentId === parsed.data.keepId) continue;
      const result = await voidPayment({
        agencyId: actor.agencyId,
        paymentId: entry.paymentId,
        reason,
        actor,
        source: `duplicate_check:${group.kind}:kept:${parsed.data.keepId}`,
      });
      // A row someone else voided a moment ago is already in the wanted state.
      if (result.ok) voidedIds.push(...result.voidedIds);
    }
    return Response.json({ ok: true, voidedIds, keptId: parsed.data.keepId });
  });
}
