/**
 * Commission, rent due day, settlement window and collection mode of a plot.
 *
 * Each setting on a plot may be left unset, and then follows the agency's
 * default. Every screen, statement and reminder reads the terms from here, so
 * they can never disagree. Pure and client-safe.
 */

import {
  legacyCollectionMode,
  normalizeRentCollectionMode,
} from "./repair-routing";

export type CollectionMode = "direct_to_landlord" | "agency_collected_remit";
export type CommissionType = "percent" | "flat";

export const COLLECTION_MODES: Array<{ id: CollectionMode; label: string; hint: string }> = [
  {
    id: "agency_collected_remit",
    label: "Agency collects, then pays landlord",
    hint: "Tenants pay the agency. The landlord is paid the rent less commission and approved expenses.",
  },
  {
    id: "direct_to_landlord",
    label: "Tenants pay landlord directly",
    hint: "Tenants pay the landlord's own account. The landlord owes the agency its commission and any expenses the agency paid.",
  },
];

export function isCollectionMode(value: unknown): value is CollectionMode {
  return value === "direct_to_landlord" || value === "agency_collected_remit";
}

export function collectionModeLabel(mode: string): string {
  return (COLLECTION_MODES.find((item) => item.id === mode) ?? COLLECTION_MODES[0]).label;
}

/** Agency columns holding the defaults. */
export interface AgencyTermsRow {
  /** New (migration 0032) workspace default; wins over the legacy column. */
  defaultRentCollectionMode?: string | null;
  collectionModeDefault?: string | null;
  commissionTypeDefault?: string | null;
  defaultCommissionRate?: number | null;
  defaultCommissionFlat?: number | string | null;
  rentDueDayDefault?: number | null;
  rentGraceDaysDefault?: number | null;
  settlementStartDayDefault?: number | null;
  settlementEndDayDefault?: number | null;
  settlementMonthOffsetDefault?: number | null;
}

/** Plot columns; an empty or null value follows the agency default. */
export interface PlotTermsRow {
  /** New (migration 0032) property override; wins over the legacy column. */
  rentCollectionMode?: string | null;
  collectionMode?: string | null;
  commissionType?: string | null;
  commissionRate?: number | null;
  commissionFlat?: number | string | null;
  rentDueDay?: number | null;
  rentGraceDays?: number | null;
  settlementStartDay?: number | null;
  settlementEndDay?: number | null;
  settlementMonthOffset?: number | null;
}

export interface PlotTerms {
  collectionMode: CollectionMode;
  commissionType: CommissionType;
  /** Percentage of rent collected; 0 while a flat fee applies. */
  commissionRate: number;
  /** Flat monthly fee in KES; 0 while a percentage applies. */
  commissionFlat: number;
  rentDueDay: number;
  /** Days after the due day before unpaid rent counts as overdue. */
  rentGraceDays: number;
  settlementStartDay: number;
  settlementEndDay: number;
  /** 0 = settled in the rent month itself, 1 = in the following month. */
  settlementMonthOffset: 0 | 1;
}

const cents = (value: number) => Math.round((Number(value) || 0) * 100) / 100;
const day = (value: unknown, fallback: number) => {
  const parsed = Math.round(Number(value));
  return parsed >= 1 && parsed <= 31 ? parsed : fallback;
};

/** A percentage between 0 and 100, or the fallback when it is not one. */
export function normaliseCommissionRate(value: unknown, fallback: number): number {
  const rate = value === null || value === undefined || value === "" ? NaN : Number(value);
  return Number.isFinite(rate) && rate >= 0 && rate <= 100 ? cents(rate) : fallback;
}

export function agencyTerms(agency: AgencyTermsRow | null | undefined): PlotTerms {
  const flat = agency?.commissionTypeDefault === "flat";
  const start = day(agency?.settlementStartDayDefault, 15);
  return {
    collectionMode:
      // Migration 0032 column first (backfilled from the legacy one on deploy),
      // then the legacy default, then the historical fallback.
      (legacyCollectionMode(
        normalizeRentCollectionMode(agency?.defaultRentCollectionMode)
      ) as CollectionMode) ||
      (isCollectionMode(agency?.collectionModeDefault)
        ? agency.collectionModeDefault
        : "agency_collected_remit"),
    commissionType: flat ? "flat" : "percent",
    commissionRate: flat ? 0 : normaliseCommissionRate(agency?.defaultCommissionRate, 0),
    commissionFlat: flat ? cents(Number(agency?.defaultCommissionFlat)) : 0,
    rentDueDay: day(agency?.rentDueDayDefault, 5),
    rentGraceDays: Math.max(0, Math.round(Number(agency?.rentGraceDaysDefault) || 0)),
    settlementStartDay: start,
    settlementEndDay: Math.max(start, day(agency?.settlementEndDayDefault, start)),
    settlementMonthOffset: agency?.settlementMonthOffsetDefault === 0 ? 0 : 1,
  };
}

/** The plot's own setting where it has one, the agency default otherwise. */
export function resolvePlotTerms(
  plot: PlotTermsRow | null | undefined,
  agency: AgencyTermsRow | null | undefined
): PlotTerms {
  const terms = agencyTerms(agency);
  if (!plot) return terms;
  // Migration 0032 columns are authoritative; the legacy `collectionMode`
  // column is mirrored on write and only used when the new one is empty.
  const routedMode = normalizeRentCollectionMode(plot.rentCollectionMode);
  if (routedMode) {
    terms.collectionMode = legacyCollectionMode(routedMode) as CollectionMode;
  } else if (isCollectionMode(plot.collectionMode)) {
    terms.collectionMode = plot.collectionMode;
  }
  if (plot.commissionType === "flat") {
    terms.commissionType = "flat";
    terms.commissionRate = 0;
    terms.commissionFlat = cents(Number(plot.commissionFlat));
  } else if (plot.commissionType === "percent") {
    terms.commissionType = "percent";
    terms.commissionRate = normaliseCommissionRate(plot.commissionRate, 0);
    terms.commissionFlat = 0;
  }
  terms.rentDueDay = day(plot.rentDueDay ?? NaN, terms.rentDueDay);
  if (plot.rentGraceDays !== null && plot.rentGraceDays !== undefined) {
    terms.rentGraceDays = Math.max(0, Math.round(Number(plot.rentGraceDays) || 0));
  }
  // The window is one setting: start, end and month are overridden together.
  if (plot.settlementStartDay) {
    terms.settlementStartDay = day(plot.settlementStartDay, terms.settlementStartDay);
    terms.settlementEndDay = Math.max(
      terms.settlementStartDay,
      day(plot.settlementEndDay ?? NaN, terms.settlementStartDay)
    );
    if (plot.settlementMonthOffset === 0 || plot.settlementMonthOffset === 1) {
      terms.settlementMonthOffset = plot.settlementMonthOffset;
    }
  }
  return terms;
}

/* -------------------------------------------------------------- commission */

type CommissionTerms = Pick<PlotTerms, "commissionType" | "commissionRate" | "commissionFlat">;

/**
 * Commission earned on the rent collected in a month. A flat fee is earned once
 * any rent has come in, so an empty or future month never shows as income.
 */
export function commissionOn(rentCollected: number, terms: CommissionTerms): number {
  const rent = Math.max(Number(rentCollected) || 0, 0);
  if (terms.commissionType === "flat") return rent > 0 ? cents(terms.commissionFlat) : 0;
  return cents((rent * terms.commissionRate) / 100);
}

/** "7.5%" or "KES 3,000 flat". */
export function commissionLabel(terms: CommissionTerms): string {
  return terms.commissionType === "flat"
    ? `KES ${terms.commissionFlat.toLocaleString("en-KE")} flat`
    : `${terms.commissionRate}%`;
}

/** "7.5% of rent collected" or "KES 3,000 flat per month". */
export function commissionBasis(terms: CommissionTerms): string {
  return `${commissionLabel(terms)} ${terms.commissionType === "flat" ? "per month" : "of rent collected"}`;
}

/* ------------------------------------------------------------------- dates */

export function ordinal(value: number): string {
  const tens = value % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][value % 10] ?? "th");
  return `${value}${suffix}`;
}

/** A day of a month; the 31st becomes the last day of a shorter month. */
export function dayOfMonth(period: string, dayNumber: number, monthOffset = 0): string {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) return "";
  const first = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + monthOffset, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(Math.max(1, dayNumber), last));
  return first.toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** "15th" or "15th–16th". */
export function settlementDaysLabel(terms: PlotTerms): string {
  return terms.settlementStartDay === terms.settlementEndDay
    ? ordinal(terms.settlementStartDay)
    : `${ordinal(terms.settlementStartDay)}–${ordinal(terms.settlementEndDay)}`;
}

/** "15th–16th of the following month". */
export function settlementLabel(terms: PlotTerms): string {
  return `${settlementDaysLabel(terms)} of the ${terms.settlementMonthOffset === 0 ? "same" : "following"} month`;
}

/** First and last day on which a month's settlement is due. */
export function settlementWindow(period: string, terms: PlotTerms): { start: string; end: string } {
  return {
    start: dayOfMonth(period, terms.settlementStartDay, terms.settlementMonthOffset),
    end: dayOfMonth(period, terms.settlementEndDay, terms.settlementMonthOffset),
  };
}

/** `overdue` only from the day after the window closes. */
export type SettlementFlag = "settled" | "nothing_due" | "upcoming" | "due" | "overdue";

export function settlementFlag(input: {
  settled: boolean;
  outstanding: number;
  start: string;
  end: string;
  today: string;
}): SettlementFlag {
  if (input.settled) return "settled";
  if (input.outstanding <= 0) return "nothing_due";
  if (input.today > input.end) return "overdue";
  return input.today >= input.start ? "due" : "upcoming";
}

/** The date a tenant's rent falls due; a tenant who moved in later owes from then. */
export function tenantRentDueDate(
  period: string,
  terms: Pick<PlotTerms, "rentDueDay">,
  moveInDate = ""
): string {
  const due = dayOfMonth(period, terms.rentDueDay);
  const movedIn = moveInDate.slice(0, 10);
  return movedIn > due && movedIn.slice(0, 7) === period ? movedIn : due;
}

/** True once the due date and the grace days have both passed. */
export function rentIsOverdue(
  dueDate: string,
  terms: Pick<PlotTerms, "rentGraceDays">,
  today: string
): boolean {
  return dueDate !== "" && today > addDays(dueDate, terms.rentGraceDays);
}
