import { NextRequest } from "next/server";
import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { moveOutSettlements, plots } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { MoveOutError, startMoveOut } from "@/lib/move-out";
import { requireLedgerAdmin } from "@/lib/payment-route-guard";
import { isPlotAccessibleByActor, requireRoles, resolveActorContext } from "@/lib/rbac";
import { eatDateISO } from "@/lib/time-eat";
import { loadUnitInScope } from "@/lib/unit-route-guard";

export const dynamic = "force-dynamic";

const startSchema = z.object({
  tenantId: z.string().trim().min(1).max(80),
  moveOutDate: z.iso.date().optional(),
});

/** GET — move-outs in progress and finished, newest first. */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "view move-outs");
    if (denied) return denied;
    const rows = await db
      .select({ settlement: moveOutSettlements, plot: plots })
      .from(moveOutSettlements)
      .innerJoin(plots, eq(plots.id, moveOutSettlements.plotId))
      .where(
        and(eq(moveOutSettlements.agencyId, actor.agencyId), ne(moveOutSettlements.status, "cancelled"))
      )
      .orderBy(desc(moveOutSettlements.createdAt))
      .limit(200);
    return Response.json(
      {
        moveOuts: rows
          .filter((row) => isPlotAccessibleByActor(actor, row.plot))
          .map(({ settlement, plot }) => ({
            id: settlement.id,
            tenantId: settlement.tenantId,
            reference: settlement.reference,
            tenantName: settlement.tenantName,
            unitNumber: settlement.unitNumber,
            plotName: plot.name,
            moveOutDate: settlement.moveOutDate,
            status: settlement.status,
            netRefund: settlement.netRefund,
          })),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

/** POST — start (or reopen the running) move-out of one tenancy. */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = await requireLedgerAdmin(actor, "start a move-out");
    if (denied) return denied;
    const parsed = startSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ error: "Choose a unit and a valid date." }, { status: 400 });
    }
    const scope = await loadUnitInScope(actor, parsed.data.tenantId, "move out this tenant");
    if ("response" in scope) return scope.response!;
    try {
      const settlement = await startMoveOut({
        tenant: scope.unit,
        plot: scope.plot,
        moveOutDate: parsed.data.moveOutDate ?? eatDateISO(),
        startedByName: actor.actorName || "Agency Admin",
      });
      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "move_out.opened",
        entityType: "move_out",
        entityId: settlement.id,
        summary: `Move-out opened for ${settlement.tenantName} (${scope.plot.name} Unit ${settlement.unitNumber}).`,
      });
      return Response.json({ id: settlement.id }, { status: 201 });
    } catch (error) {
      if (error instanceof MoveOutError) {
        return Response.json({ error: error.message }, { status: error.status });
      }
      throw error;
    }
  });
}
