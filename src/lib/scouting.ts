/**
 * Scouting / viewing fees and shop commissions (Eldoret market rules).
 *
 * Pure functions so the numbers are testable and identical wherever they are
 * quoted (WhatsApp, scouting sheet, A4 tick sheet):
 *
 *   • viewings on units renting BELOW KSh 5,000  → KSh 1,200 per viewing
 *   • viewings on units renting KSh 5,000+       → KSh 1,500 per viewing
 *   • shops smaller than 3,000 sq ft             → 50% of one month's rent
 *   • commitment (reservation) fee               → 50% of the viewing fee,
 *                                                  credited against the first
 *                                                  month's rent on signing
 */
import { formatKES } from "./format";

export const VIEWING_FEE_LOW = 1_200;
export const VIEWING_FEE_HIGH = 1_500;
export const VIEWING_FEE_THRESHOLD = 5_000;
export const SHOP_COMMISSION_SQFT_LIMIT = 3_000;
export const SHOP_COMMISSION_RATE = 0.5;
export const COMMITMENT_FEE_RATE = 0.5;

export type PropertyKind = "bedsitter" | "one_bedroom" | "two_bedroom" | "bungalow" | "shop" | "office";

export interface ScoutingFeeInput {
  propertyKind: PropertyKind;
  monthlyRent: number;
  /** Shops/offices only. */
  sizeSqFt?: number;
  /** Number of viewings being charged (default 1). */
  viewings?: number;
  /** True when the scout reserved the unit for the prospective tenant. */
  withCommitment?: boolean;
}

export interface ScoutingFeeResult {
  propertyKind: PropertyKind;
  monthlyRent: number;
  viewingFee: number;
  viewings: number;
  viewingTotal: number;
  commitmentFee: number;
  shopCommission: number;
  /** What the prospect pays today (viewing + commitment). */
  payableNow: number;
  /** What the scout earns once the deal closes. */
  scoutEarnings: number;
  notes: string[];
}

export function computeScoutingFees(input: ScoutingFeeInput): ScoutingFeeResult {
  const monthlyRent = Math.max(0, Number(input.monthlyRent) || 0);
  const viewings = Math.max(1, Math.floor(Number(input.viewings) || 1));
  const isShop = input.propertyKind === "shop" || input.propertyKind === "office";
  const sizeSqFt = Number(input.sizeSqFt) || 0;

  const viewingFee = monthlyRent < VIEWING_FEE_THRESHOLD ? VIEWING_FEE_LOW : VIEWING_FEE_HIGH;
  const viewingTotal = viewingFee * viewings;
  const commitmentFee = input.withCommitment
    ? Math.round(viewingFee * COMMITMENT_FEE_RATE)
    : 0;

  const shopCommission =
    isShop && sizeSqFt > 0 && sizeSqFt < SHOP_COMMISSION_SQFT_LIMIT
      ? Math.round(monthlyRent * SHOP_COMMISSION_RATE)
      : 0;

  const notes: string[] = [
    monthlyRent < VIEWING_FEE_THRESHOLD
      ? `Rent below ${formatKES(VIEWING_FEE_THRESHOLD)} → viewing fee ${formatKES(VIEWING_FEE_LOW)}.`
      : `Rent ${formatKES(VIEWING_FEE_THRESHOLD)} or above → viewing fee ${formatKES(VIEWING_FEE_HIGH)}.`,
  ];
  if (commitmentFee > 0) {
    notes.push(
      `Commitment fee ${formatKES(commitmentFee)} reserves the unit and is credited against the first month's rent.`
    );
  }
  if (isShop) {
    notes.push(
      sizeSqFt > 0 && sizeSqFt < SHOP_COMMISSION_SQFT_LIMIT
        ? `Shop under ${SHOP_COMMISSION_SQFT_LIMIT.toLocaleString("en-KE")} sq ft → 50% of one month's rent (${formatKES(shopCommission)}).`
        : `Shop commission applies only under ${SHOP_COMMISSION_SQFT_LIMIT.toLocaleString("en-KE")} sq ft.`
    );
  }

  return {
    propertyKind: input.propertyKind,
    monthlyRent,
    viewingFee,
    viewings,
    viewingTotal,
    commitmentFee,
    shopCommission,
    payableNow: viewingTotal + commitmentFee,
    scoutEarnings: viewingTotal + shopCommission + commitmentFee,
    notes,
  };
}
