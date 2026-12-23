"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { formatKES, formatPeriodLabel, formatPlotName } from "@/lib/format";
import type { LedgerKpis } from "@/lib/ledger-filter";

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

export function ProgressBar({
  value,
  label,
  className = "",
}: {
  value: number;
  label: string;
  className?: string;
}) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
      className={`h-1.5 overflow-hidden rounded-full bg-group ${className}`}
    >
      <div className="h-full rounded-full bg-emerald-600" style={{ width: `${Math.min(100, value)}%` }} />
    </div>
  );
}

const cardClass =
  "flex min-w-0 flex-col rounded-2xl border border-hairline bg-card p-3.5 text-left shadow-card transition hover:border-hairline-strong hover:bg-slate-50 sm:p-4";
const title = "text-xs font-semibold text-slate-600";
const figure = "num mt-1 text-lg leading-tight font-bold tracking-tight sm:text-xl";
const detail = "num mt-1.5 text-xs text-slate-600";

/** The four figures above the ledger, for the plots currently selected. */
export function KpiStrip({
  kpis,
  period,
  currency,
  commissionEarned,
  deposits,
  onShowPayments,
  onShowArrears,
  onShowVacant,
}: {
  kpis: LedgerKpis;
  period: string;
  currency: string;
  /** Agency commission on this month's rent. */
  commissionEarned: number;
  /** Deposits per plot, shown when the deposits card is opened. */
  deposits: Array<{ plotId: string; plotName: string; amount: number; withLandlord: boolean }>;
  onShowPayments: () => void;
  onShowArrears: () => void;
  onShowVacant: () => void;
}) {
  const [showDeposits, setShowDeposits] = useState(false);
  const money = (value: number) => formatKES(value, currency);
  const collectedPct = percent(kpis.collected, kpis.expected);
  const occupancy = percent(kpis.occupied, kpis.occupied + kpis.vacant);
  const held = deposits.filter((row) => row.amount > 0);
  return (
    <section aria-label="Key figures" className="space-y-3">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <button type="button" onClick={onShowPayments} className={cardClass}>
          <span className={title}>Rent collected, {formatPeriodLabel(period)}</span>
          <span className={`${figure} text-collected`}>{money(kpis.collected)}</span>
          <ProgressBar value={collectedPct} label="Share of expected rent collected" className="mt-2 w-full" />
          <span className={detail}>
            <strong className="text-slate-900">{collectedPct}%</strong> of {money(kpis.expected)}
          </span>
          <span className="num mt-2 grid w-full gap-x-3 gap-y-0.5 border-t border-hairline pt-2 text-xs text-slate-600">
            <span className="flex flex-wrap justify-between gap-x-2">
              Landlord direct <strong className="whitespace-nowrap text-slate-900">{money(kpis.collectedDirect)}</strong>
            </span>
            <span className="flex flex-wrap justify-between gap-x-2">
              Agency collected{" "}
              <strong className="whitespace-nowrap text-slate-900">{money(kpis.collected - kpis.collectedDirect)}</strong>
            </span>
          </span>
        </button>

        <button type="button" onClick={onShowArrears} className={cardClass}>
          <span className={title}>Active arrears</span>
          <span className={`${figure} ${kpis.arrears > 0 ? "text-arrears" : "text-collected"}`}>
            {money(kpis.arrears)}
          </span>
          <span className={detail}>
            {kpis.overdueUnits === 0 ? (
              "No unit is in arrears"
            ) : (
              <>
                <strong className="text-slate-900">{kpis.overdueUnits}</strong>{" "}
                {kpis.overdueUnits === 1 ? "unit" : "units"} in arrears
              </>
            )}
          </span>
          {kpis.dueSoon > 0 ? <span className={detail}>{money(kpis.dueSoon)} more is due soon</span> : null}
        </button>

        <button
          type="button"
          onClick={() => setShowDeposits((open) => !open)}
          aria-expanded={showDeposits}
          className={cardClass}
        >
          <span className={`${title} flex w-full items-center justify-between gap-2`}>
            Security deposits in trust
            <ChevronDown className={`h-4 w-4 shrink-0 transition ${showDeposits ? "rotate-180" : ""}`} aria-hidden />
          </span>
          <span className={`${figure} text-slate-900`}>{money(kpis.depositsHeld)}</span>
          <span className={detail}>Not part of rent or payouts</span>
          {kpis.depositsWithLandlords > 0 ? (
            <span className={detail}>Landlords hold {money(kpis.depositsWithLandlords)} more</span>
          ) : null}
        </button>

        <button type="button" onClick={onShowVacant} className={cardClass}>
          <span className={title}>Occupancy and commission</span>
          <span className={`${figure} text-slate-900`}>{occupancy}% occupied</span>
          <span className={detail}>
            <strong className="text-slate-900">{kpis.occupied}</strong> occupied,{" "}
            <strong className="text-slate-900">{kpis.vacant}</strong> vacant
            {kpis.unlistedVacant > 0 ? ` (${kpis.unlistedVacant} not on the ledger yet)` : ""}
          </span>
          <span className="num mt-2 w-full border-t border-hairline pt-2 text-xs text-slate-600">
            Commission earned <strong className="whitespace-nowrap text-slate-900">{money(commissionEarned)}</strong>
          </span>
        </button>
      </div>

      {showDeposits ? (
        <div className="rounded-2xl border border-hairline bg-card px-4 py-3 shadow-card">
          <h3 className="text-sm font-semibold text-slate-900">Deposits by plot</h3>
          {held.length === 0 ? (
            <p className="mt-1 text-sm text-slate-600">No deposits are on file for these plots.</p>
          ) : (
            <ul className="mt-1 divide-y divide-hairline">
              {held.map((row) => (
                <li key={row.plotId} className="flex items-baseline justify-between gap-4 py-2 text-sm">
                  <span className="text-slate-700">
                    {formatPlotName(row.plotName)}
                    {row.withLandlord ? <span className="text-slate-500"> (held by the landlord)</span> : null}
                  </span>
                  <span className="num font-semibold text-slate-900">{money(row.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </section>
  );
}
