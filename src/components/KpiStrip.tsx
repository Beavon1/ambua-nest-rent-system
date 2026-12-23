import React from "react";
import { formatKES, formatPeriodLabel } from "@/lib/format";
import type { LedgerKpis } from "@/lib/ledger-filter";

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

function Bar({ value, label }: { value: number; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
      className="mt-3 h-2 overflow-hidden rounded-full bg-group"
    >
      <div className="h-full rounded-full bg-collected" style={{ width: `${Math.min(100, value)}%` }} />
    </div>
  );
}

/** The four figures above the ledger, for the plots currently selected. */
export function KpiStrip({
  kpis,
  period,
  currency,
  onShowArrears,
  onShowVacant,
}: {
  kpis: LedgerKpis;
  period: string;
  currency: string;
  onShowArrears: () => void;
  onShowVacant: () => void;
}) {
  const money = (value: number) => formatKES(value, currency);
  const collectedPct = percent(kpis.collected, kpis.expected);
  const units = kpis.occupied + kpis.vacant;
  const occupancy = percent(kpis.occupied, units);
  const tile = "flex min-w-0 flex-col items-stretch bg-card p-3.5 text-left sm:p-5";
  const title = "text-sm font-medium text-slate-600";
  const figure = "num mt-1 text-lg font-bold tracking-tight sm:text-2xl";
  return (
    <section
      aria-label="Key figures"
      className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-hairline bg-hairline shadow-card xl:grid-cols-4"
    >
      <div className={tile}>
        <p className={title}>Collected, {formatPeriodLabel(period)}</p>
        <p className={`${figure} text-collected`}>{money(kpis.collected)}</p>
        <Bar value={collectedPct} label="Share of expected rent collected" />
        <p className="num mt-2 text-sm text-slate-600">
          <strong className="text-slate-900">{collectedPct}%</strong> of {money(kpis.expected)} expected
        </p>
      </div>
      <button type="button" onClick={onShowArrears} className={`${tile} hover:bg-group`}>
        <p className={title}>Active arrears</p>
        <p className={`${figure} ${kpis.arrears > 0 ? "text-arrears" : "text-collected"}`}>{money(kpis.arrears)}</p>
        <p className="num mt-2 text-sm text-slate-600">
          {kpis.unpaidUnits === 0
            ? "Every unit is paid up"
            : `${kpis.unpaidUnits} unpaid ${kpis.unpaidUnits === 1 ? "unit" : "units"}`}
        </p>
      </button>
      <div className={tile}>
        <p className={title}>Deposits held in trust</p>
        <p className={`${figure} text-slate-900`}>{money(kpis.depositsHeld)}</p>
        <p className="mt-2 text-sm text-slate-600">Kept apart from rent and payouts</p>
      </div>
      <button type="button" onClick={onShowVacant} className={`${tile} hover:bg-group`}>
        <p className={title}>Occupancy</p>
        <p className={`${figure} text-slate-900`}>{occupancy}%</p>
        <Bar value={occupancy} label="Occupied units" />
        <p className="num mt-2 text-sm text-slate-600">
          {kpis.occupied} occupied, {kpis.vacant} vacant
          {kpis.unlistedVacant > 0 ? ` (${kpis.unlistedVacant} not on the ledger yet)` : ""}
        </p>
      </button>
    </section>
  );
}
