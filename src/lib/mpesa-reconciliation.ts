/**
 * M-Pesa reconciliation helpers (Phase 2 layer).
 *
 * The heavy lifting — ingestion, duplicate blocking, settlement — stays in
 * `mpesa-reconcile.ts`, which is untouched. This module adds the questions the
 * caretaker/landlord portals ask before (and after) a code is approved:
 *
 *   • is this code already live on the ledger? (voids do not block a retry)
 *   • does the amount match rent + water, or is it a partial / overpayment?
 *   • when it overpays, how much becomes tenant credit?
 *   • is this the second half of a split payment?
 */
import { withNetWater } from "./water-balance";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { payments, tenants } from "@/db/schema";
import { normalizeMpesaCode } from "./format";

export type AllocationKind = "full" | "partial" | "overpayment" | "split" | "unknown";

export interface AllocationInput {
  amount: number;
  expectedRent: number;
  expectedWater: number;
  arrears: number;
  alreadyPaidThisPeriod?: number;
}

export interface AllocationResult {
  kind: AllocationKind;
  expectedTotal: number;
  shortfall: number;
  credit: number;
  /** Portion of the payment that settles arrears before this period's rent. */
  toArrears: number;
  toRent: number;
  toWater: number;
  explanation: string;
}

/**
 * Classifies one M-Pesa payment against the tenant's expected bill.
 * Money is allocated arrears → water → rent (oldest debt first).
 */
export function classifyAllocation(input: AllocationInput): AllocationResult {
  const expectedTotal =
    (Number(input.expectedRent) || 0) +
    (Number(input.expectedWater) || 0) +
    (Number(input.arrears) || 0) -
    (Number(input.alreadyPaidThisPeriod) || 0);
  const amount = Number(input.amount) || 0;

  let remaining = amount;
  const toArrears = Math.min(remaining, Math.max(0, Number(input.arrears) || 0));
  remaining -= toArrears;
  const toWater = Math.min(remaining, Math.max(0, Number(input.expectedWater) || 0));
  remaining -= toWater;
  const toRent = Math.min(remaining, Math.max(0, Number(input.expectedRent) || 0));
  remaining -= toRent;
  const credit = Math.max(0, Math.round(remaining * 100) / 100);

  const expectedDue = Math.max(0, expectedTotal);
  let kind: AllocationKind = "unknown";
  let explanation = "";

  if (credit > 0 && expectedDue > 0) {
    kind = "overpayment";
    explanation = `Overpaid by KES ${credit.toLocaleString("en-KE")} — carry it forward as tenant credit.`;
  } else if (expectedDue > 0 && amount >= expectedDue) {
    kind = "full";
    explanation = "Settles the full expected amount for this period.";
  } else if (amount > 0 && expectedDue > 0) {
    kind = Number(input.alreadyPaidThisPeriod) > 0 ? "split" : "partial";
    explanation =
      kind === "split"
        ? `Split payment: KES ${(expectedDue - amount).toLocaleString("en-KE")} still outstanding.`
        : `Partial payment: KES ${(expectedDue - amount).toLocaleString("en-KE")} still outstanding.`;
  } else if (amount > 0) {
    kind = "full";
    explanation = "No expected bill on record — recorded as paid.";
  }

  return {
    kind,
    expectedTotal: expectedDue,
    shortfall: Math.max(0, Math.round((expectedDue - amount) * 100) / 100),
    credit,
    toArrears: Math.round(toArrears * 100) / 100,
    toRent: Math.round(toRent * 100) / 100,
    toWater: Math.round(toWater * 100) / 100,
    explanation,
  };
}

export interface DuplicateCheck {
  duplicate: boolean;
  paymentId?: string;
  stage?: string;
  message: string;
}

/**
 * Live duplicate check — VOIDED rows deliberately do not block a retry, which
 * is why the partial unique index excludes them.
 */
export async function findLiveMpesaCode(
  agencyId: string,
  mpesaCode: string
): Promise<DuplicateCheck> {
  const code = normalizeMpesaCode(mpesaCode);
  if (!code) return { duplicate: false, message: "No M-Pesa code supplied." };

  const [row] = await db
    .select({ id: payments.id, stage: payments.approvalStage, amount: payments.amount })
    .from(payments)
    .where(
      and(
        eq(payments.agencyId, agencyId),
        eq(payments.mpesaCode, code),
        ne(payments.approvalStage, "voided")
      )
    )
    .limit(1);

  if (!row) return { duplicate: false, message: `${code} is not on the ledger yet.` };
  return {
    duplicate: true,
    paymentId: row.id,
    stage: row.stage,
    message: `${code} was already recorded (${row.stage.replace("_", " ")}) for KES ${Number(row.amount).toLocaleString("en-KE")}.`,
  };
}

/** Expected rent + water for a tenant, used by the allocation classifier. */
export async function tenantBillSnapshot(
  agencyId: string,
  tenantId: string
): Promise<{ monthlyRent: number; waterDue: number; arrears: number; unitNumber: string } | null> {
  const [stored] = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.id, tenantId), eq(tenants.agencyId, agencyId)))
    .limit(1);
  if (!stored) return null;
  const [tenant] = await withNetWater(agencyId, [stored]);
  return {
    monthlyRent: Number(tenant.monthlyRent) || 0,
    waterDue:
      (Number(tenant.currentWaterBill) || 0) + (Number(tenant.waterArrears) || 0),
    arrears: Number(tenant.arrearsBroughtForward) || 0,
    unitNumber: tenant.unitNumber,
  };
}
