/**
 * Ambua Nest Realty's official rate card — property VIEWING FEES for units that
 * are already posted (TikTok `@ambuanestrealty` / `portal.ambuanestrealty.co.ke`)
 * and CUSTOM HOUSE-HUNTING fees for active scouting by budget.
 *
 * WHY THIS FILE IS PURE:
 *
 *   The desk assistant quotes these numbers, the portal can quote them, and
 *   the tests pin them. All three must read from one source, because a typo in
 *   a prompt is a typo in a price. Nothing here touches the database, the
 *   network or the environment, so it is safe to import from a client
 *   component and from `tsx --test`.
 *
 * MULTI-TENANT RULE — read before importing:
 *
 *   This rate card belongs to Ambua Nest Realty ONLY. It is rendered into the
 *   assistant's system instruction exclusively when the active workspace is
 *   Ambua Nest Realty (see `branding.ts` → `isPlatform`). Another agency's
 *   tenants, landlords and agents must never be quoted these fees, these
 *   commitment balances or these payment rails; their own workspace settings
 *   answer instead.
 */
import { formatKES } from "@/lib/format";

/** Property kinds this rate card covers. We do not let single rooms. */
export type RateCardUnitKind = "bedsitter" | "one_bedroom" | "two_bedroom" | "shop";

/** Budget bands used by the custom house-hunting (active scouting) service. */
export interface ScoutingFeeTier {
  /** Inclusive lower bound of the client's monthly budget, in KES. */
  minBudget: number;
  /** Inclusive upper bound, or `null` for the open-ended top tier. */
  maxBudget: number | null;
  /** What this tier's scouting service normally costs. */
  standard: number;
  /** The discounted fee we quote for active scouting. */
  discounted: number;
  /** Non-refundable fee paid upfront to launch scouting. */
  commitment: number;
  /** Paid once the client accepts the property we secure. */
  balance: number;
  /** Human-readable band, e.g. "KSh 12,000 – 19,999". */
  label: string;
  /** What this band typically gets the client. */
  propertyLabel: string;
}

export interface ViewingFeeTier {
  /** Inclusive lower bound of the unit's monthly rent, in KES. */
  minRent: number;
  /** Inclusive upper bound, or `null` for the open-ended top tier. */
  maxRent: number | null;
  /** Fee paid at the meeting point before heading to the property. */
  fee: number;
  /** Which unit kind the tier is written for. `null` = any kind, by rent. */
  unitKind: RateCardUnitKind | null;
  label: string;
}

/** Viewing fees for units that are already posted on our feed. */
export const VIEWING_FEE_TIERS: readonly ViewingFeeTier[] = [
  {
    minRent: 0,
    maxRent: 4_999,
    fee: 1_500,
    unitKind: "bedsitter",
    label: "Bedsitter (rent below KSh 5,000)",
  },
  {
    minRent: 5_000,
    maxRent: null,
    fee: 2_000,
    unitKind: "bedsitter",
    label: "Bedsitter (rent KSh 5,000 and above)",
  },
  {
    minRent: 0,
    maxRent: 19_999,
    fee: 2_500,
    unitKind: "one_bedroom",
    label: "1-Bedroom (rent below KSh 20,000)",
  },
  {
    minRent: 20_000,
    maxRent: 29_999,
    fee: 3_000,
    unitKind: null,
    label: "Rent KSh 20,000 – 29,999",
  },
  {
    minRent: 30_000,
    maxRent: 39_999,
    fee: 4_500,
    unitKind: null,
    label: "Rent KSh 30,000 – 39,999",
  },
  {
    minRent: 40_000,
    maxRent: 49_999,
    fee: 6_000,
    unitKind: null,
    label: "Rent KSh 40,000 – 49,999",
  },
  {
    minRent: 50_000,
    maxRent: 69_999,
    fee: 7_500,
    unitKind: null,
    label: "Rent KSh 50,000 – 69,999",
  },
];

/** Custom house-hunting fees (active scouting by budget and preferences). */
export const SCOUTING_FEE_TIERS: readonly ScoutingFeeTier[] = [
  {
    minBudget: 0,
    maxBudget: 4_999,
    standard: 1_500,
    discounted: 1_000,
    commitment: 500,
    balance: 500,
    label: "KSh 0 – 4,999",
    propertyLabel: "Bedsitter",
  },
  {
    minBudget: 5_000,
    maxBudget: 11_999,
    standard: 2_000,
    discounted: 2_000,
    commitment: 1_000,
    balance: 1_000,
    label: "KSh 5,000 – 11,999",
    propertyLabel: "Bedsitter / Studio",
  },
  {
    minBudget: 12_000,
    maxBudget: 19_999,
    standard: 2_500,
    discounted: 2_500,
    commitment: 1_000,
    balance: 1_500,
    label: "KSh 12,000 – 19,999",
    propertyLabel: "1-Bedroom / Standard",
  },
  {
    minBudget: 20_000,
    maxBudget: 29_999,
    standard: 3_000,
    discounted: 2_500,
    commitment: 1_500,
    balance: 1_000,
    label: "KSh 20,000 – 29,999",
    propertyLabel: "1-Bedroom / 2-Bedroom",
  },
  {
    minBudget: 30_000,
    maxBudget: 39_999,
    standard: 4_500,
    discounted: 4_000,
    commitment: 1_500,
    balance: 2_500,
    label: "KSh 30,000 – 39,999",
    propertyLabel: "2-Bedroom / Executive",
  },
  {
    minBudget: 40_000,
    maxBudget: 49_999,
    standard: 6_000,
    discounted: 5_500,
    commitment: 1_500,
    balance: 4_000,
    label: "KSh 40,000 – 49,999",
    propertyLabel: "2-Bedroom / Townhouse",
  },
  {
    minBudget: 50_000,
    maxBudget: 69_999,
    standard: 7_500,
    discounted: 7_000,
    commitment: 1_500,
    balance: 5_500,
    label: "KSh 50,000 – 69,999",
    propertyLabel: "Townhouse / Commercial",
  },
];

export interface ViewingFeeQuote {
  /** The tier's printed label, so the reply can say what it is quoting. */
  tier: string;
  fee: number;
  monthlyRent: number;
  unitKind: RateCardUnitKind;
}

const inRange = (
  value: number,
  min: number,
  max: number | null
): boolean => value >= min && (max === null || value <= max);

/**
 * The viewing fee for a unit that is already posted, or `null` when the rent is
 * above the last printed tier (the desk quotes those separately).
 *
 * Bedsitters and 1-bedrooms have their own bands; 2-bedrooms and shops follow
 * the rent bands, which start at KSh 20,000 (anything cheaper falls into the
 * standard 1-bedroom band, exactly as the printed card does).
 */
export function quoteViewingFee(
  unitKind: RateCardUnitKind,
  monthlyRent: number
): ViewingFeeQuote | null {
  const rent = Math.max(0, Math.round(Number(monthlyRent) || 0));

  // A unit kind with its own printed band (bedsitter, 1-bedroom) wins first.
  const ownBand =
    unitKind === "bedsitter" || unitKind === "one_bedroom"
      ? VIEWING_FEE_TIERS.find(
          (t) => t.unitKind === unitKind && inRange(rent, t.minRent, t.maxRent)
        )
      : undefined;

  // Then the rent bands that apply to any unit type (KSh 20,000 and above).
  const rentBand = VIEWING_FEE_TIERS.find(
    (t) => t.unitKind === null && inRange(rent, t.minRent, t.maxRent)
  );

  // A 2-bedroom or shop below KSh 20,000 uses the standard band, exactly as
  // the printed card does (there is no separate cheap 2-bedroom line).
  const standardBand = VIEWING_FEE_TIERS.find(
    (t) => t.unitKind === "one_bedroom" && inRange(rent, t.minRent, t.maxRent)
  );

  const tier = ownBand ?? rentBand ?? standardBand;
  if (!tier) return null;
  return { tier: tier.label, fee: tier.fee, monthlyRent: rent, unitKind };
}

/** The scouting tier that matches a client's monthly budget, or `null`. */
export function quoteScoutingFee(monthlyBudget: number): ScoutingFeeTier | null {
  const budget = Math.max(0, Math.round(Number(monthlyBudget) || 0));
  return (
    SCOUTING_FEE_TIERS.find((t) => inRange(budget, t.minBudget, t.maxBudget)) ??
    null
  );
}

/** One-line summary of a custom house-hunting tier, ready to quote verbatim. */
export function describeScoutingTier(tier: ScoutingFeeTier): string {
  return [
    `Budget ${tier.label} (${tier.propertyLabel}):`,
    `standard fee ${formatKES(tier.standard)},`,
    `discounted fee ${formatKES(tier.discounted)}`,
    `(${formatKES(tier.commitment)} commitment fee upfront + ${formatKES(tier.balance)} balance on acceptance).`,
  ].join(" ");
}

/**
 * Property management commission range. Landlords who engage Ambua Nest Realty
 * to manage their rental units pay a percentage of the monthly rent collected.
 * The exact rate within the band depends on the portfolio size and services
 * requested; the desk quotes the final figure.
 */
export const MANAGEMENT_COMMISSION_MIN_PERCENT = 5;
export const MANAGEMENT_COMMISSION_MAX_PERCENT = 6;

/** Renders the whole rate card for the model's system instruction. */
export function renderRateCardPrompt(): string {
  const viewingLines = VIEWING_FEE_TIERS.map(
    (tier) => `- ${tier.label}: ${formatKES(tier.fee)}`
  ).join("\n");

  const scoutingLines = SCOUTING_FEE_TIERS.map((tier) => {
    const standard =
      tier.standard === tier.discounted
        ? `fee ${formatKES(tier.standard)}`
        : `standard ${formatKES(tier.standard)} | discounted ${formatKES(tier.discounted)}`;
    return `- Budget ${tier.label} (${tier.propertyLabel}): ${standard} (${formatKES(tier.commitment)} commitment fee + ${formatKES(tier.balance)} balance)`;
  }).join("\n");

  return [
    "PROPERTY VIEWING FEES (units that are already posted on TikTok @ambuanestrealty or on our portal):",
    viewingLines,
    "Viewing terms: paid instantly when the client meets our agent at the designated meeting point, before heading to the property. No advance booking fee is required. If the unit does not suit the client, we show another option in the same budget bracket at no extra cost.",
    "",
    "CUSTOM HOUSE-HUNTING (active scouting by budget and preferences):",
    scoutingLines,
    "Scouting terms: the non-refundable Commitment Fee is paid upfront to launch active scouting. The balance is paid immediately once the client accepts the secured property. Scouting continues actively until the ideal property is found.",
    "",
    `PROPERTY MANAGEMENT COMMISSION (${MANAGEMENT_COMMISSION_MIN_PERCENT}%–${MANAGEMENT_COMMISSION_MAX_PERCENT}% of monthly rent collected):`,
    `- Landlords who engage Ambua Nest Realty to manage their rental units pay a commission of ${MANAGEMENT_COMMISSION_MIN_PERCENT}% to ${MANAGEMENT_COMMISSION_MAX_PERCENT}% of the monthly rent collected.`,
    "- The exact rate within the band depends on portfolio size, unit type, and services requested (tenant sourcing, rent collection, maintenance coordination, etc.).",
    "- Commission is deducted from the rent collected and remitted to the landlord with a monthly statement. No upfront management fee is charged.",
    "- The desk quotes the final commission rate after reviewing the specific property and management scope.",
  ].join("\n");
}
