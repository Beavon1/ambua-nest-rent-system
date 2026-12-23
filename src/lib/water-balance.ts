/**
 * What a tenant still owes for water, after the water payments received.
 *
 * The bill columns (`current_water_bill`, `water_arrears`) hold what was
 * billed. `water_paid_applied` is the total of water payments those columns
 * already allow for, so any payment above it still has to come off. Voiding a
 * payment lowers the total, which puts the money back on the balance.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { payments, tenants, utilityUnitBills } from "@/db/schema";
import { isVoidedPayment, roundMoney } from "./payment-allocation";

export type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];
type TenantRow = typeof tenants.$inferSelect;
export type WaterColumns = Pick<
  TenantRow,
  "currentWaterBill" | "waterArrears" | "waterPaidApplied"
>;

export interface NetWater {
  current: number;
  arrears: number;
  due: number;
  /** Paid beyond everything billed so far; it comes off the next bill. */
  credit: number;
}

export function netWater(tenant: WaterColumns, waterPaid: number): NetWater {
  const unapplied = roundMoney(waterPaid - (Number(tenant.waterPaidApplied) || 0));
  let current = Math.max(0, Number(tenant.currentWaterBill) || 0);
  let arrears = Math.max(0, Number(tenant.waterArrears) || 0);
  if (unapplied < 0) arrears -= unapplied;
  let left = Math.max(0, unapplied);
  const offArrears = Math.min(left, arrears);
  arrears -= offArrears;
  left -= offArrears;
  const offCurrent = Math.min(left, current);
  current -= offCurrent;
  left -= offCurrent;
  return {
    current: roundMoney(current),
    arrears: roundMoney(arrears),
    due: roundMoney(current + arrears),
    credit: roundMoney(left),
  };
}

type WaterPaymentRow = Pick<
  typeof payments.$inferSelect,
  "tenantId" | "waterAmount" | "approvalStage" | "voidedAt"
>;

export function waterPaidByTenant(rows: WaterPaymentRow[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const amount = Number(row.waterAmount) || 0;
    if (amount <= 0 || isVoidedPayment(row)) continue;
    totals.set(row.tenantId, roundMoney((totals.get(row.tenantId) ?? 0) + amount));
  }
  return totals;
}

export async function loadWaterPaid(
  agencyId: string,
  tenantIds: string[],
  conn: DbOrTx = db
): Promise<Map<string, number>> {
  if (tenantIds.length === 0) return new Map();
  const rows = await conn
    .select({
      tenantId: payments.tenantId,
      waterAmount: payments.waterAmount,
      approvalStage: payments.approvalStage,
      voidedAt: payments.voidedAt,
    })
    .from(payments)
    .where(and(eq(payments.agencyId, agencyId), inArray(payments.tenantId, tenantIds)));
  return waterPaidByTenant(rows);
}

/** Copies of the rows whose water columns are net of payments. */
export async function withNetWater<T extends TenantRow>(
  agencyId: string,
  rows: T[]
): Promise<Array<T & { waterCredit: number }>> {
  const paid = await loadWaterPaid(
    agencyId,
    rows.map((row) => row.id)
  );
  return rows.map((row) => {
    const total = paid.get(row.id) ?? 0;
    const net = netWater(row, total);
    return {
      ...row,
      currentWaterBill: net.current,
      waterArrears: net.arrears,
      waterPaidApplied: roundMoney(total - net.credit),
      waterCredit: net.credit,
    };
  });
}

/**
 * Puts one month's water charge on the tenant's account:
 *   • the month already open → the bill is corrected
 *   • a later month          → what is still unpaid moves to arrears
 *   • an earlier month       → only the difference is added to arrears
 */
export async function chargeWater(input: {
  agencyId: string;
  tenantId: string;
  amount: number;
  billingMonth: string;
  /** What this month was billed at before, for corrections of old months. */
  previousAmount: number;
  /**
   * Entry mode that produced this charge ('direct' | 'metered' | 'shared'),
   * stamped on the tenant so the ledger shows how the open bill was captured.
   * Omitted = keep whatever mode the account already carries.
   */
  mode?: string;
}): Promise<{ carriedArrears: number }> {
  return db.transaction(async (tx) => {
    const scope = and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId));
    const [tenant] = await tx.select().from(tenants).where(scope).for("update");
    if (!tenant) return { carriedArrears: 0 };
    const amount = roundMoney(input.amount);
    const open = tenant.waterBillingMonth;
    const billed = Number(tenant.waterArrears) || 0;

    if (open && input.billingMonth < open) {
      const waterArrears = Math.max(0, roundMoney(billed + amount - input.previousAmount));
      await tx.update(tenants).set({ waterArrears, updatedAt: new Date() }).where(scope);
      return { carriedArrears: waterArrears };
    }
    if (open === input.billingMonth) {
      await tx
        .update(tenants)
        .set({
          currentWaterBill: amount,
          ...(input.mode ? { waterCurrentMode: input.mode } : {}),
          updatedAt: new Date(),
        })
        .where(scope);
      return { carriedArrears: billed };
    }
    const paid = (await loadWaterPaid(input.agencyId, [tenant.id], tx)).get(tenant.id) ?? 0;
    const net = netWater(tenant, paid);
    await tx
      .update(tenants)
      .set({
        currentWaterBill: amount,
        waterArrears: net.due,
        waterBillingMonth: input.billingMonth,
        ...(input.mode ? { waterCurrentMode: input.mode } : {}),
        waterPaidApplied: roundMoney(paid - net.credit),
        updatedAt: new Date(),
      })
      .where(scope);
    return { carriedArrears: net.due };
  });
}

/** What a unit's month was billed at, before a new figure replaces it. */
export async function billedAmount(input: {
  agencyId: string;
  tenantId: string;
  kind: string;
  billingPeriod: string;
}): Promise<number> {
  const [row] = await db
    .select({ amount: utilityUnitBills.amount })
    .from(utilityUnitBills)
    .where(
      and(
        eq(utilityUnitBills.agencyId, input.agencyId),
        eq(utilityUnitBills.tenantId, input.tenantId),
        eq(utilityUnitBills.kind, input.kind),
        eq(utilityUnitBills.billingPeriod, input.billingPeriod)
      )
    )
    .limit(1);
  return Number(row?.amount) || 0;
}
