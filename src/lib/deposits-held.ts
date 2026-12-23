/**
 * Tenant deposits held in trust. Deposits are a liability to the tenant, so
 * they are reported on their own and never reach a landlord payout.
 */
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { agencies, payments, plots, tenants } from "@/db/schema";
import { depositCredit, depositOnFile, roundMoney } from "./payment-allocation";
import { resolvePlotTerms } from "./plot-terms";

export interface DepositsHeld {
  total: number;
  units: Array<{ tenantId: string; unitNumber: string; tenantName: string; amount: number }>;
}

/** Deposits of every current tenancy on one plot. */
export async function depositsHeldForPlot(
  agencyId: string,
  plotId: string
): Promise<DepositsHeld> {
  const occupied = await db
    .select()
    .from(tenants)
    .where(
      and(
        eq(tenants.agencyId, agencyId),
        eq(tenants.plotId, plotId),
        inArray(tenants.status, ["active", "notice"])
      )
    );
  if (occupied.length === 0) return { total: 0, units: [] };
  const rows = await db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.agencyId, agencyId),
        inArray(
          payments.tenantId,
          occupied.map((tenant) => tenant.id)
        ),
        ne(payments.approvalStage, "voided"),
        eq(payments.approvalStatus, "approved")
      )
    );
  const receipted = new Map<string, number>();
  for (const row of rows) {
    receipted.set(row.tenantId, (receipted.get(row.tenantId) ?? 0) + depositCredit(row));
  }
  const units = occupied
    .map((tenant) => ({
      tenantId: tenant.id,
      unitNumber: tenant.unitNumber,
      tenantName: tenant.fullName,
      amount: depositOnFile(Number(tenant.depositAmount) || 0, receipted.get(tenant.id) ?? 0),
    }))
    .filter((unit) => unit.amount > 0)
    .sort((a, b) => a.unitNumber.localeCompare(b.unitNumber, "en", { numeric: true }));
  return { total: roundMoney(units.reduce((sum, unit) => sum + unit.amount, 0)), units };
}

/** Deposits by who holds them: the agency, or landlords who collect their own rent. */
export async function depositsHeldForAgency(
  agencyId: string
): Promise<{ agency: number; landlords: number }> {
  const [agency] = await db.select().from(agencies).where(eq(agencies.id, agencyId)).limit(1);
  const plotRows = await db.select().from(plots).where(eq(plots.agencyId, agencyId));
  const held = await Promise.all(
    plotRows.map(async (plot) => ({
      direct: resolvePlotTerms(plot, agency).collectionMode === "direct_to_landlord",
      total: (await depositsHeldForPlot(agencyId, plot.id)).total,
    }))
  );
  const sum = (direct: boolean) =>
    roundMoney(held.filter((row) => row.direct === direct).reduce((total, row) => total + row.total, 0));
  return { agency: sum(false), landlords: sum(true) };
}
