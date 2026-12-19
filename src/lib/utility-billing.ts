/**
 * Power & water utility billing, kept strictly separate from rent.
 *
 * A unit's bill breaks down into four independent buckets:
 *
 *   rent     — commissionable
 *   water    — pass-through (never commissionable)
 *   power    — pass-through (never commissionable)
 *   penalty  — a cost to the tenant, not commissionable
 *
 * Water already existed (`currentWaterBill` + `waterArrears`); power mirrors it
 * (`currentPowerBill` + `powerArrears`) and adds a meter/token note. Each bill
 * also records who is responsible for it (`tenant` | `landlord` | `agency`) so a
 * landlord-paid utility does not look like tenant arrears.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { plots, tenants } from "@/db/schema";
import { formatKES, getCurrentPeriod } from "./format";
import { writeAuditLog } from "./audit";

export type UtilityResponsibility = "tenant" | "landlord" | "agency";
export type UtilityKind = "water" | "power";

export function isUtilityResponsibility(value: unknown): value is UtilityResponsibility {
  return value === "tenant" || value === "landlord" || value === "agency";
}

export function responsibilityLabel(value: string): string {
  switch (value) {
    case "landlord":
      return "Landlord";
    case "agency":
      return "Agency";
    default:
      return "Tenant";
  }
}

export interface UtilityBill {
  kind: UtilityKind;
  currentBill: number;
  arrears: number;
  totalDue: number;
  billingMonth: string;
  responsibility: UtilityResponsibility;
  /** Meter number / token reference recorded for the tenant. */
  meterNo: string;
  token: string;
  /** TRUE when this bill is charged to the tenant (i.e. answered in a prompt). */
  tenantPayable: boolean;
}

export interface TenantBillSnapshot {
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  plotId: string;
  plotName: string;
  monthlyRent: number;
  rentArrears: number;
  /** Everything the tenant owes right now, per charge. */
  rent: number;
  water: UtilityBill;
  power: UtilityBill;
  penalty: number;
  totalDue: number;
  /** Commission base — rent only, by design. */
  commissionableRent: number;
  /** Utilities that pass through the agency untouched. */
  passThrough: number;
}

function responsibilityFor(plotValue: string | null | undefined, tenantValue?: string): UtilityResponsibility {
  if (isUtilityResponsibility(tenantValue)) return tenantValue;
  if (isUtilityResponsibility(plotValue)) return plotValue;
  return "tenant";
}

/** Builds the full bill picture for one tenant (agency-scoped). */
export async function tenantBillSnapshot(input: {
  agencyId: string;
  tenantId: string;
  billingPeriod?: string;
}): Promise<TenantBillSnapshot | null> {
  const [row] = await db
    .select({ tenant: tenants, plot: plots })
    .from(tenants)
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .where(and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId)))
    .limit(1);
  if (!row) return null;

  const { tenant, plot } = row;
  const waterResponsibility = responsibilityFor(plot.waterResponsibility);
  const powerResponsibility = responsibilityFor(plot.powerResponsibility);

  const waterCurrent = Number(tenant.currentWaterBill) || 0;
  const waterArrears = Number(tenant.waterArrears) || 0;
  const powerCurrent = Number(tenant.currentPowerBill) || 0;
  const powerArrears = Number(tenant.powerArrears) || 0;

  const water: UtilityBill = {
    kind: "water",
    currentBill: waterCurrent,
    arrears: waterArrears,
    totalDue: Math.round((waterCurrent + waterArrears) * 100) / 100,
    billingMonth: tenant.waterBillingMonth || "",
    responsibility: waterResponsibility,
    meterNo: tenant.waterAccountNo || "",
    token: "",
    tenantPayable: waterResponsibility === "tenant",
  };

  const power: UtilityBill = {
    kind: "power",
    currentBill: powerCurrent,
    arrears: powerArrears,
    totalDue: Math.round((powerCurrent + powerArrears) * 100) / 100,
    billingMonth: tenant.powerBillingMonth || "",
    responsibility: powerResponsibility,
    meterNo: tenant.powerMeterNo || "",
    token: tenant.powerToken || "",
    tenantPayable: powerResponsibility === "tenant",
  };

  const rent = Math.round(((Number(tenant.monthlyRent) || 0) + (Number(tenant.arrearsBroughtForward) || 0)) * 100) / 100;
  const penalty = Math.round((Number(tenant.lockoutPenaltyDue) || 0) * 100) / 100;

  const owedWater = water.tenantPayable ? water.totalDue : 0;
  const owedPower = power.tenantPayable ? power.totalDue : 0;
  const totalDue = Math.round((rent + owedWater + owedPower + penalty) * 100) / 100;

  return {
    tenantId: tenant.id,
    tenantName: tenant.fullName,
    unitNumber: tenant.unitNumber,
    plotId: plot.id,
    plotName: plot.name,
    monthlyRent: Number(tenant.monthlyRent) || 0,
    rentArrears: Number(tenant.arrearsBroughtForward) || 0,
    rent,
    water,
    power,
    penalty,
    totalDue,
    commissionableRent: rent,
    passThrough: Math.round((owedWater + owedPower) * 100) / 100,
  };
}

/**
 * Sets the power bill for the active month (or a specific `YYYY-MM`).
 *
 * Setting a new month moves the previous `currentPowerBill` into `powerArrears`
 * — the same convention water uses — so a tenant never loses an unpaid bill.
 */
export async function setPowerBill(input: {
  agencyId: string;
  tenantId: string;
  amount: number;
  billingMonth?: string;
  meterNo?: string;
  token?: string;
  actorName: string;
  actorRole?: string;
}): Promise<{ ok: boolean; error?: string; snapshot?: TenantBillSnapshot }> {
  const [tenant] = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId)))
    .limit(1);
  if (!tenant) return { ok: false, error: "Tenant not found in this agency." };

  const amount = Math.round((Number(input.amount) || 0) * 100) / 100;
  if (amount < 0) return { ok: false, error: "The power bill cannot be negative." };

  const month = /^\d{4}-\d{2}$/.test(input.billingMonth ?? "")
    ? input.billingMonth!
    : getCurrentPeriod();

  const previousCurrent = Number(tenant.currentPowerBill) || 0;
  const sameMonth = tenant.powerBillingMonth === month;
  const carriedArrears = sameMonth
    ? Number(tenant.powerArrears) || 0
    : Math.round(((Number(tenant.powerArrears) || 0) + previousCurrent) * 100) / 100;

  await db
    .update(tenants)
    .set({
      currentPowerBill: amount,
      powerArrears: carriedArrears,
      powerBillingMonth: month,
      powerMeterNo: (input.meterNo ?? tenant.powerMeterNo ?? "").slice(0, 60),
      powerToken: (input.token ?? tenant.powerToken ?? "").slice(0, 60),
      updatedAt: new Date(),
    })
    .where(and(eq(tenants.id, tenant.id), eq(tenants.agencyId, input.agencyId)));

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: "utility.power_bill_set",
    entityType: "tenant",
    entityId: tenant.id,
    summary: `Power bill for ${tenant.fullName} (${tenant.unitNumber}) set to ${formatKES(amount)} for ${month}.`,
    metadata: { month, carriedArrears, meterNo: input.meterNo ?? "", token: input.token ?? "" },
  });

  const snapshot = await tenantBillSnapshot({
    agencyId: input.agencyId,
    tenantId: tenant.id,
    billingPeriod: month,
  });
  return { ok: true, snapshot: snapshot ?? undefined };
}

/**
 * Records the responsibility flag for a plot's utilities. Utility money is
 * pass-through, so flipping this changes who is billed — never the commission.
 */
export async function setUtilityResponsibility(input: {
  agencyId: string;
  plotId: string;
  kind: UtilityKind;
  responsibility: UtilityResponsibility;
  actorName: string;
}): Promise<{ ok: boolean; error?: string }> {
  const patch =
    input.kind === "power"
      ? { powerResponsibility: input.responsibility }
      : { waterResponsibility: input.responsibility };

  const updated = await db
    .update(plots)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(plots.id, input.plotId), eq(plots.agencyId, input.agencyId)))
    .returning({ id: plots.id, name: plots.name });

  if (!updated.length) return { ok: false, error: "Plot not found in this agency." };

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.actorName,
    action: `utility.${input.kind}_responsibility`,
    entityType: "plot",
    entityId: input.plotId,
    summary: `${input.kind} billing responsibility for ${updated[0].name} set to ${input.responsibility}.`,
  });
  return { ok: true };
}

export interface ReceiptBreakdownLine {
  label: string;
  amount: number;
  note: string;
}

/**
 * Receipt lines for one payment: rent, water and power printed separately, with
 * the meter/token note attached to the utility line. This is what a tenant reads
 * on the A4 / 80mm slip and in the WhatsApp receipt.
 */
export function receiptBreakdown(payment: {
  amount: number;
  rentAmount?: number | null;
  waterAmount?: number | null;
  powerAmount?: number | null;
  penaltyAmount?: number | null;
  chargeType?: string | null;
}): ReceiptBreakdownLine[] {
  const rent = Number(payment.rentAmount) || 0;
  const water = Number(payment.waterAmount) || 0;
  const power = Number(payment.powerAmount) || 0;
  const penalty = Number(payment.penaltyAmount) || 0;
  const explicit = rent + water + power + penalty;

  if (explicit <= 0) {
    const total = Number(payment.amount) || 0;
    const type = payment.chargeType ?? "rent";
    const label =
      type === "water" ? "Water" : type === "power" ? "Power" : type === "penalty" ? "Penalty" : "Rent";
    return [{ label, amount: total, note: "" }];
  }

  return [
    rent > 0 ? { label: "Rent", amount: rent, note: "" } : null,
    water > 0 ? { label: "Water", amount: water, note: "meter" } : null,
    power > 0 ? { label: "Power", amount: power, note: "meter / token" } : null,
    penalty > 0 ? { label: "Penalty", amount: penalty, note: "" } : null,
  ].filter((line): line is ReceiptBreakdownLine => line !== null);
}

/** `Ksh 12,000 (rent) + Ksh 800 (water)` — one-line summary for lists. */
export function chargeSummary(line: ReceiptBreakdownLine[]): string {
  return line.map((item) => `${formatKES(item.amount)} ${item.label.toLowerCase()}`).join(" + ");
}
