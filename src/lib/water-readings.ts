/** Monthly submeter readings: the unit list a reader works through, and saving. */
import { and, asc, desc, eq, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { plots, tenants, utilityUnitBills } from "@/db/schema";
import { compareUnitsNatural } from "./format";
import { effectiveWaterMode, saveUnitUtilityReading } from "./utility-billing";
import type { WaterBillDetail } from "./total-payable";

export interface MeterUnit {
  tenantId: string;
  unitNumber: string;
  tenantName: string;
  plotId: string;
  plotName: string;
  meterNo: string;
  /** Null when this meter has never been read. */
  previousReading: number | null;
  /** This month's reading, when one is already saved. */
  currentReading: number | null;
  ratePerUnit: number;
  flatFee: number;
  flatFeeLabel: string;
  feeCharged: boolean;
  amount: number;
  /** The plot is billed from one master meter, so there is no reading to take. */
  shared: boolean;
}

export async function listMeterUnits(input: {
  agencyId: string;
  plotIds: string[];
  billingPeriod: string;
}): Promise<MeterUnit[]> {
  if (input.plotIds.length === 0) return [];
  const [rows, bills] = await Promise.all([
    db
      .select({ tenant: tenants, plot: plots })
      .from(tenants)
      .innerJoin(plots, eq(plots.id, tenants.plotId))
      .where(
        and(
          eq(tenants.agencyId, input.agencyId),
          inArray(tenants.plotId, input.plotIds),
          inArray(tenants.status, ["active", "notice"])
        )
      )
      .orderBy(asc(plots.name)),
    db
      .select()
      .from(utilityUnitBills)
      .where(
        and(
          eq(utilityUnitBills.agencyId, input.agencyId),
          inArray(utilityUnitBills.plotId, input.plotIds),
          eq(utilityUnitBills.kind, "water"),
          lte(utilityUnitBills.billingPeriod, input.billingPeriod)
        )
      )
      .orderBy(desc(utilityUnitBills.billingPeriod)),
  ]);

  return rows
    .map(({ tenant, plot }) => {
      const own = bills.filter(
        (bill) => bill.tenantId === tenant.id && bill.mode !== "shared_master_meter"
      );
      const month = own.find((bill) => bill.billingPeriod === input.billingPeriod);
      const last = own.find(
        (bill) => bill.billingPeriod < input.billingPeriod && bill.currReading !== null
      );
      return {
        tenantId: tenant.id,
        unitNumber: tenant.unitNumber,
        tenantName: tenant.fullName,
        plotId: plot.id,
        plotName: plot.name,
        meterNo: tenant.waterMeterNo,
        previousReading: month?.prevReading ?? last?.currReading ?? null,
        currentReading: month?.currReading ?? null,
        ratePerUnit: Number(plot.waterRatePerUnit) || 0,
        flatFee: Number(plot.serviceFeeAmount) || 0,
        flatFeeLabel: plot.serviceFeeLabel,
        feeCharged: month ? Number(month.flatFee) > 0 : Number(plot.serviceFeeAmount) > 0,
        amount: Number(month?.amount) || 0,
        shared:
          effectiveWaterMode(plot.waterMode, tenant.waterModeOverride) === "shared_master_meter",
      };
    })
    .sort(
      (a, b) =>
        a.plotName.localeCompare(b.plotName) || compareUnitsNatural(a.unitNumber, b.unitNumber)
    );
}

export const readingInputSchema = z.object({
  tenantId: z.string().trim().min(1, "Choose the unit").max(80),
  billingPeriod: z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose the billing month"),
  /** Needed for a meter's first reading, or after the office replaces a meter. */
  previousReading: z.number().min(0).max(100_000_000).optional(),
  currentReading: z.number().min(0, "Enter the meter reading").max(100_000_000),
  includeFlatFee: z.boolean().optional().default(true),
});

export type ReadingInput = z.infer<typeof readingInputSchema>;

export async function saveMeterReading(input: {
  agencyId: string;
  /** Plots the caller may read; other units are reported as not found. */
  plotIds: string[];
  reading: ReadingInput;
  actorName: string;
  actorRole: string;
  /** Office staff may correct the starting figure; caretakers may not. */
  canCorrectPrevious: boolean;
  currentMonth: string;
}): Promise<{ ok: true; unit: MeterUnit } | { ok: false; status: number; error: string }> {
  const { reading } = input;
  if (reading.billingPeriod > input.currentMonth) {
    return { ok: false, status: 400, error: "You cannot enter a reading for a future month." };
  }
  const find = async () =>
    (await listMeterUnits({ ...input, billingPeriod: reading.billingPeriod })).find(
      (unit) => unit.tenantId === reading.tenantId
    );
  const unit = await find();
  if (!unit) return { ok: false, status: 404, error: "That unit was not found on your plots." };
  if (unit.shared) {
    return { ok: false, status: 409, error: "This plot is billed from one shared water meter." };
  }
  if (unit.ratePerUnit <= 0) {
    return {
      ok: false,
      status: 409,
      error: `Set the water rate for ${unit.plotName} first (Plots, then Edit).`,
    };
  }
  const previous =
    reading.previousReading !== undefined && (input.canCorrectPrevious || unit.previousReading === null)
      ? reading.previousReading
      : unit.previousReading;
  if (previous === null) {
    return { ok: false, status: 400, error: "Enter the previous reading for this meter's first bill." };
  }
  if (reading.currentReading < previous) {
    return {
      ok: false,
      status: 400,
      error: `The reading is below the previous one (${previous}). Check the meter.`,
    };
  }
  const result = await saveUnitUtilityReading({
    agencyId: input.agencyId,
    tenantId: unit.tenantId,
    kind: "water",
    billingPeriod: reading.billingPeriod,
    prevReading: previous,
    currReading: reading.currentReading,
    ratePerUnit: unit.ratePerUnit,
    amount: 0,
    flatFee: reading.includeFlatFee ? unit.flatFee : 0,
    flatFeeLabel: unit.flatFeeLabel,
    actorName: input.actorName,
    actorRole: input.actorRole,
  });
  if (!result.ok) return { ok: false, status: 400, error: result.error ?? "Could not save the reading." };
  return { ok: true, unit: (await find()) ?? unit };
}

/** The itemised bill behind each tenant's open water month. */
export async function waterBillDetails(
  agencyId: string,
  rows: Array<{ id: string; waterBillingMonth: string }>
): Promise<Map<string, WaterBillDetail>> {
  const months = [...new Set(rows.map((row) => row.waterBillingMonth).filter(Boolean))];
  if (months.length === 0) return new Map();
  const openMonth = new Map(rows.map((row) => [row.id, row.waterBillingMonth]));
  const bills = await db
    .select()
    .from(utilityUnitBills)
    .where(
      and(
        eq(utilityUnitBills.agencyId, agencyId),
        eq(utilityUnitBills.kind, "water"),
        inArray(utilityUnitBills.billingPeriod, months)
      )
    );
  return new Map(
    bills
      .filter((bill) => openMonth.get(bill.tenantId) === bill.billingPeriod)
      .map((bill) => [
        bill.tenantId,
        {
          billingPeriod: bill.billingPeriod,
          previousReading: bill.prevReading,
          currentReading: bill.currReading,
          unitsConsumed: Number(bill.unitsConsumed) || 0,
          ratePerUnit: Number(bill.ratePerUnit) || 0,
          waterAmount: Math.max(0, (Number(bill.amount) || 0) - (Number(bill.flatFee) || 0)),
          flatFee: Number(bill.flatFee) || 0,
          flatFeeLabel: bill.flatFeeLabel,
        },
      ])
  );
}
