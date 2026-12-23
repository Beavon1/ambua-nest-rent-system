import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { plots, tenants } from "@/db/schema";
import { assertPlotScope, type ActorContext } from "./rbac";

/** The unit an admin may act on, or the 404 / 403 response to return. */
export async function loadUnitInScope(
  actor: ActorContext,
  unitId: string,
  action: string
): Promise<
  | { unit: typeof tenants.$inferSelect; plot: typeof plots.$inferSelect }
  | { response: Response }
> {
  const [row] = await db
    .select({ unit: tenants, plot: plots })
    .from(tenants)
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .where(and(eq(tenants.id, unitId), eq(plots.agencyId, actor.agencyId)))
    .limit(1);
  if (!row) {
    return {
      response: Response.json({ error: "Unit not found", code: "NOT_FOUND" }, { status: 404 }),
    };
  }
  const denied = assertPlotScope(actor, row.plot, action);
  return denied ? { response: denied } : row;
}
