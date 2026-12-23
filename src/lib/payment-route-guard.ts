import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { payments, plots } from "@/db/schema";
import { assertPlotScope, forbiddenResponse, requireRoles, type ActorContext } from "./rbac";
import { staffCan } from "./staff";
import { requireWriteAccess } from "./tenant-guard";

/** Agency admins only (owner / office manager): correcting or voiding money. */
export async function requireLedgerAdmin(
  actor: ActorContext,
  action: string
): Promise<Response | null> {
  const denied = requireRoles(actor, ["admin"], action);
  if (denied) return denied;
  if (!staffCan(actor, "delete_payments")) {
    return forbiddenResponse(
      `Forbidden: field agents cannot ${action}. Ask the agency owner or an office manager.`
    );
  }
  return requireWriteAccess(actor);
}

/** 404 / 403 response unless the payment sits on a plot this actor may touch. */
export async function requirePaymentInScope(
  actor: ActorContext,
  paymentId: string,
  action: string
): Promise<Response | null> {
  const [row] = await db
    .select({ plot: plots })
    .from(payments)
    .innerJoin(plots, eq(plots.id, payments.plotId))
    .where(and(eq(payments.id, paymentId), eq(payments.agencyId, actor.agencyId)))
    .limit(1);
  if (!row) return Response.json({ error: "Payment not found", code: "NOT_FOUND" }, { status: 404 });
  return assertPlotScope(actor, row.plot, action);
}
