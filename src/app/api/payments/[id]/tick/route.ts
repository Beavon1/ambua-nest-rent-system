import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { payments, plots } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { assertPlotScope, requireRoles, resolveActorContext } from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

const tickSchema = z.object({
  ticked: z.boolean(),
  note: z.string().trim().max(200).optional().default(""),
});

/**
 * POST /api/payments/[id]/tick — the online half of the A4 tick sheet.
 *
 * A caretaker ticks a payment on paper while reconciling offline, then taps the
 * same row in the portal: the tick is stamped with who ticked it and when, and
 * the A4 sheet reprints with the tick already filled. Ticking never edits the
 * amount, stage or commission — it only records that the code was matched.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(
      actor,
      ["admin", "caretaker", "landlord"],
      "tick payments on the reconciliation sheet"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = tickSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid tick payload" },
        { status: 400 }
      );
    }

    const [row] = await db
      .select({ payment: payments, plot: plots })
      .from(payments)
      .leftJoin(plots, eq(payments.plotId, plots.id))
      .where(and(eq(payments.id, id), eq(payments.agencyId, actor.agencyId)))
      .limit(1);

    if (!row) return Response.json({ error: "Payment not found" }, { status: 404 });
    if (row.plot) {
      const scopeErr = assertPlotScope(actor, row.plot, "tick this payment");
      if (scopeErr) return scopeErr;
    }

    const now = new Date();
    const [updated] = await db
      .update(payments)
      .set(
        parsed.data.ticked
          ? { offlineTickedAt: now.toISOString(), offlineTickedBy: actor.actorName || actor.role, updatedAt: now }
          : { offlineTickedAt: "", offlineTickedBy: "", updatedAt: now }
      )
      .where(and(eq(payments.id, id), eq(payments.agencyId, actor.agencyId)))
      .returning();

    await writeAuditLog({
      agencyId: actor.agencyId,
      actorRole: actor.role,
      actorName: actor.actorName || actor.role,
      actorPortal: actor.role,
      actorScope: actor.sessionId ? `session:${actor.sessionId}` : "",
      action: parsed.data.ticked ? "payment.tick" : "payment.untick",
      entityType: "payment",
      entityId: id,
      summary: `${parsed.data.ticked ? "Ticked" : "Unticked"} ${row.payment.mpesaCode || id} on the A4 reconciliation sheet`,
      after: { ticked: parsed.data.ticked, at: now.toISOString() },
      metadata: { note: parsed.data.note },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json({
      ok: true,
      ticked: Boolean(updated.offlineTickedAt),
      tickedAt: updated.offlineTickedAt,
      tickedBy: updated.offlineTickedBy,
    });
  });
}
