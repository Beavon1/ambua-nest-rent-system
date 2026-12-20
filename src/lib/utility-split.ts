/**
 * Shared-utility-bill split math — pure, so the API, the tenant message and
 * the on-screen preview can never disagree about a tenant's share.
 *
 * Two split methods, both reconciling to the cent:
 *
 *   • `equal`  — the master bill ÷ the number of occupied units. Every unit
 *                gets the floor-cent share; the leftover cents are handed to
 *                the first units in order so `Σ shares === master total`
 *                exactly (no money is created or lost to rounding).
 *   • `custom` — occupant weights (e.g. a 2-bedroom unit weighs 2, a bedsitter
 *                1). Shares are proportional; leftover cents go to the units
 *                with the largest fractional entitlement (largest-remainder),
 *                ties broken by input order.
 *
 * Every split also produces the exact human-readable formula that is persisted
 * on the unit bill and printed in the tenant's WhatsApp message:
 *
 *   `KES 12,000 ÷ 4 occupied units = KES 3,000 per unit`
 *   `KES 10,000 ÷ 3 occupied units = KES 3,333.33 each (+KES 0.01 on Unit 2
 *    to reconcile rounding)`
 */
import { formatKESDecimal } from "./format";

export type SplitMethod = "equal" | "custom";

export interface SplitUnit {
  tenantId: string;
  /** Display label (unit number) used inside the rounding note. */
  label: string;
  /** Custom weight; ignored for `equal` (treated as 1). */
  weight?: number;
}

export interface SplitShare {
  tenantId: string;
  label: string;
  share: number;
  weight: number;
}

export interface SplitResult {
  method: SplitMethod;
  total: number;
  unitCount: number;
  shares: SplitShare[];
  /** Group formula, stored on every unit bill row for the period. */
  formula: string;
  /** True when cents had to be reconciled onto individual units. */
  roundingAdjusted: boolean;
}

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/**
 * Splits `total` across `units` and returns exact shares plus the formula.
 *
 * Guarantees:
 *   • every share is ≥ 0 and rounded to the cent;
 *   • `Σ shares === round2(total)` (to the cent, always);
 *   • the formula names the exact per-unit figure the tenant can verify.
 */
export function splitUtilityShares(input: {
  total: number;
  units: SplitUnit[];
  method?: SplitMethod;
}): SplitResult {
  const method: SplitMethod = input.method === "custom" ? "custom" : "equal";
  const total = round2(input.total);
  const units = input.units;

  if (units.length === 0) {
    return {
      method,
      total,
      unitCount: 0,
      shares: [],
      formula: `No occupied units — nothing to split (${formatKESDecimal(total)} unallocated)`,
      roundingAdjusted: false,
    };
  }

  const totalCents = Math.round(total * 100);
  const count = units.length;

  // Normalised integer weights (equal split → every unit weighs 1).
  const weights = units.map((unit) =>
    method === "custom"
      ? Math.max(0, Math.round((Number(unit.weight) || 1) * 1000))
      : 1000
  );
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);

  // Largest-remainder allocation on integer cents.
  const raw = weights.map((weight) => (totalCents * weight) / (weightSum || 1));
  const floors = raw.map((value) => Math.floor(value));
  let leftover = totalCents - floors.reduce((sum, value) => sum + value, 0);

  const order = raw
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);

  const cents = [...floors];
  let cursor = 0;
  while (leftover > 0 && order.length > 0) {
    cents[order[cursor % order.length].index] += 1;
    leftover -= 1;
    cursor += 1;
  }

  const shares: SplitShare[] = units.map((unit, index) => ({
    tenantId: unit.tenantId,
    label: unit.label || `Unit ${index + 1}`,
    share: cents[index] / 100,
    weight: method === "custom" ? (Number(unit.weight) || 1) : 1,
  }));

  // True only when the exact entitlements had fractional cents that had to be
  // moved to make Σ shares exact — never merely because weights differ.
  const roundingAdjusted = raw.some(
    (value) => Math.abs(value - Math.floor(value)) > 1e-9
  );

  const trimWeight = (weight: number) =>
    Number.isInteger(weight)
      ? String(weight)
      : weight.toFixed(3).replace(/\.?0+$/, "");

  // The formula the tenant (and the auditor) reads back.
  let formula: string;
  if (method === "custom") {
    const parts = shares
      .map(
        (share) =>
          `${share.label} ×${trimWeight(share.weight)} → ${formatKESDecimal(share.share)}`
      )
      .join(", ");
    formula = `${formatKESDecimal(total)} split by occupant weight across ${count} occupied unit${count === 1 ? "" : "s"}: ${parts}`;
    if (roundingAdjusted) {
      formula += " (leftover cents reconciled so the shares add up exactly)";
    }
  } else {
    const baseShare = shares[0].share;
    const uniform = shares.every(
      (share) => Math.abs(share.share - baseShare) < 0.005
    );
    const head = `${formatKESDecimal(total)} ÷ ${count} occupied unit${count === 1 ? "" : "s"}`;
    if (uniform) {
      formula = `${head} = ${formatKESDecimal(baseShare)} per unit`;
    } else {
      // The modal (median) share is the "each" figure; name the units that
      // absorbed the leftover cent and by how much, so the arithmetic adds up
      // when the tenant checks it: "…= KES 3,333.33 each (+KES 0.01 on Unit A
      // to reconcile rounding)".
      const modal = shares
        .map((share) => share.share)
        .sort((a, b) => a - b)[Math.floor(count / 2)];
      const adjusted = shares.filter(
        (share) => Math.abs(share.share - modal) > 0.005
      );
      const notes = adjusted
        .map((share) => {
          const delta = round2(share.share - modal);
          const sign = delta < 0 ? "−" : "+";
          return `${sign}${formatKESDecimal(Math.abs(delta))} on ${share.label}`;
        })
        .join(", ");
      formula = `${head} = ${formatKESDecimal(modal)} each (${notes} to reconcile rounding)`;
    }
  }

  return { method, total, unitCount: count, shares, formula, roundingAdjusted };
}
