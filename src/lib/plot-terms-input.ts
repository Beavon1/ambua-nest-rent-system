/** Validation of commission, due-day and settlement settings sent to the APIs. */
import { z } from "zod";

const dayField = z.coerce.number().int().min(1, "Days run from 1 to 31").max(31, "Days run from 1 to 31");
const graceField = z.coerce.number().int().min(0).max(60, "Grace can be at most 60 days");
const rateField = z.coerce
  .number()
  .min(0, "Commission cannot be negative")
  .max(100, "Commission cannot be above 100%");
const flatField = z.coerce.number().min(0, "The flat fee cannot be negative").max(10_000_000);
const offsetField = z.coerce.number().int().min(0).max(1);
const accountField = z.string().trim().max(60);

/** Plot settings; "" or null follows the agency default. */
export const plotTermsShape = {
  collectionMode: z.enum(["", "agency_collected_remit", "direct_to_landlord"]).optional(),
  commissionType: z.enum(["", "percent", "flat"]).optional(),
  commissionRate: rateField.optional(),
  commissionFlat: flatField.optional(),
  rentDueDay: dayField.nullable().optional(),
  rentGraceDays: graceField.nullable().optional(),
  settlementStartDay: dayField.nullable().optional(),
  settlementEndDay: dayField.nullable().optional(),
  settlementMonthOffset: offsetField.nullable().optional(),
  /** Where tenants pay when the landlord collects the rent. */
  landlordPaybill: accountField.optional(),
  landlordTill: accountField.optional(),
  landlordBankName: accountField.optional(),
  landlordBankAccount: accountField.optional(),
};

export const agencyTermsShape = {
  collectionModeDefault: z.enum(["agency_collected_remit", "direct_to_landlord"]).optional(),
  commissionTypeDefault: z.enum(["percent", "flat"]).optional(),
  defaultCommissionRate: rateField.optional(),
  defaultCommissionFlat: flatField.optional(),
  rentDueDayDefault: dayField.optional(),
  rentGraceDaysDefault: graceField.optional(),
  settlementStartDayDefault: dayField.optional(),
  settlementEndDayDefault: dayField.optional(),
  settlementMonthOffsetDefault: offsetField.optional(),
};

export const AGENCY_TERMS_KEYS = Object.keys(agencyTermsShape) as Array<keyof typeof agencyTermsShape>;
export const PLOT_TERMS_KEYS = Object.keys(plotTermsShape) as Array<keyof typeof plotTermsShape>;

/** An error message when a settlement window ends before it starts. */
export function windowError(start?: number | null, end?: number | null): string {
  return start && end && end < start ? "The settlement window must end on or after the day it starts." : "";
}
