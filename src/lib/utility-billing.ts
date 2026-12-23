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
 * Metering modes decide HOW a utility is billed, per plot with a per-unit
 * override:
 *
 *   water: shared_master_meter   — one master bill split across occupied units
 *          individual_submeter   — per-unit meter readings × rate
 *
 * Since migration 0015 a water charge is also captured in one of two ENTRY
 * modes (`water_billing_mode`, per plot with a per-unit override):
 *   `direct`  — Direct Amount/Arrears (default): type the arrears B/F and
 *               the monthly charge straight onto the account
 *               (`setWaterBillDirect`), no readings needed
 *   `metered` — Meter Reading Mode: Previous/Current readings × rate
 *               (`saveUnitUtilityReading` with both readings)
 * The entry mode is orthogonal to the metering mode above and is stamped on
 * the tenant (`water_current_mode`) whenever a bill is set, so the ledger
 * can show how the open bill was captured.
 *   power: individual_token      — each unit has its own KPLC prepaid token
 *                                  meter. Reference ONLY (token purchases are
 *                                  logged, never billed): excluded from monthly
 *                                  billing, arrears and proof collection
 *          shared_token_split    — one shared prepaid token meter: the period's
 *                                  total token spend is split across units
 *          individual_postpaid   — end-of-month KPLC bill per unit
 *          shared_postpaid_split — one KPLC bill split across units
 *
 * Legacy names (`prepaid_token`, `postpaid_individual`, `postpaid_shared_split`)
 * normalise onto these four (migration 0010 backfills stored rows).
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
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  plots,
  tenants,
  utilityBillDispatches,
  utilityBillPeriods,
  utilityPaymentProofs,
  utilityTokenLogs,
  utilityUnitBills,
} from "@/db/schema";
import { formatKES, formatKESDecimal, getCurrentPeriod } from "./format";
import { agencyPublicPhone } from "./platform-contact";
import { writeAuditLog } from "./audit";
import { billedAmount, chargeWater, loadWaterPaid, withNetWater } from "./water-balance";
import {
  computeWaterLedger,
  effectiveWaterEntryMode,
  isWaterEntryMode,
  normalizeWaterEntryMode,
  type WaterEntryMode,
} from "./water-billing";
import {
  classifyUtilityProof,
  destinationWarning,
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

/**
 * TRUE when the driver rejected the row with a unique violation (SQLSTATE
 * 23505). Drizzle wraps driver errors, so the code can sit on the error itself
 * or on its `cause` — both shapes are checked.
 */
function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; cause?: { code?: string } };
  return candidate?.code === "23505" || candidate?.cause?.code === "23505";
}

export type UtilityResponsibility = "tenant" | "landlord" | "agency";
export type UtilityKind = "water" | "power";

/* ------------------------------------------------------------------------- */
/* Metering modes                                                            */
/* ------------------------------------------------------------------------- */

export type WaterBillingMode = "shared_master_meter" | "individual_submeter";
export type PowerBillingMode =
  | "individual_token"
  | "shared_token_split"
  | "individual_postpaid"
  | "shared_postpaid_split";
export type UtilityBillingMode = WaterBillingMode | PowerBillingMode;

export const WATER_BILLING_MODES: WaterBillingMode[] = [
  "shared_master_meter",
  "individual_submeter",
];
export const POWER_BILLING_MODES: PowerBillingMode[] = [
  "individual_token",
  "shared_token_split",
  "individual_postpaid",
  "shared_postpaid_split",
];

/**
 * Legacy power-mode names, kept writable so an old client (or a row that
 * predates migration 0010) is still understood. Everything normalises to the
 * four canonical modes above; nothing is ever stored under a legacy name again.
 */
const LEGACY_POWER_MODE_ALIASES: Record<string, PowerBillingMode> = {
  prepaid_token: "individual_token",
  postpaid_individual: "individual_postpaid",
  postpaid_shared_split: "shared_postpaid_split",
};

export function isWaterBillingMode(value: unknown): value is WaterBillingMode {
  return (
    typeof value === "string" && (WATER_BILLING_MODES as string[]).includes(value)
  );
}

export function isPowerBillingMode(value: unknown): value is PowerBillingMode {
  return (
    typeof value === "string" &&
    ((POWER_BILLING_MODES as string[]).includes(value) ||
      value in LEGACY_POWER_MODE_ALIASES)
  );
}

/** Blank / legacy plot column → the behaviour the columns had before modes. */
export function normalizeWaterBillingMode(value: unknown): WaterBillingMode {
  return isWaterBillingMode(value) ? value : "individual_submeter";
}

/** Maps any stored/legacy power mode onto the four canonical modes. */
export function normalizePowerBillingMode(value: unknown): PowerBillingMode {
  if (typeof value === "string") {
    const alias = LEGACY_POWER_MODE_ALIASES[value];
    if (alias) return alias;
    if ((POWER_BILLING_MODES as string[]).includes(value)) {
      return value as PowerBillingMode;
    }
  }
  return "individual_postpaid";
}

/**
 * Per-unit override wins when set and valid; otherwise the plot mode. Both
 * sides normalise, so a legacy value (`prepaid_token`, `postpaid_individual`,
 * `postpaid_shared_split`) is always reported as its canonical mode.
 */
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
    ? normalizePowerBillingMode(override)
    : normalizePowerBillingMode(plotMode);
}

/**
 * An INDIVIDUAL prepaid token meter is reference-only: never billed, never in
 * arrears. A `shared_token_split` plot is different — the period's total token
 * spend is a real cost shared by the units, so it IS billed (as a split).
 */
export function isPrepaidPowerMode(mode: unknown): boolean {
  return normalizePowerBillingMode(mode) === "individual_token";
}

/** TRUE for the plot modes that bill from one master figure split by units. */
export function isSharedPowerMode(mode: unknown): boolean {
  const normalized = normalizePowerBillingMode(mode);
  return (
    normalized === "shared_postpaid_split" || normalized === "shared_token_split"
  );
}

/** TRUE for prepaid (token) power modes — individual reference or shared split. */
export function isTokenPowerMode(mode: unknown): boolean {
  const normalized = normalizePowerBillingMode(mode);
  return normalized === "individual_token" || normalized === "shared_token_split";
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
    : isSharedPowerMode(effectivePowerMode(plotMode, unitOverride));
}

export const UTILITY_BILLING_MODE_LABELS: Record<UtilityBillingMode, string> = {
  shared_master_meter: "Shared master meter (split)",
  individual_submeter: "Individual submeter",
  individual_token: "Prepaid token — own meter (reference only)",
  shared_token_split: "Prepaid token — shared meter (split)",
  individual_postpaid: "Postpaid individual",
  shared_postpaid_split: "Postpaid shared (split)",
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
   * Water only: the effective ENTRY mode (`direct` | `metered`) — plot
   * default plus the unit override. Empty for power.
   */
  entryMode?: string;
  /** Water only: the unit's stored entry-mode override ('' = plot default). */
  entryModeOverride?: string;
  /**
   * Water only: the entry mode that produced the open bill
   * ('direct' | 'metered' | 'shared' | ''). Falls back to the effective
   * entry mode when nothing has been stamped yet.
   */
  currentMode?: string;
  /** Water only: arrears B/F and current bill as billed (gross, pre-payment). */
  arrearsBf?: number;
  currentGross?: number;
  /** Water only: Water Paid applied to the open bills (incl. credit slice). */
  paidAmount?: number;
  /** Water only: overpayment held as credit against the next bill. */
  credit?: number;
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

  const { plot } = row;
  const [tenant] = await withNetWater(input.agencyId, [row.tenant]);
  const waterResponsibility = responsibilityFor(plot.waterResponsibility);
  const powerResponsibility = responsibilityFor(plot.powerResponsibility);
  const waterMode = effectiveWaterMode(plot.waterMode, tenant.waterModeOverride);
  const powerMode = effectivePowerMode(plot.powerMode, tenant.powerModeOverride);
  const prepaidPower = isPrepaidPowerMode(powerMode);

  const waterCurrent = Number(tenant.currentWaterBill) || 0;
  const waterArrears = Number(tenant.waterArrears) || 0;
  const powerCurrent = Number(tenant.currentPowerBill) || 0;
  const powerArrears = Number(tenant.powerArrears) || 0;

  // Gross billed figures + Water Paid for the ledger columns, from the RAW
  // columns (before withNetWater netted payments off them).
  const waterPaidTotal =
    (await loadWaterPaid(input.agencyId, [tenant.id])).get(tenant.id) ?? 0;
  const ledger = computeWaterLedger({
    currentWaterBill: Number(row.tenant.currentWaterBill) || 0,
    waterArrears: Number(row.tenant.waterArrears) || 0,
    waterPaidApplied: Number(row.tenant.waterPaidApplied) || 0,
    waterPaid: waterPaidTotal,
  });
  const entryMode = effectiveWaterEntryMode(
    plot.waterBillingMode,
    tenant.waterBillingModeOverride
  );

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
    entryMode,
    entryModeOverride: tenant.waterBillingModeOverride || "",
    currentMode: tenant.waterCurrentMode || entryMode,
    arrearsBf: ledger.arrearsBf,
    currentGross: ledger.currentBill,
    paidAmount: ledger.paid,
    credit: ledger.credit,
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
  if (isSharedPowerMode(powerMode)) {
    return {
      ok: false,
      error:
        powerMode === "shared_token_split"
          ? "This unit is on the plot's shared prepaid token meter — capture the period's total token spend for the plot instead of a per-unit amount."
          : "This unit is on the plot's shared KPLC postpaid meter — capture the master KPLC bill for the plot instead of a per-unit amount.",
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
 * Direct Amount water billing (migration 0015): sets a tenant's Monthly Water
 * Charge and Water Arrears B/F straight onto the account — no meter readings.
 *
 * `amount` is the month's charge as billed (gross) and `arrearsBf`, when
 * given, is the B/F as billed (gross). Both are written to the RAW tenant
 * columns with `waterPaidApplied` preserved, so payments already received
 * keep allocating arrears-first exactly as `netWater` expects: re-saving the
 * figures the ledger shows changes nothing, and editing them moves the
 * balance by the edit. Omitting `arrearsBf` keeps the current B/F, except
 * when the billing month rolls forward — then whatever is still unpaid from
 * the month that just closed becomes the B/F (the chargeWater convention)
 * and the cash that settled that month stays applied to it.
 *
 * A per-unit bill under a shared master meter is refused: the share comes
 * from the plot's master capture (`save_shared_bill`), never a typed amount.
 */
export async function setWaterBillDirect(input: {
  agencyId: string;
  tenantId: string;
  /** Monthly water charge (gross, KES); recomputed from readings when metered. */
  amount: number;
  /** Water Arrears B/F as billed (gross, KES); omit to keep/roll forward. */
  arrearsBf?: number;
  billingMonth?: string;
  /**
   * Entry mode for this bill. 'metered' requires prev/curr readings + a rate
   * and stamps the bill as metered; anything else is a Direct Amount entry.
   */
  entryMode?: string;
  prevReading?: number | null;
  currReading?: number | null;
  ratePerUnit?: number;
  actorName: string;
  actorRole?: string;
}): Promise<{ ok: boolean; error?: string; snapshot?: TenantBillSnapshot }> {
  const round = (value: number) => Math.round((Number(value) || 0) * 100) / 100;
  const round3 = (value: number) => Math.round((Number(value) || 0) * 1000) / 1000;
  const metered = input.entryMode === "metered";
  let amount = round(input.amount);
  let unitsConsumed = 0;
  let ratePerUnit = 0;
  if (metered) {
    const prev = input.prevReading == null ? null : Number(input.prevReading);
    const curr = input.currReading == null ? null : Number(input.currReading);
    ratePerUnit = round3(input.ratePerUnit ?? 0);
    if (prev === null || curr === null || !Number.isFinite(prev) || !Number.isFinite(curr)) {
      return { ok: false, error: "Enter both the previous and current meter readings." };
    }
    if (curr < prev) {
      return { ok: false, error: "Current reading is below the previous reading. Check the meter." };
    }
    if (!(ratePerUnit > 0)) {
      return { ok: false, error: "Enter the water rate per unit for the metered calculation." };
    }
    unitsConsumed = round3(curr - prev);
    amount = round(unitsConsumed * ratePerUnit);
  }
  if (!Number.isFinite(amount) || amount < 0) {
    return { ok: false, error: "The water charge cannot be negative." };
  }
  const arrearsBf =
    input.arrearsBf === undefined ? undefined : round(input.arrearsBf);
  if (arrearsBf !== undefined && (!Number.isFinite(arrearsBf) || arrearsBf < 0)) {
    return { ok: false, error: "Water arrears B/F cannot be negative." };
  }
  const month = /^(\d{4})-(0[1-9]|1[0-2])$/.test(input.billingMonth ?? "")
    ? input.billingMonth!
    : getCurrentPeriod();

  const [row] = await db
    .select({ tenant: tenants, plot: plots })
    .from(tenants)
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .where(and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId)))
    .limit(1);
  if (!row) return { ok: false, error: "Tenant not found in this agency." };
  const { tenant: t, plot } = row;

  const meteringMode = effectiveWaterMode(plot.waterMode, t.waterModeOverride);
  if (meteringMode === "shared_master_meter") {
    return {
      ok: false,
      error:
        "This unit is on the plot's shared master meter — capture the master water bill for the plot instead of a per-unit amount.",
    };
  }

  const openMonth = t.waterBillingMonth || "";
  const rawCurrent = Number(t.currentWaterBill) || 0;
  const rawArrears = Number(t.waterArrears) || 0;
  const rawApplied = Number(t.waterPaidApplied) || 0;
  const paidTotal =
    (await loadWaterPaid(input.agencyId, [t.id])).get(t.id) ?? 0;
  const before = computeWaterLedger({
    currentWaterBill: rawCurrent,
    waterArrears: rawArrears,
    waterPaidApplied: rawApplied,
    waterPaid: paidTotal,
  });

  const now = new Date();
  let nextCurrent = amount;
  let nextArrears = rawArrears;
  let nextApplied = rawApplied;
  let nextMonth = openMonth || month;

  if (openMonth && month < openMonth) {
    // Correcting an earlier month: the difference lands in arrears B/F (the
    // chargeWater convention), the open month's charge is untouched.
    const previousAmount = await billedAmount({
      agencyId: input.agencyId,
      tenantId: t.id,
      kind: "water",
      billingPeriod: month,
    });
    nextArrears = Math.max(0, round(rawArrears + amount - previousAmount));
    nextCurrent = rawCurrent;
    nextMonth = openMonth;
  } else if (openMonth && month > openMonth) {
    // Rolling into a new month: the unpaid balance of the closing cycle
    // becomes the B/F, and the cash that settled that cycle stays applied
    // to it (only leftover credit keeps allocating forward).
    const allocatedToClosing = round(rawArrears + rawCurrent - before.balanceDue);
    const unappliedBefore = round(paidTotal - rawApplied);
    const leftoverCredit = Math.max(0, round(unappliedBefore - allocatedToClosing));
    nextArrears = arrearsBf ?? before.balanceDue;
    nextCurrent = amount;
    nextApplied = round(paidTotal - leftoverCredit);
    nextMonth = month;
  } else {
    nextArrears = arrearsBf ?? rawArrears;
    nextCurrent = amount;
    nextMonth = month;
  }

  const stampMode = metered ? "metered" : "direct";
  await db
    .update(tenants)
    .set({
      currentWaterBill: nextCurrent,
      waterArrears: nextArrears,
      waterBillingMonth: nextMonth,
      waterPaidApplied: nextApplied,
      waterCurrentMode: stampMode,
      updatedAt: now,
    })
    .where(and(eq(tenants.id, t.id), eq(tenants.agencyId, input.agencyId)));

  // Keep the unit-bill history in step (proof fields preserved on conflict).
  const unitValues = {
    agencyId: input.agencyId,
    plotId: t.plotId,
    tenantId: t.id,
    kind: "water" as const,
    billingPeriod: month,
    mode: metered ? meteringMode : "direct_amount",
    meterNo: (t.waterMeterNo ?? "").slice(0, 60),
    accountNo: (t.waterAccountNo ?? "").slice(0, 60),
    prevReading: metered ? (input.prevReading ?? null) : null,
    currReading: metered ? (input.currReading ?? null) : null,
    unitsConsumed: metered ? unitsConsumed : 0,
    ratePerUnit: metered ? ratePerUnit : 0,
    amount,
    flatFee: 0,
    flatFeeLabel: "",
    splitFormula: metered
      ? `${unitsConsumed} units × ${formatKESDecimal(ratePerUnit)} = ${formatKESDecimal(amount)}`
      : "Direct Amount",
    weight: 1,
    dueDate: "",
    createdBy: input.actorName,
    updatedAt: now,
  };
  await db
    .insert(utilityUnitBills)
    .values({ id: `uub-${crypto.randomUUID().slice(0, 12)}`, ...unitValues, createdAt: now })
    .onConflictDoUpdate({
      target: [
        utilityUnitBills.agencyId,
        utilityUnitBills.tenantId,
        utilityUnitBills.kind,
        utilityUnitBills.billingPeriod,
      ],
      set: {
        mode: unitValues.mode,
        amount: unitValues.amount,
        prevReading: unitValues.prevReading,
        currReading: unitValues.currReading,
        unitsConsumed: unitValues.unitsConsumed,
        ratePerUnit: unitValues.ratePerUnit,
        splitFormula: unitValues.splitFormula,
        updatedAt: now,
      },
    });

  const after = computeWaterLedger({
    currentWaterBill: nextCurrent,
    waterArrears: nextArrears,
    waterPaidApplied: nextApplied,
    waterPaid: paidTotal,
  });

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: "utility.water_direct_set",
    entityType: "tenant",
    entityId: t.id,
    summary: `${metered ? "Metered" : "Direct"} water bill for ${t.fullName} (${t.unitNumber}, ${month}) set — charge ${formatKES(amount)}, arrears B/F ${formatKES(after.arrearsBf)}, total due ${formatKES(after.totalDue)}, paid ${formatKES(after.paid)}, balance ${formatKES(after.balanceDue)}.`,
    before: {
      currentWaterBill: rawCurrent,
      waterArrears: rawArrears,
      waterBillingMonth: openMonth,
      balanceDue: before.balanceDue,
      credit: before.credit,
    },
    after: {
      currentWaterBill: nextCurrent,
      waterArrears: nextArrears,
      waterBillingMonth: nextMonth,
      totalDue: after.totalDue,
      paid: after.paid,
      balanceDue: after.balanceDue,
      credit: after.credit,
      mode: stampMode,
    },
    metadata: {
      billingMonth: month,
      plotId: plot.id,
      entryMode: stampMode as WaterEntryMode,
      prevReading: unitValues.prevReading,
      currReading: unitValues.currReading,
      unitsConsumed,
      ratePerUnit,
    },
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
  depositAmount?: number | null;
  chargeType?: string | null;
}): ReceiptBreakdownLine[] {
  const rent = Number(payment.rentAmount) || 0;
  const water = Number(payment.waterAmount) || 0;
  const power = Number(payment.powerAmount) || 0;
  const penalty = Number(payment.penaltyAmount) || 0;
  const deposit = Number(payment.depositAmount) || 0;
  const explicit = rent + water + power + penalty + deposit;

  if (explicit <= 0) {
    const total = Number(payment.amount) || 0;
    const type = payment.chargeType ?? "rent";
    const label =
      type === "water"
        ? "Water"
        : type === "power"
          ? "Power"
          : type === "penalty"
            ? "Penalty"
            : type === "deposit"
              ? "Security Deposit"
              : type === "other"
                ? "Other"
                : "Rent";
    return [{ label, amount: total, note: "" }];
  }

  return [
    rent > 0 ? { label: "Rent", amount: rent, note: "" } : null,
    deposit > 0 ? { label: "Security Deposit", amount: deposit, note: "refundable" } : null,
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
  /** Water ENTRY mode default for the plot: 'direct' | 'metered' (0015). */
  waterBillingMode?: string;
  actorName: string;
  actorRole?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  plot?: {
    id: string;
    name: string;
    waterMode: string;
    powerMode: string;
    waterBillingMode: string;
  };
}> {
  if (input.waterMode !== undefined && !isWaterBillingMode(input.waterMode)) {
    return { ok: false, error: "Unknown water mode." };
  }
  if (input.powerMode !== undefined && !isPowerBillingMode(input.powerMode)) {
    return { ok: false, error: "Unknown power mode." };
  }
  if (
    input.waterBillingMode !== undefined &&
    !isWaterEntryMode(input.waterBillingMode)
  ) {
    return { ok: false, error: "Unknown water billing mode. Use direct or metered." };
  }

  const patch: Partial<typeof plots.$inferInsert> = {};
  if (input.waterMode !== undefined) patch.waterMode = input.waterMode;
  if (input.powerMode !== undefined) patch.powerMode = input.powerMode;
  if (input.waterBillingMode !== undefined)
    patch.waterBillingMode = input.waterBillingMode;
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
      waterBillingMode: plots.waterBillingMode,
    });

  if (!updated.length) return { ok: false, error: "Plot not found in this agency." };

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: "utility.modes_set",
    entityType: "plot",
    entityId: input.plotId,
    summary: `Billing modes for ${updated[0].name} set — water: ${updated[0].waterMode}, water entry: ${normalizeWaterEntryMode(updated[0].waterBillingMode)}, power: ${updated[0].powerMode}.`,
    metadata: {
      waterMode: updated[0].waterMode,
      powerMode: updated[0].powerMode,
      waterBillingMode: updated[0].waterBillingMode,
    },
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
  /**
   * Water ENTRY-mode override: '' clears it (follow the plot), otherwise
   * 'direct' | 'metered' pins this unit's capture screen (migration 0015).
   */
  waterBillingMode?: string;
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
  if (input.waterBillingMode !== undefined) {
    if (input.waterBillingMode !== "" && !isWaterEntryMode(input.waterBillingMode)) {
      return { ok: false, error: "Unknown water billing mode. Use direct or metered." };
    }
    patch.waterBillingModeOverride = input.waterBillingMode;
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
      waterBillingModeOverride: tenants.waterBillingModeOverride,
    });
  if (!updated) return { ok: false, error: "Tenant not found in this agency." };

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: "utility.unit_modes_set",
    entityType: "tenant",
    entityId: updated.id,
    summary: `Billing-mode override for ${updated.fullName} (${updated.unitNumber}) — water: ${updated.waterModeOverride || "plot default"}, water entry: ${updated.waterBillingModeOverride || "plot default"}, power: ${updated.powerModeOverride || "plot default"}.`,
    metadata: {
      waterModeOverride: updated.waterModeOverride,
      powerModeOverride: updated.powerModeOverride,
      waterBillingModeOverride: updated.waterBillingModeOverride,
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
  /** What this month was billed at before. */
  previousAmount: number;
  /** Water entry mode that produced the charge ('direct'|'metered'|'shared'). */
  waterModeEntry?: string;
}): Promise<{ carriedArrears: number }> {
  const { tenant, kind, billingMonth } = input;
  const amount = Math.round((Number(input.amount) || 0) * 100) / 100;

  if (kind === "water") {
    return chargeWater({
      agencyId: tenant.agencyId,
      tenantId: tenant.id,
      amount,
      billingMonth,
      previousAmount: input.previousAmount,
      mode: input.waterModeEntry,
    });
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
  /** Shared prepaid meter: meter-reference notes and the kWh bought. */
  tokenRef?: string;
  tokenUnits?: number | null;
  /**
   * Shared POWER capture: which master meter the figure came from. Defaults to
   * the plot's own effective shared mode, so a plot on `shared_token_split`
   * stays on it without the caller having to say so.
   */
  powerSharedMode?: "shared_postpaid_split" | "shared_token_split";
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
  const requestedPowerMode =
    input.powerSharedMode === "shared_token_split" ||
    input.powerSharedMode === "shared_postpaid_split"
      ? input.powerSharedMode
      : null;
  /**
   * An explicit request wins; otherwise a plot already on the shared prepaid
   * token meter keeps using it, and every other plot falls back to the shared
   * postpaid bill. This is what lets the caller stay agnostic.
   */
  const [plot] = await db
    .select()
    .from(plots)
    .where(and(eq(plots.id, input.plotId), eq(plots.agencyId, input.agencyId)))
    .limit(1);
  if (!plot) return { ok: false, error: "Plot not found in this agency." };

  const plotPowerMode = normalizePowerBillingMode(plot.powerMode);
  const mode: UtilityBillingMode =
    input.kind === "water"
      ? "shared_master_meter"
      : (requestedPowerMode ??
        (plotPowerMode === "shared_token_split"
          ? "shared_token_split"
          : "shared_postpaid_split"));
  const sharedToken = input.kind === "power" && mode === "shared_token_split";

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
  if (sharedToken && (Number(input.tokenUnits) || 0) < 0) {
    return { ok: false, error: "Token kWh cannot be negative." };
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
    tokenRef: sharedToken ? (input.tokenRef ?? "").slice(0, 400) : "",
    tokenUnits: sharedToken
      ? Math.max(0, Math.round((Number(input.tokenUnits) || 0) * 1000) / 1000)
      : 0,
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
      tokenNo: "",
      tokenUnits: sharedToken
        ? Math.max(0, Math.round((Number(input.tokenUnits) || 0) * 1000) / 1000)
        : 0,
      dueDate: (input.dueDate ?? "").slice(0, 20),
      createdBy: input.actorName,
      updatedAt: now,
    };

    const previousAmount = await billedAmount(unitValues);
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
      previousAmount,
      waterModeEntry: input.kind === "water" ? "shared" : undefined,
    });
  }

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole ?? "admin",
    actorName: input.actorName,
    action: `utility.${input.kind}_shared_bill_set`,
    entityType: "plot",
    entityId: input.plotId,
    summary:
      `${input.kind === "water" ? "Water" : sharedToken ? "KPLC prepaid token" : "KPLC"} shared bill for ${plot.name} (${billingPeriod}) ` +
      `set to ${formatKES(masterTotal)} — ${split.formula}.`,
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
  /** Flat garbage or security fee billed together with the reading. */
  flatFee?: number;
  flatFeeLabel?: string;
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
  if (
    mode === "shared_master_meter" ||
    (input.kind === "power" && isSharedPowerMode(mode))
  ) {
    return {
      ok: false,
      error:
        input.kind === "water"
          ? "This unit is on the plot's shared master meter — capture the master water bill for the plot instead of a per-unit reading."
          : mode === "shared_token_split"
            ? "This unit is on the plot's shared prepaid token meter — capture the period's total token spend for the plot instead of a per-unit reading."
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
  const flatFee = Math.max(0, Math.round((Number(input.flatFee) || 0) * 100) / 100);
  const flatFeeLabel = flatFee > 0 ? (input.flatFeeLabel ?? "").trim().slice(0, 60) || "Service fee" : "";
  const formula =
    rate > 0 && unitsConsumed > 0
      ? `${unitsConsumed} units × ${formatKESDecimal(rate)} = ${formatKESDecimal(amount)}`
      : "";
  amount = Math.round((amount + flatFee) * 100) / 100;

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
    flatFee,
    flatFeeLabel,
    splitFormula: [formula, flatFee > 0 ? `${flatFeeLabel} ${formatKESDecimal(flatFee)}` : ""]
      .filter(Boolean)
      .join(" + "),
    weight: 1,
    dueDate: (input.dueDate ?? "").slice(0, 20),
    createdBy: input.actorName,
    updatedAt: now,
  };

  const previousAmount = await billedAmount(unitValues);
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
    previousAmount,
    // A computed reading charge is Metered; a typed amount with no readings
    // behind it is a Direct Amount entry (migration 0015).
    waterModeEntry:
      input.kind === "water"
        ? unitsConsumed > 0
          ? "metered"
          : "direct"
        : undefined,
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
  /** Non-fatal advisory (wrong rail for the bill, token not logged, …). */
  warning?: string;
  /** Parsed destination name the money reached (e.g. `KPLC Postpaid`). */
  destinationLabel?: string;
  tokenNo?: string;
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
      destinationLabel: parsed.destinationLabel.slice(0, 60),
      tokenNo: parsed.tokenNo.slice(0, 40),
      tokenUnits: parsed.tokenUnits,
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
    if (isUniqueViolation(error)) {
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
      destinationLabel: parsed.destinationLabel.slice(0, 60),
      tokenNo: parsed.tokenNo
        ? parsed.tokenNo.slice(0, 40)
        : unitBill.tokenNo || "",
      tokenUnits:
        parsed.tokenUnits > 0 ? parsed.tokenUnits : Number(unitBill.tokenUnits) || 0,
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

  // A prepaid confirmation carries the 20-digit token and the kWh it bought.
  // File it on the plot's shared token meter so the office keeps a purchase
  // log beside the proof (the token itself is never billed — the split charge
  // is). A token already logged is reported, never stored twice.
  let warning = destinationWarning(input.kind, parsed.destinationKind);
  if (parsed.tokenNo) {
    const tokenMode =
      input.kind === "power"
        ? effectivePowerMode(plot.powerMode, tenant.powerModeOverride)
        : "";
    if (tokenMode === "shared_token_split") {
      const [powerPeriod] = await db
        .select({ meterNo: utilityBillPeriods.kplcMeterNo })
        .from(utilityBillPeriods)
        .where(
          and(
            eq(utilityBillPeriods.agencyId, input.agencyId),
            eq(utilityBillPeriods.plotId, tenant.plotId),
            eq(utilityBillPeriods.kind, "power"),
            eq(utilityBillPeriods.billingPeriod, billingPeriod)
          )
        )
        .limit(1);
      // The token log has a PARTIAL unique index (`token_no <> ''`), which
      // Postgres cannot use as a plain ON CONFLICT arbiter — so the insert is
      // tried and the unique violation is caught instead. A token that cannot
      // be logged must never fail the proof itself (the money evidence is
      // already saved): it downgrades to a warning the operator sees.
      try {
        await db.insert(utilityTokenLogs).values({
          id: `utl-${crypto.randomUUID().slice(0, 12)}`,
          agencyId: input.agencyId,
          plotId: tenant.plotId,
          tenantId: "",
          mode: "shared_token_split",
          meterNo: (powerPeriod?.meterNo ?? "").slice(0, 60),
          tokenNo: parsed.tokenNo.slice(0, 40),
          amount: parsed.amount,
          unitsKwh: parsed.tokenUnits,
          billingPeriod,
          purchasedAt: parsed.paidAt,
          notes: `Logged from M-Pesa proof ${parsed.txCode}`,
          createdBy: input.actorName,
          createdAt: now,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          warning = warning || `Token ${parsed.tokenNo} was already in the token log.`;
        } else {
          console.error("[utility] token log from proof failed:", error);
          warning =
            warning ||
            `The proof was saved, but token ${parsed.tokenNo} could not be filed in the token log — log it manually.`;
        }
      }
    } else {
      warning =
        warning ||
        "A KPLC token was found in the message but this unit's meter is not on the shared token split, so no token was logged.";
    }
  }

  return {
    ok: true,
    status: classification.status,
    destinationLabel: parsed.destinationLabel,
    tokenNo: parsed.tokenNo,
    warning: warning || undefined,
    unitBill: updated[0] ?? unitBill,
  };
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
        isPlatformOwner: agencies.isPlatformOwner,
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

  // Power section — skipped entirely for individual prepaid reference-only
  // units. A SHARED token meter is billed (its period spend is split), and a
  // postpaid bill is billed per unit or split from the master KPLC bill.
  if (!snapshot.power.referenceOnly) {
    const powerAmount = powerBill
      ? Number(powerBill.amount) || 0
      : snapshot.power.currentBill;
    const powerArrears = snapshot.power.arrears;
    if (powerAmount > 0 || powerArrears > 0) {
      const sharedPower = isSharedPowerMode(snapshot.powerMode);
      const tokenSplit = snapshot.powerMode === "shared_token_split";
      sections.push({
        kind: "power",
        mode: snapshot.powerMode,
        amount: powerAmount,
        arrears: powerArrears,
        billingPeriod: input.billingPeriod,
        masterTotal:
          sharedPower && periods.power
            ? Number(periods.power.masterTotal) || 0
            : undefined,
        splitFormula: powerBill?.splitFormula || undefined,
        tokenUnits:
          (Number(powerBill?.tokenUnits) || 0) > 0
            ? Number(powerBill?.tokenUnits)
            : periods.power
              ? Number(periods.power.tokenUnits) || 0
              : 0,
        tokenRef: tokenSplit ? periods.power?.tokenRef || "" : "",
        accountNo: powerBill?.accountNo || t.powerAccountNo || "",
        meterNo:
          powerBill?.meterNo ||
          periods.power?.kplcMeterNo ||
          t.powerMeterNo ||
          "",
        prevReading: tokenSplit ? null : (powerBill?.prevReading ?? null),
        currReading: tokenSplit ? null : (powerBill?.currReading ?? null),
        unitsConsumed: tokenSplit
          ? 0
          : Number(powerBill?.unitsConsumed) || 0,
        ratePerUnit: tokenSplit ? 0 : Number(powerBill?.ratePerUnit) || 0,
        dueDate: powerBill?.dueDate || undefined,
        // A shared prepaid meter is topped up with a token: the tenant cannot
        // pay it through the KPLC postpaid paybill, they pay the office back.
        paybillBusinessNo: tokenSplit
          ? ""
          : KPLC_POSTPAID_PAYBILL,
        paybillAccountNo: tokenSplit
          ? ""
          : powerBill?.accountNo || t.powerAccountNo || "",
        fallbackAccountLabel: t.unitNumber || t.fullName,
      });
    }
  }

  if (sections.length === 0) {
    return {
      ok: false,
      error: "This tenant has no utility charges for that billing period.",
    };
  }

  // Echo the most recent attached M-Pesa proof so a re-sent bill doubles as a
  // payment acknowledgement (code + destination the tenant actually paid to).
  const provenBill = [waterBill, powerBill]
    .filter((bill): bill is NonNullable<typeof waterBill> => Boolean(bill))
    .filter((bill) => Boolean(bill.txCode))
    .sort((a, b) => (a.paidAt || "").localeCompare(b.paidAt || ""))
    .pop();

  const messageInput: UtilityBillMessageInput = {
    agencyName: a?.name || "Your Managing Agency",
    // White-label: never print the platform's own number on an external
    // agency's utility bill.
    agencyPhone: agencyPublicPhone(a?.phone, a?.isPlatformOwner),
    tenantName: t.fullName,
    unitNumber: t.unitNumber,
    plotName: p.name,
    sections,
    proof: provenBill
      ? {
          txCode: provenBill.txCode,
          destinationAccount: provenBill.destinationAccount,
          destinationLabel: provenBill.destinationLabel,
          amount: Number(provenBill.paidAmount) || 0,
          paidAt: provenBill.paidAt,
        }
      : undefined,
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

/* ------------------------------------------------------------------------- */
/* KPLC prepaid token purchase log                                           */
/* ------------------------------------------------------------------------- */

/**
 * Logs a KPLC prepaid token purchase — a REFERENCE record only.
 *
 * `tenantId = ''` logs against the plot's shared token meter
 * (`shared_token_split`); a tenant id logs against that unit's own meter
 * (`individual_token`). Nothing here ever creates a charge: an individual token
 * meter is excluded from billing, and a shared meter is billed from the
 * period's total token spend via `saveSharedUtilityBill`.
 *
 * Duplicate tokens are rejected — a 20-digit token is unique per purchase, so
 * seeing it twice means the same confirmation is being pasted again.
 */
export async function logUtilityToken(input: {
  agencyId: string;
  plotId: string;
  tenantId?: string;
  meterNo?: string;
  tokenNo: string;
  amount?: number;
  unitsKwh?: number;
  billingPeriod?: string;
  purchasedAt?: string;
  notes?: string;
  actorName: string;
  actorRole?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  code?: string;
  token?: typeof utilityTokenLogs.$inferSelect;
}> {
  const [plot] = await db
    .select()
    .from(plots)
    .where(and(eq(plots.id, input.plotId), eq(plots.agencyId, input.agencyId)))
    .limit(1);
  if (!plot) return { ok: false, error: "Plot not found in this agency.", code: "NOT_FOUND" };

  const tenantId = (input.tenantId ?? "").trim();
  let mode: PowerBillingMode = "shared_token_split";

  if (tenantId) {
    const [row] = await db
      .select({ tenant: tenants })
      .from(tenants)
      .where(and(eq(tenants.id, tenantId), eq(tenants.agencyId, input.agencyId)))
      .limit(1);
    if (!row || row.tenant.plotId !== input.plotId) {
      return { ok: false, error: "Tenant not found on this plot.", code: "NOT_FOUND" };
    }
    mode = effectivePowerMode(plot.powerMode, row.tenant.powerModeOverride);
  } else {
    mode = normalizePowerBillingMode(plot.powerMode);
  }

  // Tokens belong to prepaid meters only. A postpaid plot does not have tokens
  // to log, and silently accepting one would create a phantom purchase.
  if (mode !== "individual_token" && mode !== "shared_token_split") {
    return {
      ok: false,
      code: "NOT_TOKEN_MODE",
      error:
        "This meter is on a postpaid KPLC bill — log the end-of-month bill instead of a token.",
    };
  }

  const tokenNo = (input.tokenNo ?? "").replace(/[^0-9A-Za-z]/g, "").slice(0, 40);
  if (tokenNo.length < 12) {
    return {
      ok: false,
      code: "BAD_TOKEN",
      error: "Enter the token number printed on the KPLC confirmation (at least 12 characters).",
    };
  }

  const now = new Date();
  const billingPeriod = /^\d{4}-\d{2}$/.test(input.billingPeriod ?? "")
    ? input.billingPeriod!
    : getCurrentPeriod();

  try {
    const [token] = await db
      .insert(utilityTokenLogs)
      .values({
        id: `utl-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: input.agencyId,
        plotId: input.plotId,
        tenantId,
        mode,
        meterNo: (input.meterNo ?? "").slice(0, 60),
        tokenNo,
        amount: Math.max(0, Math.round((Number(input.amount) || 0) * 100) / 100),
        unitsKwh: Math.max(0, Math.round((Number(input.unitsKwh) || 0) * 1000) / 1000),
        billingPeriod,
        purchasedAt: (input.purchasedAt ?? "").slice(0, 20),
        notes: (input.notes ?? "").slice(0, 400),
        createdBy: input.actorName,
        createdAt: now,
      })
      .returning();

    await writeAuditLog({
      agencyId: input.agencyId,
      actorRole: input.actorRole ?? "admin",
      actorName: input.actorName,
      action: "utility.token_logged",
      entityType: "plot",
      entityId: input.plotId,
      summary:
        `KPLC token ${tokenNo} logged for ${plot.name}${tenantId ? " (unit meter)" : " (shared meter)"} — ` +
        `${formatKES(Number(token?.amount) || 0)}${(Number(token?.unitsKwh) || 0) > 0 ? `, ${token?.unitsKwh} kWh` : ""}.`,
      metadata: { billingPeriod, tokenNo, tenantId, mode },
    });

    return { ok: true, token };
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        code: "DUPLICATE_TOKEN",
        error: `Token ${tokenNo} is already in the token log.`,
      };
    }
    throw error;
  }
}

/** Token purchases for a plot (and optional period), newest first. */
export async function loadUtilityTokenLogs(input: {
  agencyId: string;
  plotId: string;
  billingPeriod?: string;
  limit?: number;
}): Promise<typeof utilityTokenLogs.$inferSelect[]> {
  const conditions = [
    eq(utilityTokenLogs.agencyId, input.agencyId),
    eq(utilityTokenLogs.plotId, input.plotId),
  ];
  if (input.billingPeriod) {
    conditions.push(eq(utilityTokenLogs.billingPeriod, input.billingPeriod));
  }
  return db
    .select()
    .from(utilityTokenLogs)
    .where(and(...conditions))
    .orderBy(desc(utilityTokenLogs.createdAt))
    .limit(Math.min(200, Math.max(1, input.limit ?? 50)));
}
