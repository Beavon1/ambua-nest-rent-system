"use client";

import React, { useEffect, useState } from "react";
import type { SettlementBoardData, SettlementRow } from "@/app/api/payouts/route";
import { formatKESDecimal, formatPeriodLabel, formatShortDate } from "@/lib/format";
import type { SettlementFlag } from "@/lib/plot-terms";
import { Pill, api, card, errorText, type PillTone } from "./ui-kit";

export const FLAG: Record<SettlementFlag, { label: string; tone: PillTone }> = {
  settled: { label: "Settled", tone: "good" },
  nothing_due: { label: "Nothing due", tone: "neutral" },
  upcoming: { label: "Not due yet", tone: "neutral" },
  due: { label: "Settlement due", tone: "warn" },
  overdue: { label: "Overdue", tone: "bad" },
};

const isDirect = (row: SettlementRow) => row.collectionMode === "direct_to_landlord";

/** What the agency owes landlords and what landlords owe the agency. */
export function SettlementBoard({
  period,
  version,
  onOpen,
}: {
  period: string;
  /** Changes whenever a payout action may have moved the figures. */
  version: number;
  onOpen: (plotId: string, period: string) => void;
}) {
  const [board, setBoard] = useState<SettlementBoardData | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    api<SettlementBoardData>(`/api/payouts?period=${period}`)
      .then((data) => {
        if (!current) return;
        setBoard(data);
        setError("");
      })
      .catch((err) => current && setError(errorText(err)));
    return () => {
      current = false;
    };
  }, [period, version]);

  if (error) {
    return (
      <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
        {error}
      </p>
    );
  }
  if (!board) return <div className={`${card} h-40 animate-pulse`} aria-label="Loading settlements" />;

  const { totals, alerts, rows } = board;
  const tiles = [
    { label: "Commission earned", value: totals.commission, note: "Both collection modes" },
    { label: "To pay landlords", value: totals.toPayLandlords, note: "From rent the agency holds" },
    { label: "Due from landlords", value: totals.toReceive, note: "Landlords who collect their own rent" },
    { label: "Deposits held in trust", value: totals.depositsHeld, note: "Held by the agency, never part of a payout" },
  ];
  return (
    <div className="space-y-4">
      {alerts.length > 0 ? (
        <section className={card} aria-label="Settlements needing attention">
          <h3 className="text-sm font-bold text-slate-900">Needs attention</h3>
          <ul className="mt-1 divide-y divide-hairline">
            {alerts.map((row) => (
              <li key={`${row.plotId}-${row.billingPeriod}`}>
                <button
                  type="button"
                  onClick={() => onOpen(row.plotId, row.billingPeriod)}
                  className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-left text-sm hover:bg-group"
                >
                  <span className="min-w-0 text-slate-800">
                    <span className="font-semibold">{row.plotName}</span>, {row.periodLabel}:{" "}
                    {isDirect(row)
                      ? `${row.landlordName} owes the agency commission`
                      : `remittance to ${row.landlordName}`}
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="num font-bold text-slate-900">{formatKESDecimal(row.outstanding)}</span>
                    <Pill tone={FLAG[row.flag].tone}>
                      {row.flag === "overdue"
                        ? `Overdue since ${formatShortDate(row.windowEnd)}`
                        : `Due by ${formatShortDate(row.windowEnd)}`}
                    </Pill>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section
        aria-label={`Settlement totals, ${formatPeriodLabel(period)}`}
        className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-hairline bg-hairline shadow-card lg:grid-cols-4"
      >
        {tiles.map((tile) => (
          <div key={tile.label} className="bg-card p-3.5 sm:p-4">
            <p className="text-sm font-medium text-slate-600">{tile.label}</p>
            <p className="num mt-1 text-lg font-bold tracking-tight text-slate-900 sm:text-xl">{formatKESDecimal(tile.value)}</p>
            <p className="mt-1 text-xs text-slate-500">{tile.note}</p>
          </div>
        ))}
      </section>

      <section className={card} aria-label={`All plots, ${formatPeriodLabel(period)}`}>
        <h3 className="text-sm font-bold text-slate-900">All plots, {formatPeriodLabel(period)}</h3>
        <ul className="mt-1 divide-y divide-hairline">
          {rows.map((row) => (
            <li key={row.plotId}>
              <button
                type="button"
                onClick={() => onOpen(row.plotId, row.billingPeriod)}
                className="flex w-full items-center justify-between gap-4 py-2.5 text-left hover:bg-group"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-slate-900">{row.plotName}</span>
                  <span className="block text-xs text-slate-500">
                    {isDirect(row) ? "Landlord pays commission" : "Agency pays landlord"} · {row.commissionLabel} · {row.dueDays}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="num block text-sm font-bold text-slate-900">{formatKESDecimal(row.amount)}</span>
                  <Pill tone={FLAG[row.flag].tone}>{FLAG[row.flag].label}</Pill>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
