/** One itemised "what do I pay" answer, shared by the console and the portal. */
import { roundMoney } from "./payment-allocation";

export interface WaterBillDetail {
  billingPeriod: string;
  previousReading: number | null;
  currentReading: number | null;
  unitsConsumed: number;
  ratePerUnit: number;
  /** Water only, without the flat fee. */
  waterAmount: number;
  flatFee: number;
  flatFeeLabel: string;
}

export interface PayableLine {
  key: "rent" | "arrears" | "credit" | "penalty" | "water" | "fee" | "water_arrears" | "power" | "paid";
  label: string;
  note?: string;
  amount: number;
}

export interface TotalPayable {
  lines: PayableLine[];
  /** Negative when the tenant is in credit. */
  total: number;
}

const qty = (value: number) => value.toLocaleString("en-KE", { maximumFractionDigits: 3 });

export function buildTotalPayable(input: {
  monthlyRent: number;
  arrearsBroughtForward: number;
  lockoutPenalty: number;
  rentPaid: number;
  /** Net water figures; zero when the landlord or agency pays for water. */
  waterCurrent: number;
  waterArrears: number;
  waterCredit: number;
  waterBill?: WaterBillDetail | null;
  powerDue: number;
}): TotalPayable {
  const lines: PayableLine[] = [{ key: "rent", label: "Rent", amount: input.monthlyRent }];
  const bill = input.waterBill;
  // Payments can already cover part of the bill, so the fee never exceeds it.
  const fee = Math.min(input.waterCurrent, bill?.flatFee ?? 0);
  const water = roundMoney(input.waterCurrent - fee);
  if (water > 0) {
    lines.push({
      key: "water",
      label: "Water",
      amount: water,
      note:
        bill && bill.ratePerUnit > 0 && bill.currentReading !== null
          ? `${qty(bill.previousReading ?? 0)} to ${qty(bill.currentReading)}: ${qty(bill.unitsConsumed)} units × KES ${qty(bill.ratePerUnit)}`
          : undefined,
    });
  }
  if (fee > 0) lines.push({ key: "fee", label: bill?.flatFeeLabel || "Service fee", amount: fee });
  if (input.powerDue > 0) lines.push({ key: "power", label: "Electricity", amount: input.powerDue });
  if (input.arrearsBroughtForward > 0) {
    lines.push({ key: "arrears", label: "Previous rent arrears", amount: input.arrearsBroughtForward });
  }
  if (input.waterArrears > 0) {
    lines.push({ key: "water_arrears", label: "Previous water arrears", amount: input.waterArrears });
  }
  if (input.lockoutPenalty > 0) {
    lines.push({ key: "penalty", label: "Late payment penalty", amount: input.lockoutPenalty });
  }
  if (input.waterCredit > 0) {
    lines.push({ key: "credit", label: "Water credit", amount: -input.waterCredit });
  }
  if (input.rentPaid > 0) {
    lines.push({ key: "paid", label: "Rent paid for this month", amount: -input.rentPaid });
  }
  return { lines, total: roundMoney(lines.reduce((sum, line) => sum + line.amount, 0)) };
}
