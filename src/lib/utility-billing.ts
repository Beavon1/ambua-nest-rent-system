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
 *
 * Metering modes (v2) decide HOW a utility is billed, per plot with a per-unit
 * override:
 *
 *   water: shared_master_meter   — one master bill split across occupied units
 *          individual_submeter   — per-unit meter readings × rate
 *   power: prepaid_token         — KPLC token meter recorded as a reference
 *                                  ONLY: excluded from monthly billing,
 *                                  arrears and payment-proof collection
 *          postpaid_individual   — end-of-month KPLC bill per unit
 *          postpaid_shared_split — one KPLC bill split across units
 *
 * Shared captures live in `utility_bill_periods`, per-unit readings/splits and
 * their M-Pesa proofs in `utility_unit_bills` + `utility_payment_proofs`, and
 * dispatch tracking (`unsent` → `sent` → `resent`) per tenant per period in
 * `utility_bill_dispatches`. A shared capture splits only across units whose
 * EFFECTIVE mode is the shared mode: per-unit overrides (own submeter,
 * individual postpaid, prepaid token) sit off the master meter, are never
 * charged a share, and any stale share still current for the period is
 * unwound on re-capture. Every write here is agency-scoped, and every
 * amount lands in the pass-through columns only — the commission base stays
 * rent, by design.
 */
import crypto from "crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  plots,
  tenants,
  utilityBillDispatches,
  utilityBillPeriods,
  utilityPaymentProofs,
  utilityUnitBills,
} from "@/db/schema";
import { formatKES, formatKESDecimal, getCurrentPeriod } from "./format";
import { writeAuditLog } from "./audit";
import {
  classifyUtilityProof,
  parseUtilityProofSms,
  type ProofStatus,
} from "./utility-payment-proof";
import { splitUtilityShares, type SplitMethod } from "./utility-split";
import {
  buildUtilityBillMessage,
  buildUtilityTemplateParameters,
  KPLC_POSTPAID_PAYBILL,
  type UtilityBillMessageInput,
  type UtilityBillSectionInput,
} from "./utility-bill-message";

export type UtilityResponsibility = "tenant" | "landlord" | "agency";
export type UtilityKind = "water" | "power";

/* ------------------------------------------------------------------------- */
/* Metering modes                                                            */
/* ------------------------------------------------------------------------- */

export type WaterBillingMode = "shared_master_meter" | "individual_submeter";
export type PowerBillingMode =
  | "prepaid_token"
  | "postpaid_individual"
  | "postpaid_shared_split";
export type UtilityBillingMode = WaterBillingMode | PowerBillingMode;

export const WATER_BILLING_MODES: WaterBillingMode[] = [
  "shared_master_meter",
  "individual_submeter",
];
export const POWER_BILLING_MODES: PowerBillingMode[] = [
  "prepaid_token",
  "postpaid_individual",
  "postpaid_shared_split",
];

export function isWaterBillingMode(value: unknown): value is WaterBillingMode {
  return (
    typeof value === "string" && (WATER_BILLING_MODES as string[]).includes(value)
  );
}

export function isPowerBillingMode(value: unknown): value is PowerBillingMode {
  return (
    typeof value === "string" && (POWER_BILLING_MODES as string[]).includes(value)
  );
}

/** Blank / legacy plot column → the behaviour the columns had before modes. */
export function normalizeWaterBillingMode(value: unknown): WaterBillingMode {
  return isWaterBillingMode(value) ? value : "individual_submeter";
}

export function normalizePowerBillingMode(value: unknown): PowerBillingMode {
  return isPowerBillingMode(value) ? value : "postpaid_individual";
}

/** Per-unit override wins when set and valid; otherwise the plot mode. */
export function effectiveWaterMode(
  plotMode: unknown,
  override: unknown
): WaterBillingMode {
  return isWaterBillingMode(override)
    ? override
    : normalizeWaterBillingMode(plotMode);
}

export function effectivePowerMode(
  plotMode: unknown,
  override: unknown
): PowerBillingMode {
  return isPowerBillingMode(override)
    ? override
    : normalizePowerBillingMode(plotMode);
}

/** Prepaid token units are reference-only: never billed, never in arrears. */
export function isPrepaidPowerMode(mode: unknown): boolean {
  return mode === "prepaid_token";
}

/**
 * TRUE when a unit actually sits on the plot's shared meter for `kind`.
 *
 * A per-unit mode override takes the unit OFF the shared meter: its own
 * submeter / individual postpaid account bills it alone, and a prepaid-token
 * unit is reference-only. Shared captures must therefore split across exactly
 * these units — charging an overridden unit a share would double-bill it (its
 * reading overwrites the share anyway) and would violate the prepaid
 * exclusion from monthly electricity billing.
 */
export function isOnSharedMeter(
  kind: UtilityKind,
  plotMode: unknown,
  unitOverride: unknown
): boolean {
  return kind === "water"
    ? effectiveWaterMode(plotMode, unitOverride) === "shared_master_meter"
    : effectivePowerMode(plotMode, unitOverride) === "postpaid_shared_split";
}

export const UTILITY_BILLING_MODE_LABELS: Record<UtilityBillingMode, string> = {
  shared_master_meter: "Shared master meter (split)",
  individual_submeter: "Individual submeter",
  prepaid_token: "Prepaid token (reference only)",
  postpaid_individual: "Postpaid individual",
  postpaid_shared_split: "Postpaid shared (split)",
};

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
  /** Effective metering mode for this unit (plot mode + per-unit override). */
  mode: string;
  /**
   * TRUE for prepaid-token power: the meter/token is a reference only, so the
   * bill, arrears and payment-proof collection are all excluded.
   */
  referenceOnly: boolean;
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
  /** Effective metering modes for this unit (with per-unit overrides applied). */
  waterMode: WaterBillingMode;
  powerMode: PowerBillingMode;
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
  const waterMode = effectiveWaterMode(plot.waterMode, tenant.waterModeOverride);
  const powerMode = effectivePowerMode(plot.powerMode, tenant.powerModeOverride);
  const prepaidPower = isPrepaidPowerMode(powerMode);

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
    meterNo: tenant.waterAccountNo || tenant.waterMeterNo || "",
    token: "",
    tenantPayable: waterResponsibility === "tenant",
    mode: waterMode,
    referenceOnly: false,
  };

  const power: UtilityBill = {
    kind: "power",
    // Prepaid token units are reference-only: the stored bill and arrears are
    // history, never an amount owed, so prompts, totals and proof collection
    // all see a zero, non-payable power line.
    currentBill: prepaidPower ? 0 : powerCurrent,
    arrears: prepaidPower ? 0 : powerArrears,
    totalDue: prepaidPower
      ? 0
      : Math.round((powerCurrent + powerArrears) * 100) / 100,
    billingMonth: tenant.powerBillingMonth || "",
    responsibility: powerResponsibility,
    meterNo: tenant.powerMeterNo || "",
    token: tenant.powerToken || "",
    tenantPayable: !prepaidPower && powerResponsibility === "tenant",
    mode: powerMode,
    referenceOnly: prepaidPower,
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
    waterMode,
    powerMode,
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
    .select({ tenant: tenants, plot: plots })
    .from(tenants)
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .where(and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId)))
    .limit(1);
  if (!tenant) return { ok: false, error: "Tenant not found in this agency." };

  // Prepaid token units are reference-only: they are excluded from monthly
  // electricity billing and utility arrears entirely.
  const powerMode = effectivePowerMode(
    tenant.plot.powerMode,
    tenant.tenant.powerModeOverride
  );
  if (isPrepaidPowerMode(powerMode)) {
    return {
      ok: false,
      error:
        "This unit is on prepaid token — its meter is a reference only and is excluded from monthly power billing. Record the token meter number instead.",
    };
  }
  // Shared KPLC bills are captured once for the plot (save_shared_bill) and
  // split; a direct per-unit amount here would overwrite the unit's share.
  if (powerMode === "postpaid_shared_split") {
    return {
      ok: false,
      error:
        "This unit is on the plot's shared KPLC postpaid meter — capture the master KPLC bill for the plot instead of a per-unit amount.",
    };
  }

  const amount = Math.round((Number(input.amount) || 0) * 100) / 100;
  if (amount < 0) return { ok: false, error: "The power bill cannot be negative." };

  const month = /^\d{4}-\d{2}$/.test(input.billingMonth ?? "")
    ? input.billingMonth!
    : getCurrentPeriod();

  const t = tenant.tenant;
  const previousCurrent = Number(t.currentPowerBill) || 0;
  const sameMonth = t.powerBillingMonth === month;
  const carriedArrears = sameMonth
    ? Number(t.powerArrears) || 0
    : Math.round(((Number(t.powerArrears) || 0) + previousCurrent) * 100) / 100;

  await db
    .update(tenants)
    .set({
      currentPowerBill: amount,
      powerArrears: carriedArrears,
      powerBillingMonth: month,
      powerMeterNo: (input.meterNo ?? t.powerMeterNo ?? "").slice(0, 60),
      powerToken: (input.token ?? t.powerToken ?? "").slice(0, 60),
      updatedAt: new Date(),
    })
    .where(and(eq(tenants.id, t.id), eq(tenants.agencyId, input.agencyId)));

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: "utility.power_bill_set",
    entityType: "tenant",
    entityId: t.id,
    summary: `Power bill for ${t.fullName} (${t.unitNumber}) set to ${formatKES(amount)} for ${month}.`,
    metadata: { month, carriedArrears, meterNo: input.meterNo ?? "", token: input.token ?? "" },
  });

  const snapshot = await tenantBillSnapshot({
    agencyId: input.agencyId,
    tenantId: t.id,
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

/* ------------------------------------------------------------------------- */
/* Metering-mode writes                                                      */
/* ------------------------------------------------------------------------- */

/**
 * Sets a plot's water/power metering mode. This changes how every unit on the
 * plot is billed, so the route gates it behind `approve_records` exactly like
 * changing who a utility is billed to.
 */
export async function setPlotUtilityModes(input: {
  agencyId: string;
  plotId: string;
  waterMode?: string;
  powerMode?: string;
  actorName: string;
  actorRole?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  plot?: { id: string; name: string; waterMode: string; powerMode: string };
}> {
  if (input.waterMode !== undefined && !isWaterBillingMode(input.waterMode)) {
    return { ok: false, error: "Unknown water mode." };
  }
  if (input.powerMode !== undefined && !isPowerBillingMode(input.powerMode)) {
    return { ok: false, error: "Unknown power mode." };
  }

  const patch: Partial<typeof plots.$inferInsert> = {};
  if (input.waterMode !== undefined) patch.waterMode = input.waterMode;
  if (input.powerMode !== undefined) patch.powerMode = input.powerMode;
  if (Object.keys(patch).length === 0) {
    return { ok: false, error: "Provide waterMode and/or powerMode." };
  }

  const updated = await db
    .update(plots)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(plots.id, input.plotId), eq(plots.agencyId, input.agencyId)))
    .returning({
      id: plots.id,
      name: plots.name,
      waterMode: plots.waterMode,
      powerMode: plots.powerMode,
    });

  if (!updated.length) return { ok: false, error: "Plot not found in this agency." };

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: "utility.modes_set",
    entityType: "plot",
    entityId: input.plotId,
    summary: `Billing modes for ${updated[0].name} set — water: ${updated[0].waterMode}, power: ${updated[0].powerMode}.`,
    metadata: { waterMode: updated[0].waterMode, powerMode: updated[0].powerMode },
  });

  return { ok: true, plot: updated[0] };
}

/**
 * Sets a single unit's metering-mode override. An empty string clears the
 * override so the unit follows the plot's mode again. Like the plot-level
 * mode, this changes what the tenant is billed, so the route gates it behind
 * `approve_records`.
 */
export async function setUnitUtilityModes(input: {
  agencyId: string;
  tenantId: string;
  /** Empty string clears the override; otherwise a valid water mode. */
  waterMode?: string;
  /** Empty string clears the override; otherwise a valid power mode. */
  powerMode?: string;
  actorName: string;
  actorRole?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const patch: Partial<typeof tenants.$inferInsert> = { updatedAt: new Date() };
  if (input.waterMode !== undefined) {
    if (input.waterMode !== "" && !isWaterBillingMode(input.waterMode)) {
      return { ok: false, error: "Unknown water mode." };
    }
    patch.waterModeOverride = input.waterMode;
  }
  if (input.powerMode !== undefined) {
    if (input.powerMode !== "" && !isPowerBillingMode(input.powerMode)) {
      return { ok: false, error: "Unknown power mode." };
    }
    patch.powerModeOverride = input.powerMode;
  }
  if (Object.keys(patch).length <= 1) {
    return { ok: false, error: "Provide waterMode and/or powerMode." };
  }

  const [updated] = await db
    .update(tenants)
    .set(patch)
    .where(and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId)))
    .returning({
      id: tenants.id,
      fullName: tenants.fullName,
      unitNumber: tenants.unitNumber,
      waterModeOverride: tenants.waterModeOverride,
      powerModeOverride: tenants.powerModeOverride,
    });
  if (!updated) return { ok: false, error: "Tenant not found in this agency." };

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: "utility.unit_modes_set",
    entityType: "tenant",
    entityId: updated.id,
    summary: `Billing-mode override for ${updated.fullName} (${updated.unitNumber}) — water: ${updated.waterModeOverride || "plot default"}, power: ${updated.powerModeOverride || "plot default"}.`,
    metadata: {
      waterModeOverride: updated.waterModeOverride,
      powerModeOverride: updated.powerModeOverride,
    },
  });
  return { ok: true };
}

/* ------------------------------------------------------------------------- */
/* Charge application (shared arrears-carry convention)                      */
/* ------------------------------------------------------------------------- */

/**
 * Writes a period's utility charge onto the tenant's pass-through columns
 * using the SAME convention the portal water-balance route and `setPowerBill`
 * use: a bill for the current month replaces `current_*_bill`; a bill for an
 * earlier month is carried into `*_arrears` so it is never lost. Utility money
 * never touches `monthlyRent` or any commission field.
 */
async function applyTenantUtilityCharge(input: {
  tenant: typeof tenants.$inferSelect;
  kind: UtilityKind;
  amount: number;
  billingMonth: string;
}): Promise<{ carriedArrears: number }> {
  const { tenant, kind, billingMonth } = input;
  const amount = Math.round((Number(input.amount) || 0) * 100) / 100;

  if (kind === "water") {
    const previousCurrent = Number(tenant.currentWaterBill) || 0;
    const sameMonth = tenant.waterBillingMonth === billingMonth;
    const carriedArrears = sameMonth
      ? Number(tenant.waterArrears) || 0
      : Math.round(
          ((Number(tenant.waterArrears) || 0) + previousCurrent) * 100
        ) / 100;

    await db
      .update(tenants)
      .set({
        currentWaterBill: amount,
        waterArrears: carriedArrears,
        waterBillingMonth: billingMonth,
        updatedAt: new Date(),
      })
      .where(and(eq(tenants.id, tenant.id), eq(tenants.agencyId, tenant.agencyId)));
    return { carriedArrears };
  }

  const previousCurrent = Number(tenant.currentPowerBill) || 0;
  const sameMonth = tenant.powerBillingMonth === billingMonth;
  const carriedArrears = sameMonth
    ? Number(tenant.powerArrears) || 0
    : Math.round(((Number(tenant.powerArrears) || 0) + previousCurrent) * 100) /
      100;

  await db
    .update(tenants)
    .set({
      currentPowerBill: amount,
      powerArrears: carriedArrears,
      powerBillingMonth: billingMonth,
      updatedAt: new Date(),
    })
    .where(and(eq(tenants.id, tenant.id), eq(tenants.agencyId, tenant.agencyId)));
  return { carriedArrears };
}

/* ------------------------------------------------------------------------- */
/* Shared master bills                                                       */
/* ------------------------------------------------------------------------- */

/**
 * Captures a plot's shared master bill (water `shared_master_meter` or KPLC
 * `postpaid_shared_split`) for one billing period, splits it across the
 * units actually on the shared meter with an exact, rounding-reconciled
 * formula, persists both the period row and every unit's share, and charges
 * each share to the tenant's pass-through columns.
 *
 * Units whose per-unit override takes them off the shared meter (own submeter,
 * individual postpaid, prepaid token) are excluded from the split — and any
 * stale share still sitting as their current bill for this period is unwound
 * so they are never double-charged.
 */
export async function saveSharedUtilityBill(input: {
  agencyId: string;
  plotId: string;
  kind: UtilityKind;
  billingPeriod: string;
  masterTotal: number;
  masterPrevReading?: number | null;
  masterCurrReading?: number | null;
  splitMethod?: SplitMethod;
  /** Custom occupant weights keyed by tenantId (equal split ignores these). */
  weights?: Record<string, number>;
  kplcAccountNo?: string;
  kplcMeterNo?: string;
  dueDate?: string;
  rawSms?: string;
  source?: "manual" | "sms";
  actorName: string;
  actorRole?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  period?: typeof utilityBillPeriods.$inferSelect;
  shares?: ReturnType<typeof splitUtilityShares>["shares"];
  formula?: string;
  /** Units NOT on the shared meter (per-unit overrides) — never charged a share. */
  excluded?: Array<{ tenantId: string; unitNumber: string; mode: UtilityBillingMode }>;
}> {
  const mode: UtilityBillingMode =
    input.kind === "water" ? "shared_master_meter" : "postpaid_shared_split";

  const [plot] = await db
    .select()
    .from(plots)
    .where(and(eq(plots.id, input.plotId), eq(plots.agencyId, input.agencyId)))
    .limit(1);
  if (!plot) return { ok: false, error: "Plot not found in this agency." };

  const masterTotal = Math.round((Number(input.masterTotal) || 0) * 100) / 100;
  if (masterTotal <= 0) {
    return { ok: false, error: "The master bill total must be greater than zero." };
  }
  if (
    input.masterPrevReading !== undefined &&
    input.masterCurrReading !== undefined &&
    input.masterPrevReading !== null &&
    input.masterCurrReading !== null &&
    input.masterCurrReading < input.masterPrevReading
  ) {
    return { ok: false, error: "Master current reading is below the previous reading." };
  }

  const billingPeriod = /^\d{4}-\d{2}$/.test(input.billingPeriod)
    ? input.billingPeriod
    : getCurrentPeriod();

  // Every active unit's full row (billing columns + mode overrides + refs).
  const tenantRows = await db
    .select()
    .from(tenants)
    .where(
      and(
        eq(tenants.agencyId, input.agencyId),
        eq(tenants.plotId, input.plotId),
        eq(tenants.status, "active")
      )
    )
    .orderBy(tenants.unitNumber);

  if (tenantRows.length === 0) {
    return {
      ok: false,
      error: "This plot has no occupied units — a shared bill cannot be split.",
    };
  }

  // Only units actually on the shared meter receive a share: a per-unit
  // override (own submeter / individual postpaid / prepaid token) puts the
  // unit off the master meter, so it is billed on its own — or not at all
  // (prepaid) — and must never be charged a share here.
  const onSharedMeter = (row: (typeof tenantRows)[number]) =>
    isOnSharedMeter(
      input.kind,
      input.kind === "water" ? plot.waterMode : plot.powerMode,
      input.kind === "water" ? row.waterModeOverride : row.powerModeOverride
    );
  const occupied = tenantRows.filter(onSharedMeter);
  const excluded = tenantRows.filter((row) => !onSharedMeter(row));

  if (occupied.length === 0) {
    return {
      ok: false,
      error:
        "Every occupied unit overrides the shared meter mode on this plot (individual / prepaid) — there is no unit on the shared meter to split the bill across.",
    };
  }

  const splitMethod: SplitMethod = input.splitMethod === "custom" ? "custom" : "equal";
  const split = splitUtilityShares({
    total: masterTotal,
    method: splitMethod,
    units: occupied.map((unit) => ({
      tenantId: unit.id,
      label: `Unit ${unit.unitNumber || unit.fullName}`,
      weight: input.weights?.[unit.id],
    })),
  });

  const now = new Date();

  // A unit that dropped OFF the shared meter since the last capture may still
  // be carrying its old share as the current bill for this period — unwind it
  // so the unit is not charged twice. Never touched otherwise: a share with an
  // attached M-Pesa proof keeps its row (money evidence is never deleted), and
  // a share already rolled into arrears stays in history for manual review.
  for (const row of excluded) {
    const [stale] = await db
      .select()
      .from(utilityUnitBills)
      .where(
        and(
          eq(utilityUnitBills.agencyId, input.agencyId),
          eq(utilityUnitBills.tenantId, row.id),
          eq(utilityUnitBills.kind, input.kind),
          eq(utilityUnitBills.billingPeriod, billingPeriod)
        )
      )
      .limit(1);
    if (!stale || stale.mode !== mode) continue;
    if ((Number(stale.paidAmount) || 0) > 0) continue;
    const currentMonth =
      input.kind === "water" ? row.waterBillingMonth : row.powerBillingMonth;
    if (currentMonth !== billingPeriod) continue;

    await db
      .delete(utilityUnitBills)
      .where(
        and(
          eq(utilityUnitBills.id, stale.id),
          eq(utilityUnitBills.agencyId, input.agencyId)
        )
      );
    await db
      .update(tenants)
      .set(
        input.kind === "water"
          ? { currentWaterBill: 0, updatedAt: now }
          : { currentPowerBill: 0, updatedAt: now }
      )
      .where(and(eq(tenants.id, row.id), eq(tenants.agencyId, input.agencyId)));
  }
  const periodValues = {
    agencyId: input.agencyId,
    plotId: input.plotId,
    kind: input.kind,
    billingPeriod,
    mode,
    masterTotal,
    masterPrevReading: input.masterPrevReading ?? null,
    masterCurrReading: input.masterCurrReading ?? null,
    splitMethod,
    kplcAccountNo: (input.kplcAccountNo ?? "").slice(0, 60),
    kplcMeterNo: (input.kplcMeterNo ?? "").slice(0, 60),
    dueDate: (input.dueDate ?? "").slice(0, 20),
    source: input.source === "sms" ? "sms" : "manual",
    rawSms: (input.rawSms ?? "").slice(0, 4000),
    createdBy: input.actorName,
    updatedAt: now,
  };

  const [period] = await db
    .insert(utilityBillPeriods)
    .values({ id: `ubp-${crypto.randomUUID().slice(0, 12)}`, ...periodValues, createdAt: now })
    .onConflictDoUpdate({
      target: [
        utilityBillPeriods.agencyId,
        utilityBillPeriods.plotId,
        utilityBillPeriods.kind,
        utilityBillPeriods.billingPeriod,
      ],
      set: periodValues,
    })
    .returning();

  for (const unit of occupied) {
    const share = split.shares.find((row) => row.tenantId === unit.id);
    if (!share) continue;
    const tenant = unit;

    const unitValues = {
      agencyId: input.agencyId,
      plotId: input.plotId,
      tenantId: unit.id,
      kind: input.kind,
      billingPeriod,
      mode,
      meterNo:
        input.kind === "power"
          ? (input.kplcMeterNo ?? "").slice(0, 60)
          : (tenant.waterMeterNo ?? "").slice(0, 60),
      accountNo:
        input.kind === "power"
          ? (input.kplcAccountNo ?? tenant.powerAccountNo ?? "").slice(0, 60)
          : (tenant.waterAccountNo ?? "").slice(0, 60),
      prevReading: input.masterPrevReading ?? null,
      currReading: input.masterCurrReading ?? null,
      unitsConsumed:
        input.masterPrevReading != null && input.masterCurrReading != null
          ? Math.round((input.masterCurrReading - input.masterPrevReading) * 1000) /
            1000
          : 0,
      ratePerUnit: 0,
      amount: share.share,
      splitFormula: split.formula,
      weight: share.weight,
      dueDate: (input.dueDate ?? "").slice(0, 20),
      createdBy: input.actorName,
      updatedAt: now,
    };

    await db
      .insert(utilityUnitBills)
      .values({
        id: `uub-${crypto.randomUUID().slice(0, 12)}`,
        ...unitValues,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: [
          utilityUnitBills.agencyId,
          utilityUnitBills.tenantId,
          utilityUnitBills.kind,
          utilityUnitBills.billingPeriod,
        ],
        set: unitValues,
      });

    await applyTenantUtilityCharge({
      tenant,
      kind: input.kind,
      amount: share.share,
      billingMonth: billingPeriod,
    });
  }

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: `utility.${input.kind}_shared_bill_set`,
    entityType: "plot",
    entityId: input.plotId,
    summary: `${input.kind === "water" ? "Water" : "KPLC"} shared bill for ${plot.name} (${billingPeriod}) set to ${formatKES(masterTotal)} — ${split.formula}.`,
    metadata: {
      billingPeriod,
      masterTotal,
      splitMethod,
      unitCount: split.unitCount,
      excludedUnits: excluded.map((row) => row.unitNumber || row.fullName),
      formula: split.formula,
      source: input.source ?? "manual",
    },
  });

  return {
    ok: true,
    period,
    shares: split.shares,
    formula: split.formula,
    excluded: excluded.map((row) => ({
      tenantId: row.id,
      unitNumber: row.unitNumber,
      mode:
        input.kind === "water"
          ? effectiveWaterMode(plot.waterMode, row.waterModeOverride)
          : effectivePowerMode(plot.powerMode, row.powerModeOverride),
    })),
  };
}

/* ------------------------------------------------------------------------- */
/* Per-unit readings (submeter / postpaid individual)                        */
/* ------------------------------------------------------------------------- */

/**
 * Saves one unit's meter reading and derives the charge: `units × rate`, or a
 * direct bill amount when no rate is configured. Reference columns (water
 * submeter no, KPLC account/meter) are persisted with the reading so the
 * end-of-month reading sheet always has them.
 */
export async function saveUnitUtilityReading(input: {
  agencyId: string;
  tenantId: string;
  kind: UtilityKind;
  billingPeriod: string;
  prevReading?: number | null;
  currReading?: number | null;
  ratePerUnit?: number;
  /** Direct bill amount, used when no rate/reading computation applies. */
  amount?: number;
  meterNo?: string;
  accountNo?: string;
  dueDate?: string;
  actorName: string;
  actorRole?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  unitBill?: typeof utilityUnitBills.$inferSelect;
  snapshot?: TenantBillSnapshot;
}> {
  const [row] = await db
    .select({ tenant: tenants, plot: plots })
    .from(tenants)
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .where(and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId)))
    .limit(1);
  if (!row) return { ok: false, error: "Tenant not found in this agency." };
  const { tenant, plot } = row;

  const mode =
    input.kind === "water"
      ? effectiveWaterMode(plot.waterMode, tenant.waterModeOverride)
      : effectivePowerMode(plot.powerMode, tenant.powerModeOverride);

  if (input.kind === "power" && isPrepaidPowerMode(mode)) {
    return {
      ok: false,
      error:
        "This unit is on prepaid token — record the token meter number as a reference instead of a reading.",
    };
  }

  // Shared-meter units are billed from the plot's master capture, never from a
  // per-unit reading: a reading here would overwrite (or double-charge) the
  // unit's split share.
  if (mode === "shared_master_meter" || mode === "postpaid_shared_split") {
    return {
      ok: false,
      error:
        input.kind === "water"
          ? "This unit is on the plot's shared master meter — capture the master water bill for the plot instead of a per-unit reading."
          : "This unit is on the plot's shared KPLC postpaid meter — capture the master KPLC bill for the plot instead of a per-unit reading.",
    };
  }

  const prev =
    input.prevReading === undefined || input.prevReading === null
      ? null
      : Number(input.prevReading);
  const curr =
    input.currReading === undefined || input.currReading === null
      ? null
      : Number(input.currReading);

  if ((prev === null) !== (curr === null)) {
    return {
      ok: false,
      error: "Provide both previous and current readings, or neither.",
    };
  }
  if (prev !== null && curr !== null && curr < prev) {
    return { ok: false, error: "Current reading is below the previous reading." };
  }

  const rate = Math.max(0, Math.round((Number(input.ratePerUnit) || 0) * 10000) / 10000);
  const unitsConsumed =
    prev !== null && curr !== null
      ? Math.round((curr - prev) * 1000) / 1000
      : 0;

  let amount = 0;
  if (rate > 0 && unitsConsumed > 0) {
    amount = Math.round(unitsConsumed * rate * 100) / 100;
  } else if (input.amount !== undefined) {
    amount = Math.round((Number(input.amount) || 0) * 100) / 100;
  } else if (rate > 0 && unitsConsumed === 0) {
    return {
      ok: false,
      error: "Units consumed is zero — enter a direct bill amount instead.",
    };
  } else {
    return {
      ok: false,
      error: "Enter a rate per unit (with readings) or a direct bill amount.",
    };
  }
  if (amount < 0) return { ok: false, error: "The bill amount cannot be negative." };

  const billingPeriod = /^\d{4}-\d{2}$/.test(input.billingPeriod)
    ? input.billingPeriod
    : getCurrentPeriod();
  const now = new Date();

  // Persist the unit's meter/account references alongside the reading.
  const tenantPatch: Partial<typeof tenants.$inferInsert> = { updatedAt: now };
  if (input.meterNo !== undefined) {
    const meterNo = input.meterNo.slice(0, 60);
    if (input.kind === "water") tenantPatch.waterMeterNo = meterNo;
    else tenantPatch.powerMeterNo = meterNo;
  }
  if (input.kind === "power" && input.accountNo !== undefined) {
    tenantPatch.powerAccountNo = input.accountNo.slice(0, 60);
  }
  if (input.kind === "water" && input.accountNo !== undefined) {
    tenantPatch.waterAccountNo = input.accountNo.slice(0, 60);
  }
  if (Object.keys(tenantPatch).length > 1) {
    await db
      .update(tenants)
      .set(tenantPatch)
      .where(and(eq(tenants.id, tenant.id), eq(tenants.agencyId, input.agencyId)));
  }

  const unitValues = {
    agencyId: input.agencyId,
    plotId: tenant.plotId,
    tenantId: tenant.id,
    kind: input.kind,
    billingPeriod,
    mode,
    meterNo: (input.meterNo ?? (input.kind === "water" ? tenant.waterMeterNo : tenant.powerMeterNo) ?? "").slice(0, 60),
    accountNo: (input.accountNo ?? (input.kind === "water" ? tenant.waterAccountNo : tenant.powerAccountNo) ?? "").slice(0, 60),
    prevReading: prev,
    currReading: curr,
    unitsConsumed,
    ratePerUnit: rate,
    amount,
    splitFormula:
      rate > 0 && unitsConsumed > 0
        ? `${unitsConsumed} units × ${formatKESDecimal(rate)} = ${formatKESDecimal(amount)}`
        : "",
    weight: 1,
    dueDate: (input.dueDate ?? "").slice(0, 20),
    createdBy: input.actorName,
    updatedAt: now,
  };

  const [unitBill] = await db
    .insert(utilityUnitBills)
    .values({
      id: `uub-${crypto.randomUUID().slice(0, 12)}`,
      ...unitValues,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: [
        utilityUnitBills.agencyId,
        utilityUnitBills.tenantId,
        utilityUnitBills.kind,
        utilityUnitBills.billingPeriod,
      ],
      set: unitValues,
    })
    .returning();

  await applyTenantUtilityCharge({
    tenant,
    kind: input.kind,
    amount,
    billingMonth: billingPeriod,
  });

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: `utility.${input.kind}_reading_set`,
    entityType: "tenant",
    entityId: tenant.id,
    summary: `${input.kind === "water" ? "Water" : "Power"} reading for ${tenant.fullName} (${tenant.unitNumber}, ${billingPeriod}) saved — ${unitsConsumed} units → ${formatKES(amount)}.`,
    metadata: {
      billingPeriod,
      prevReading: prev,
      currReading: curr,
      unitsConsumed,
      ratePerUnit: rate,
      amount,
      mode,
    },
  });

  const snapshot = await tenantBillSnapshot({
    agencyId: input.agencyId,
    tenantId: tenant.id,
    billingPeriod,
  });

  return { ok: true, unitBill, snapshot: snapshot ?? undefined };
}

/* ------------------------------------------------------------------------- */
/* Prepaid token reference                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Records a prepaid KPLC token meter number as a unit reference ONLY. No bill,
 * no arrears, no payment-proof path — the snapshot already treats prepaid
 * units as reference-only, and this write never touches money columns.
 */
export async function setPrepaidTokenReference(input: {
  agencyId: string;
  tenantId: string;
  meterNo: string;
  actorName: string;
  actorRole?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const [row] = await db
    .select({ tenant: tenants, plot: plots })
    .from(tenants)
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .where(and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId)))
    .limit(1);
  if (!row) return { ok: false, error: "Tenant not found in this agency." };

  // The reference-only contract: only prepaid-token units carry a token meter
  // as a note. On a postpaid unit the meter number belongs to the bill, so it
  // is written through the billing path instead.
  const powerMode = effectivePowerMode(row.plot.powerMode, row.tenant.powerModeOverride);
  if (!isPrepaidPowerMode(powerMode)) {
    return {
      ok: false,
      error:
        "This unit is not on prepaid token mode — set the meter number on its postpaid bill instead.",
    };
  }

  const [updated] = await db
    .update(tenants)
    .set({
      powerMeterNo: (input.meterNo ?? "").trim().slice(0, 60),
      updatedAt: new Date(),
    })
    .where(and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId)))
    .returning({ id: tenants.id, fullName: tenants.fullName, unitNumber: tenants.unitNumber });

  if (!updated) return { ok: false, error: "Tenant not found in this agency." };

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: "utility.prepaid_reference_set",
    entityType: "tenant",
    entityId: updated.id,
    summary: `Prepaid token meter ${input.meterNo || "cleared"} recorded as reference for ${updated.fullName} (${updated.unitNumber}) — no billing.`,
    metadata: { meterNo: input.meterNo ?? "" },
  });
  return { ok: true };
}

/* ------------------------------------------------------------------------- */
/* M-Pesa payment proofs                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Attaches a pasted M-Pesa confirmation SMS to a water or postpaid-power bill.
 *
 * Rules:
 *   • prepaid-token power units are excluded (no proof collection);
 *   • a tx_code already used anywhere in the agency is rejected as `duplicate`
 *     (pre-checked, then enforced again by the partial unique index);
 *   • the verdict against the billed amount is one of verified_full /
 *     partial_payment / overpaid / amount_mismatch;
 *   • the destination account + M-Pesa code are saved on the bill row (and on
 *     the append-only proof log) as proof, for the receipt and the audit.
 */
export async function attachUtilityPaymentProof(input: {
  agencyId: string;
  tenantId: string;
  kind: UtilityKind;
  billingPeriod: string;
  rawSms: string;
  expectedAmount?: number | null;
  actorName: string;
  actorRole?: string;
}): Promise<{
  ok: boolean;
  status?: ProofStatus;
  error?: string;
  code?: string;
  unitBill?: typeof utilityUnitBills.$inferSelect;
}> {
  const [row] = await db
    .select({ tenant: tenants, plot: plots })
    .from(tenants)
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .where(and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId)))
    .limit(1);
  if (!row) return { ok: false, error: "Tenant not found in this agency." };
  const { tenant, plot } = row;

  const powerMode = effectivePowerMode(plot.powerMode, tenant.powerModeOverride);
  if (input.kind === "power" && isPrepaidPowerMode(powerMode)) {
    return {
      ok: false,
      status: "amount_mismatch",
      code: "PREPAID_EXCLUDED",
      error:
        "Prepaid token units are excluded from utility payment-proof collection.",
    };
  }

  const parsed = parseUtilityProofSms(input.rawSms);
  if (!parsed) {
    return {
      ok: false,
      code: "PARSE_FAILED",
      error: "Could not read an M-Pesa transaction code from that message.",
    };
  }

  const billingPeriod = /^\d{4}-\d{2}$/.test(input.billingPeriod)
    ? input.billingPeriod
    : getCurrentPeriod();

  // Duplicate guard #1: same M-Pesa code already credited in this agency.
  const existingProof = await db
    .select({ id: utilityPaymentProofs.id, status: utilityPaymentProofs.status })
    .from(utilityPaymentProofs)
    .where(
      and(
        eq(utilityPaymentProofs.agencyId, input.agencyId),
        eq(utilityPaymentProofs.txCode, parsed.txCode)
      )
    )
    .limit(1);
  if (existingProof.length) {
    return {
      ok: false,
      status: "duplicate",
      code: "DUPLICATE",
      error: `M-Pesa code ${parsed.txCode} was already recorded in this workspace.`,
    };
  }

  // The bill this proof settles — created on the fly when the charge was set
  // through the legacy single-bill path (set_power) with no reading row yet.
  let [unitBill] = await db
    .select()
    .from(utilityUnitBills)
    .where(
      and(
        eq(utilityUnitBills.agencyId, input.agencyId),
        eq(utilityUnitBills.tenantId, tenant.id),
        eq(utilityUnitBills.kind, input.kind),
        eq(utilityUnitBills.billingPeriod, billingPeriod)
      )
    )
    .limit(1);

  if (!unitBill) {
    const storedAmount =
      input.kind === "water"
        ? tenant.waterBillingMonth === billingPeriod
          ? Number(tenant.currentWaterBill) || 0
          : 0
        : tenant.powerBillingMonth === billingPeriod
          ? Number(tenant.currentPowerBill) || 0
          : 0;
    if (storedAmount <= 0) {
      return {
        ok: false,
        code: "NO_BILL",
        error: `No ${input.kind} bill is recorded for ${billingPeriod} to attach this proof to.`,
      };
    }
    const now = new Date();
    const [created] = await db
      .insert(utilityUnitBills)
      .values({
        id: `uub-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: input.agencyId,
        plotId: tenant.plotId,
        tenantId: tenant.id,
        kind: input.kind,
        billingPeriod,
        mode:
          input.kind === "water"
            ? effectiveWaterMode(plot.waterMode, tenant.waterModeOverride)
            : powerMode,
        amount: Math.round(storedAmount * 100) / 100,
        createdBy: input.actorName,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          utilityUnitBills.agencyId,
          utilityUnitBills.tenantId,
          utilityUnitBills.kind,
          utilityUnitBills.billingPeriod,
        ],
        set: { updatedAt: now },
      })
      .returning();
    unitBill = created;
  }

  const classification = classifyUtilityProof({
    billedAmount: Number(unitBill.amount) || 0,
    paidBefore: Number(unitBill.paidAmount) || 0,
    proofAmount: parsed.amount,
    expectedAmount: input.expectedAmount ?? null,
  });

  // Non-positive amounts are not creditable — rejected, never silently kept.
  if (parsed.amount <= 0) {
    return {
      ok: false,
      status: "amount_mismatch",
      code: "BAD_AMOUNT",
      error: "The message did not contain a payable amount.",
    };
  }

  const now = new Date();
  const proofId = `upp-${crypto.randomUUID().slice(0, 12)}`;
  try {
    await db.insert(utilityPaymentProofs).values({
      id: proofId,
      agencyId: input.agencyId,
      unitBillId: unitBill.id,
      plotId: tenant.plotId,
      tenantId: tenant.id,
      kind: input.kind,
      billingPeriod,
      txCode: parsed.txCode,
      amount: parsed.amount,
      payerName: parsed.payerName.slice(0, 80),
      destinationAccount: parsed.destinationAccount.slice(0, 80),
      paidAt: parsed.paidAt,
      rawSms: input.rawSms.slice(0, 4000),
      messageHash: parsed.messageHash,
      status: classification.status,
      createdBy: input.actorName,
      createdAt: now,
    });
  } catch (error) {
    // Duplicate guard #2: the partial unique index fired (race with another
    // paste of the same confirmation).
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code?: string }).code)
        : "";
    if (code === "23505") {
      return {
        ok: false,
        status: "duplicate",
        code: "DUPLICATE",
        error: `M-Pesa code ${parsed.txCode} was already recorded in this workspace.`,
      };
    }
    throw error;
  }

  const updated = await db
    .update(utilityUnitBills)
    .set({
      paidAmount: classification.paidTotal,
      txCode: parsed.txCode.slice(0, 40),
      destinationAccount: parsed.destinationAccount.slice(0, 80),
      payerName: parsed.payerName.slice(0, 80),
      paidAt: parsed.paidAt,
      proofStatus: classification.status,
      updatedAt: now,
    })
    .where(
      and(
        eq(utilityUnitBills.id, unitBill.id),
        eq(utilityUnitBills.agencyId, input.agencyId)
      )
    )
    .returning();

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: `utility.${input.kind}_payment_proof`,
    entityType: "tenant",
    entityId: tenant.id,
    summary: `M-Pesa proof ${parsed.txCode} (${formatKES(parsed.amount)}) attached to ${tenant.fullName}'s ${input.kind} bill for ${billingPeriod} — ${classification.status}.`,
    metadata: {
      billingPeriod,
      txCode: parsed.txCode,
      amount: parsed.amount,
      destinationAccount: parsed.destinationAccount,
      billedAmount: Number(unitBill.amount) || 0,
      paidTotal: classification.paidTotal,
      status: classification.status,
    },
  });

  return { ok: true, status: classification.status, unitBill: updated[0] ?? unitBill };
}

/* ------------------------------------------------------------------------- */
/* Reads for the utilities API                                               */
/* ------------------------------------------------------------------------- */

/** Period captures (shared bills) for one plot, both kinds, one period. */
export async function loadPlotUtilityPeriods(input: {
  agencyId: string;
  plotId: string;
  billingPeriod: string;
}): Promise<{
  water: typeof utilityBillPeriods.$inferSelect | null;
  power: typeof utilityBillPeriods.$inferSelect | null;
}> {
  const rows = await db
    .select()
    .from(utilityBillPeriods)
    .where(
      and(
        eq(utilityBillPeriods.agencyId, input.agencyId),
        eq(utilityBillPeriods.plotId, input.plotId),
        eq(utilityBillPeriods.billingPeriod, input.billingPeriod)
      )
    );
  return {
    water: rows.find((row) => row.kind === "water") ?? null,
    power: rows.find((row) => row.kind === "power") ?? null,
  };
}

/** Per-unit bill rows (readings, shares, proofs) for one plot + period. */
export async function loadPlotUnitBills(input: {
  agencyId: string;
  plotId: string;
  billingPeriod: string;
}): Promise<typeof utilityUnitBills.$inferSelect[]> {
  return db
    .select()
    .from(utilityUnitBills)
    .where(
      and(
        eq(utilityUnitBills.agencyId, input.agencyId),
        eq(utilityUnitBills.plotId, input.plotId),
        eq(utilityUnitBills.billingPeriod, input.billingPeriod)
      )
    );
}

/** Dispatch status rows for a set of tenants in one period. */
export async function loadUtilityDispatches(input: {
  agencyId: string;
  tenantIds: string[];
  billingPeriod: string;
}): Promise<typeof utilityBillDispatches.$inferSelect[]> {
  if (input.tenantIds.length === 0) return [];
  return db
    .select()
    .from(utilityBillDispatches)
    .where(
      and(
        eq(utilityBillDispatches.agencyId, input.agencyId),
        inArray(utilityBillDispatches.tenantId, input.tenantIds),
        eq(utilityBillDispatches.billingPeriod, input.billingPeriod)
      )
    );
}

/* ------------------------------------------------------------------------- */
/* Instant tenant utility bill dispatch                                      */
/* ------------------------------------------------------------------------- */

export interface TenantUtilityDispatch {
  message: string;
  templateParameters: string[];
  sections: UtilityBillSectionInput[];
  totalDue: number;
}

/**
 * Builds the itemized utility bill message for one tenant + period: every
 * section that actually has money due (shared split, individual reading or
 * arrears), with exact payment instructions. Prepaid power never appears.
 * Returns `null` when the tenant owes nothing on utilities for the period.
 */
export async function buildTenantUtilityDispatch(input: {
  agencyId: string;
  tenantId: string;
  billingPeriod: string;
}): Promise<{ ok: boolean; error?: string; dispatch?: TenantUtilityDispatch }> {
  const snapshot = await tenantBillSnapshot({
    agencyId: input.agencyId,
    tenantId: input.tenantId,
    billingPeriod: input.billingPeriod,
  });
  if (!snapshot) return { ok: false, error: "Tenant not found in this agency." };

  const [tenant, plot, agency] = await Promise.all([
    db
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId)))
      .limit(1),
    db
      .select()
      .from(plots)
      .where(and(eq(plots.id, snapshot.plotId), eq(plots.agencyId, input.agencyId)))
      .limit(1),
    db
      .select({
        name: agencies.name,
        phone: agencies.phone,
        paybillNumber: agencies.paybillNumber,
      })
      .from(agencies)
      .where(eq(agencies.id, input.agencyId))
      .limit(1),
  ]);
  if (!tenant.length || !plot.length) {
    return { ok: false, error: "Tenant or plot not found in this agency." };
  }
  const t = tenant[0];
  const p = plot[0];
  const a = agency[0];

  const [unitBills, periods] = await Promise.all([
    db
      .select()
      .from(utilityUnitBills)
      .where(
        and(
          eq(utilityUnitBills.agencyId, input.agencyId),
          eq(utilityUnitBills.tenantId, t.id),
          eq(utilityUnitBills.billingPeriod, input.billingPeriod)
        )
      ),
    loadPlotUtilityPeriods({
      agencyId: input.agencyId,
      plotId: snapshot.plotId,
      billingPeriod: input.billingPeriod,
    }),
  ]);
  const waterBill = unitBills.find((row) => row.kind === "water") ?? null;
  const powerBill = unitBills.find((row) => row.kind === "power") ?? null;

  const sections: UtilityBillSectionInput[] = [];

  // Water section — billed when this period's share/reading or arrears > 0.
  const waterAmount = waterBill
    ? Number(waterBill.amount) || 0
    : snapshot.water.currentBill;
  const waterArrears = snapshot.water.arrears;
  if (waterAmount > 0 || waterArrears > 0) {
    sections.push({
      kind: "water",
      mode: snapshot.waterMode,
      amount: waterAmount,
      arrears: waterArrears,
      billingPeriod: input.billingPeriod,
      masterTotal:
        snapshot.waterMode === "shared_master_meter" && periods.water
          ? Number(periods.water.masterTotal) || 0
          : undefined,
      splitFormula: waterBill?.splitFormula || undefined,
      accountNo: t.waterAccountNo || p.waterPaybillAccountNo || "",
      meterNo: t.waterMeterNo || "",
      prevReading: waterBill?.prevReading ?? null,
      currReading: waterBill?.currReading ?? null,
      unitsConsumed: Number(waterBill?.unitsConsumed) || 0,
      ratePerUnit: Number(waterBill?.ratePerUnit) || 0,
      dueDate: waterBill?.dueDate || undefined,
      paybillBusinessNo: p.waterPaybillBusinessNo || a?.paybillNumber || "",
      paybillAccountNo: p.waterPaybillAccountNo || "",
      tenantAccountNo: t.waterAccountNo || "",
      fallbackAccountLabel: t.unitNumber || t.fullName,
    });
  }

  // Power section — skipped entirely for prepaid reference-only units.
  if (!snapshot.power.referenceOnly) {
    const powerAmount = powerBill
      ? Number(powerBill.amount) || 0
      : snapshot.power.currentBill;
    const powerArrears = snapshot.power.arrears;
    if (powerAmount > 0 || powerArrears > 0) {
      sections.push({
        kind: "power",
        mode: snapshot.powerMode,
        amount: powerAmount,
        arrears: powerArrears,
        billingPeriod: input.billingPeriod,
        masterTotal:
          snapshot.powerMode === "postpaid_shared_split" && periods.power
            ? Number(periods.power.masterTotal) || 0
            : undefined,
        splitFormula: powerBill?.splitFormula || undefined,
        accountNo: powerBill?.accountNo || t.powerAccountNo || "",
        meterNo: powerBill?.meterNo || t.powerMeterNo || "",
        prevReading: powerBill?.prevReading ?? null,
        currReading: powerBill?.currReading ?? null,
        unitsConsumed: Number(powerBill?.unitsConsumed) || 0,
        ratePerUnit: Number(powerBill?.ratePerUnit) || 0,
        dueDate: powerBill?.dueDate || undefined,
        paybillBusinessNo: KPLC_POSTPAID_PAYBILL,
        paybillAccountNo: powerBill?.accountNo || t.powerAccountNo || "",
      });
    }
  }

  if (sections.length === 0) {
    return {
      ok: false,
      error: "This tenant has no utility charges for that billing period.",
    };
  }

  const messageInput: UtilityBillMessageInput = {
    agencyName: a?.name || "Your Managing Agency",
    agencyPhone: a?.phone || "",
    tenantName: t.fullName,
    unitNumber: t.unitNumber,
    plotName: p.name,
    sections,
  };
  const message = buildUtilityBillMessage(messageInput);
  const totalDue = sections.reduce(
    (sum, section) =>
      sum +
      Math.max(0, Number(section.amount) || 0) +
      Math.max(0, Number(section.arrears) || 0),
    0
  );

  return {
    ok: true,
    dispatch: {
      message,
      templateParameters: buildUtilityTemplateParameters(messageInput),
      sections,
      totalDue: Math.round(totalDue * 100) / 100,
    },
  };
}

/**
 * Upserts the per-tenant, per-period dispatch status: first successful send →
 * `sent`, any later send → `resent`, with the exact body kept for re-copy.
 */
export async function recordUtilityDispatch(input: {
  agencyId: string;
  plotId: string;
  tenantId: string;
  billingPeriod: string;
  channel: string;
  messageBody: string;
  delivered: boolean;
}): Promise<typeof utilityBillDispatches.$inferSelect | null> {
  const [existing] = await db
    .select()
    .from(utilityBillDispatches)
    .where(
      and(
        eq(utilityBillDispatches.agencyId, input.agencyId),
        eq(utilityBillDispatches.tenantId, input.tenantId),
        eq(utilityBillDispatches.billingPeriod, input.billingPeriod)
      )
    )
    .limit(1);

  const now = new Date();
  const dispatchedAt = input.delivered ? now.toISOString() : (existing?.dispatchedAt ?? "");  const status = !input.delivered
    ? existing?.status ?? "unsent"
    : (existing?.dispatchCount ?? 0) > 0
      ? "resent"
      : "sent";

  const values = {
    agencyId: input.agencyId,
    plotId: input.plotId,
    tenantId: input.tenantId,
    billingPeriod: input.billingPeriod,
    status,
    channel: input.channel.slice(0, 20),
    dispatchCount: input.delivered
      ? (existing?.dispatchCount ?? 0) + 1
      : (existing?.dispatchCount ?? 0),
    dispatchedAt,
    messageBody: input.messageBody.slice(0, 8000),
    updatedAt: now,
  };

  const [row] = await db
    .insert(utilityBillDispatches)
    .values({ id: `ubd-${crypto.randomUUID().slice(0, 12)}`, ...values, createdAt: now })
    .onConflictDoUpdate({
      target: [
        utilityBillDispatches.agencyId,
        utilityBillDispatches.tenantId,
        utilityBillDispatches.billingPeriod,
      ],
      set: values,
    })
    .returning();

  return row ?? null;
}
