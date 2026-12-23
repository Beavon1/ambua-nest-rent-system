/**
 * What one ledger row actually pays for. Pure and client-safe: the console, the
 * portals, the exports and the server totals all use these rules, so a voided
 * row or a deposit can never count as rent in one place and not another.
 */

export type AllocationCategory = "rent" | "deposit" | "water" | "other";

export const ALLOCATION_CATEGORIES: { id: AllocationCategory; label: string }[] = [
  { id: "rent", label: "Rent" },
  { id: "deposit", label: "Security Deposit" },
  { id: "water", label: "Water" },
  { id: "other", label: "Other" },
];

export function isAllocationCategory(value: unknown): value is AllocationCategory {
  return ALLOCATION_CATEGORIES.some((category) => category.id === value);
}

export interface LedgerRowLike {
  id?: string;
  amount: number;
  approvalStage?: string | null;
  voidedAt?: string | null;
  chargeType?: string | null;
  rentAmount?: number | null;
  waterAmount?: number | null;
  powerAmount?: number | null;
  penaltyAmount?: number | null;
  depositAmount?: number | null;
  splitGroupId?: string | null;
  splitParentId?: string | null;
}

const num = (value: unknown): number => Number(value) || 0;

export function roundMoney(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/** Voided rows stay on file for audit but never count towards any total. */
export function isVoidedPayment(row: Pick<LedgerRowLike, "approvalStage" | "voidedAt">): boolean {
  return row.approvalStage === "voided" || Boolean((row.voidedAt ?? "").trim());
}

/**
 * Money credited to the rent account (rent + lockout penalty). Water, power,
 * deposit and "other" money is excluded; legacy rows without a breakdown are
 * read from `chargeType`, which defaults to rent.
 */
export function rentCredit(row: LedgerRowLike): number {
  if (isVoidedPayment(row)) return 0;
  const amount = num(row.amount);
  const nonRent = num(row.waterAmount) + num(row.powerAmount) + num(row.depositAmount);
  const explicit = nonRent + num(row.rentAmount) + num(row.penaltyAmount);
  if (explicit <= 0) {
    const type = row.chargeType || "rent";
    return type === "rent" || type === "mixed" || type === "penalty" ? amount : 0;
  }
  return Math.max(0, roundMoney(amount - nonRent));
}

/**
 * Verified water money on this row (0 when voided). The split column wins;
 * legacy rows posted as a whole `chargeType: "water"` payment count in full.
 */
export function waterCredit(row: LedgerRowLike): number {
  if (isVoidedPayment(row)) return 0;
  const water = num(row.waterAmount);
  if (water > 0) return roundMoney(water);
  return row.chargeType === "water" ? num(row.amount) : 0;
}

/** Verified deposit money on this row (0 when voided). */
export function depositCredit(row: LedgerRowLike): number {
  if (isVoidedPayment(row)) return 0;
  const deposit = num(row.depositAmount);
  if (deposit > 0) return deposit;
  return row.chargeType === "deposit" ? num(row.amount) : 0;
}

/**
 * Deposit on file. The figure typed on the tenant record and the deposit lines
 * on the ledger describe the SAME money, so the larger one wins — they are
 * never added together.
 */
export function depositOnFile(recorded: number, receipted: number): number {
  return Math.max(num(recorded), roundMoney(num(receipted)));
}

/** Transaction a row belongs to: its split group, or itself. */
export function paymentGroupId(row: { id: string; splitGroupId?: string | null }): string {
  return (row.splitGroupId ?? "").trim() || row.id;
}

export function allocationCategoryOf(row: LedgerRowLike): AllocationCategory {
  const type = row.chargeType || "rent";
  if (type === "deposit" || num(row.depositAmount) > 0) return "deposit";
  if (type === "water") return "water";
  if (type === "other" || type === "power") return "other";
  return "rent";
}

/** Short label for ledger rows and receipts ("Rent", "Security Deposit", …). */
export function chargeLabel(row: LedgerRowLike): string {
  const type = row.chargeType || "rent";
  if (type === "power") return "Power";
  if (type === "penalty") return "Penalty";
  if (type === "mixed") return "Mixed";
  return ALLOCATION_CATEGORIES.find((item) => item.id === type)?.label ?? "Rent";
}

/** Column values that make a whole row belong to one category. */
export function allocationColumns(category: AllocationCategory, amount: number) {
  return {
    chargeType: category,
    rentAmount: category === "rent" ? amount : 0,
    waterAmount: category === "water" ? amount : 0,
    powerAmount: 0,
    penaltyAmount: 0,
    depositAmount: category === "deposit" ? amount : 0,
  };
}

export interface AllocationInput {
  category: AllocationCategory;
  amount: number;
  billingPeriod: string;
}

/** Null when valid, otherwise a message fit for the UI. */
export function validateAllocations(
  lines: AllocationInput[],
  originalTotal: number
): string | null {
  if (lines.length === 0) return "Add at least one allocation.";
  if (lines.length > 12) return "A payment can be split into at most 12 allocations.";
  for (const line of lines) {
    if (!isAllocationCategory(line.category)) return "Choose a category for every allocation.";
    if (!(Number(line.amount) > 0)) return "Every allocation must be greater than 0.";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(line.billingPeriod)) {
      return "Choose a billing month for every allocation.";
    }
  }
  const total = roundMoney(lines.reduce((sum, line) => sum + num(line.amount), 0));
  if (Math.abs(total - roundMoney(originalTotal)) >= 0.005) {
    return `The allocations add up to KES ${total.toLocaleString("en-KE")} but the payment was KES ${roundMoney(
      originalTotal
    ).toLocaleString("en-KE")}. They must match exactly.`;
  }
  return null;
}
