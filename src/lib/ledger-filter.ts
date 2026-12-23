/** Ledger rows, filter pills and headline figures. Pure and client-safe. */
import type { TenantLedgerItem } from "./types";
import { isLiveUnitStatus, unitKey } from "./unit-key";

export type LedgerFilter = "all" | "paid" | "due_soon" | "arrears" | "credit" | "vacant" | "locked";

export const LEDGER_FILTERS: Array<{ id: LedgerFilter; label: string }> = [
  { id: "all", label: "All Units" },
  { id: "paid", label: "Paid" },
  { id: "due_soon", label: "Due soon" },
  { id: "arrears", label: "Arrears" },
  { id: "credit", label: "Credit" },
  { id: "vacant", label: "Vacant" },
  { id: "locked", label: "Locked Out" },
];

const occupied = (row: TenantLedgerItem) => row.status === "active" || row.status === "notice";

export function matchesFilter(row: TenantLedgerItem, filter: LedgerFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "paid":
      return row.paymentStatus === "paid";
    case "due_soon":
      return row.paymentStatus === "due_soon";
    case "arrears":
      return row.paymentStatus === "arrears" || row.paymentStatus === "partial";
    case "credit":
      return row.paymentStatus === "overpaid";
    case "vacant":
      return !occupied(row);
    case "locked":
      return occupied(row) && row.lockoutActive;
  }
}

/**
 * One row per unit. A former tenant's row is left out once the unit has a
 * current record, otherwise a completed move-out would show the unit twice.
 */
export function currentUnits(rows: TenantLedgerItem[]): TenantLedgerItem[] {
  const key = (row: TenantLedgerItem) => `${row.plotId}|${unitKey(row.unitNumber)}`;
  const live = new Set(rows.filter((row) => isLiveUnitStatus(row.status)).map(key));
  const shown = new Set<string>();
  return rows.filter((row) => {
    if (isLiveUnitStatus(row.status)) return true;
    if (live.has(key(row)) || shown.has(key(row))) return false;
    shown.add(key(row));
    return true;
  });
}

export interface LedgerKpis {
  expected: number;
  collected: number;
  /** Unpaid rent past its due date and grace days. */
  arrears: number;
  overdueUnits: number;
  /** Unpaid rent that is not overdue yet. */
  dueSoon: number;
  /** Deposits the agency holds; on direct plots the landlord holds them. */
  depositsHeld: number;
  occupied: number;
  /** Units on the plot record without a tenant, listed on the ledger or not. */
  vacant: number;
  /** Vacant units that nobody has added to the ledger yet. */
  unlistedVacant: number;
}

/** `rows` are the current units; `allRows` also counts money from former tenants. */
export function ledgerKpis(
  rows: TenantLedgerItem[],
  allRows: TenantLedgerItem[],
  plots: Array<{ id: string; totalUnits: number }>
): LedgerKpis {
  const tenants = rows.filter(occupied);
  const unlistedVacant = plots.reduce(
    (total, plot) => total + Math.max(0, plot.totalUnits - rows.filter((row) => row.plotId === plot.id).length),
    0
  );
  const overdue = tenants.filter((row) => matchesFilter(row, "arrears"));
  const sum = (list: TenantLedgerItem[], value: (row: TenantLedgerItem) => number) =>
    list.reduce((total, row) => total + value(row), 0);
  return {
    expected: sum(tenants, (row) => row.expectedForPeriod),
    collected: sum(allRows, (row) => row.paidForPeriod),
    arrears: sum(overdue, (row) => row.balanceForPeriod),
    overdueUnits: overdue.length,
    dueSoon: sum(
      tenants.filter((row) => row.paymentStatus === "due_soon"),
      (row) => row.balanceForPeriod
    ),
    depositsHeld: sum(
      tenants.filter((row) => row.collectionMode !== "direct_to_landlord"),
      (row) => row.depositOnFile
    ),
    occupied: tenants.length,
    vacant: rows.length - tenants.length + unlistedVacant,
    unlistedVacant,
  };
}
