import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { plotExpenses, plots } from "@/db/schema";
import { imageDataUrlResponse } from "@/lib/data-url";
import { assertPlotScope, requireRoles, resolveActorContext } from "@/lib/rbac";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withDatabaseReady(async () => {
    const { id } = await context.params;
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin", "landlord", "caretaker"], "view expense receipts");
    if (denied) return denied;
    const [row] = await db
      .select({ expense: plotExpenses, plot: plots })
      .from(plotExpenses)
      .innerJoin(plots, eq(plots.id, plotExpenses.plotId))
      .where(and(eq(plotExpenses.id, id), eq(plotExpenses.agencyId, actor.agencyId)))
      .limit(1);
    if (!row || (actor.role === "landlord" && row.expense.status !== "approved")) {
      return Response.json({ error: "Receipt not found" }, { status: 404 });
    }
    return (
      assertPlotScope(actor, row.plot, "view receipts") ??
      imageDataUrlResponse(row.expense.receiptImage)
    );
  });
}
