import { actorFromSession, isPlotAccessibleByActor } from "./rbac";
import type { ResolvedSession } from "./session";

/** May this session open the receipt of this payment? Unknown plots: owner view only. */
export function canOpenReceipt(
  session: ResolvedSession,
  payment: { agencyId: string; tenantId: string },
  plot: Parameters<typeof isPlotAccessibleByActor>[1] | null
): boolean {
  if (payment.agencyId !== session.agencyId) return false;
  if (session.role === "tenant") return payment.tenantId === session.tenantId;
  const actor = actorFromSession(session);
  return plot ? isPlotAccessibleByActor(actor, plot) : session.role === "admin";
}
