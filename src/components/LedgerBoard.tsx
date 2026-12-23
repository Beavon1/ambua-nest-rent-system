"use client";

/** The rent ledger: a search and filter bar that stays in view, then one card per plot. */
import { useMemo, useState } from "react";
import { ChevronDown, Printer, Receipt, Search } from "lucide-react";
import { formatKES, formatPhoneDisplay, formatPlotName, formatShortDate } from "@/lib/format";
import { LEDGER_FILTERS, matchesFilter, type LedgerFilter } from "@/lib/ledger-filter";
import { commissionLabel, ordinal } from "@/lib/plot-terms";
import type { PaymentItem, PlotSummary, TenantLedgerItem } from "@/lib/types";
import { ProgressBar } from "./KpiStrip";
import { TenantStatusPill } from "./TenantStatusPill";
import { thermalReceiptHref } from "./UnitDrawer";

const tag = "num inline-flex rounded-md px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap";
const isLet = (row: TenantLedgerItem) => row.status === "active" || row.status === "notice";

interface RowActions {
  currency: string;
  latestPayment: Map<string, PaymentItem>;
  onOpenUnit: (tenantId: string) => void;
  onRecordPayment: (tenantId: string) => void;
  onReceipt: (payment: PaymentItem) => void;
}

export function LedgerBoard({
  plots,
  selectedPlotId,
  onSelectPlot,
  units,
  rows,
  filter,
  onFilter,
  search,
  onSearch,
  period,
  ...actions
}: {
  plots: PlotSummary[];
  selectedPlotId: string;
  onSelectPlot: (plotId: string) => void;
  /** Every current unit of the selected plots, for the counts on the filters. */
  units: TenantLedgerItem[];
  /** Units left after the filter and the search, in room order. */
  rows: TenantLedgerItem[];
  filter: LedgerFilter;
  onFilter: (filter: LedgerFilter) => void;
  search: string;
  onSearch: (value: string) => void;
  /** Month name, such as "December 2026". */
  period: string;
} & RowActions) {
  const [closed, setClosed] = useState<string[]>([]);
  const narrowed = filter !== "all" || search.trim() !== "";
  const groups = useMemo(
    () =>
      plots
        .filter((plot) => selectedPlotId === "all" || plot.id === selectedPlotId)
        .map((plot) => ({
          plot,
          rows: rows.filter((row) => row.plotId === plot.id),
          total: units.filter((row) => row.plotId === plot.id).length,
        }))
        // A plot without units still shows, unless the user is looking for something.
        .filter((group) => group.rows.length > 0 || !narrowed),
    [plots, rows, units, selectedPlotId, narrowed]
  );
  const allClosed = groups.length > 0 && groups.every((group) => closed.includes(group.plot.id));

  return (
    <div className="space-y-4">
      <div className="sticky top-14 z-20 -mx-4 space-y-2 border-b border-hairline bg-canvas px-4 py-2.5 sm:-mx-6 sm:px-6">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1 md:max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden />
            <input
              type="search"
              value={search}
              onChange={(event) => onSearch(event.target.value)}
              placeholder="Unit, tenant, phone or M-Pesa code"
              aria-label="Search the ledger"
              className="min-h-11 w-full rounded-lg border border-hairline-strong bg-white py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-500 focus:border-accent focus:outline-none md:min-h-10"
            />
          </div>
          <select
            value={selectedPlotId}
            onChange={(event) => onSelectPlot(event.target.value)}
            aria-label="Plot"
            className="min-h-11 w-28 shrink-0 rounded-lg border border-hairline-strong bg-white px-2.5 text-sm font-semibold text-slate-800 sm:w-52 md:min-h-10"
          >
            <option value="all">All plots</option>
            {plots.map((plot) => (
              <option key={plot.id} value={plot.id}>
                {formatPlotName(plot.name)}
              </option>
            ))}
          </select>
          {groups.length > 1 ? (
            <button
              type="button"
              disabled={narrowed}
              onClick={() => setClosed(allClosed ? [] : groups.map((group) => group.plot.id))}
              className="ml-auto hidden min-h-10 shrink-0 rounded-lg px-3 text-sm font-semibold text-forest hover:bg-group disabled:opacity-40 lg:block"
            >
              {allClosed ? "Expand all" : "Collapse all"}
            </button>
          ) : null}
        </div>
        <div role="group" aria-label="Filter units" className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
          {LEDGER_FILTERS.map((pill) => {
            const active = filter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                aria-pressed={active}
                onClick={() => onFilter(pill.id)}
                className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold md:min-h-8 ${
                  active
                    ? "border-forest bg-forest text-white"
                    : "border-hairline-strong bg-white text-slate-700 hover:bg-group"
                }`}
              >
                {pill.label}
                <span className={`num ${active ? "text-emerald-100" : "text-slate-500"}`}>
                  {units.filter((row) => matchesFilter(row, pill.id)).length}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {groups.length === 0 ? (
        <div className="rounded-2xl border border-hairline bg-card px-6 py-12 text-center">
          <p className="text-sm text-slate-600">
            {plots.length === 0 ? "No plots yet. Add the first one from Quick Add." : "No unit matches this search and filter."}
          </p>
          {narrowed ? (
            <button
              type="button"
              onClick={() => {
                onSearch("");
                onFilter("all");
              }}
              className="mt-2 min-h-11 px-3 text-sm font-semibold text-forest underline-offset-2 hover:underline"
            >
              Show all units
            </button>
          ) : null}
        </div>
      ) : (
        groups.map(({ plot, rows: plotRows, total }) => (
          <PlotCard
            key={plot.id}
            plot={plot}
            rows={plotRows}
            total={total}
            period={period}
            open={narrowed || !closed.includes(plot.id)}
            onToggle={
              narrowed
                ? undefined
                : () =>
                    setClosed((list) =>
                      list.includes(plot.id) ? list.filter((id) => id !== plot.id) : [...list, plot.id]
                    )
            }
            {...actions}
          />
        ))
      )}
    </div>
  );
}

function PlotCard({
  plot,
  rows,
  total,
  period,
  open,
  onToggle,
  ...actions
}: {
  plot: PlotSummary;
  rows: TenantLedgerItem[];
  total: number;
  period: string;
  open: boolean;
  /** Missing while a search or filter is on, when every match is shown. */
  onToggle?: () => void;
} & RowActions) {
  const { terms } = plot;
  const direct = terms.collectionMode === "direct_to_landlord";
  const name = formatPlotName(plot.name);
  return (
    <section aria-label={name} className="@container overflow-hidden rounded-2xl border border-hairline bg-card shadow-card">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          disabled={!onToggle}
          onClick={onToggle}
          className="flex w-full flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3.5 text-left enabled:hover:bg-slate-50 sm:px-5"
        >
          <span className="min-w-0 flex-1 basis-60">
            <span className="block text-base font-bold break-words text-slate-900">{name}</span>
            <span className="block text-sm font-normal text-slate-600">
              Landlord {plot.landlordName ? formatPlotName(plot.landlordName) : "not set"}
              {plot.caretakerName ? `, caretaker ${formatPlotName(plot.caretakerName.replace(/^caretaker\s+/i, ""))}` : ""}
            </span>
          </span>
          <span className="flex flex-wrap gap-1.5">
            <span className={`${tag} bg-group text-slate-700`}>Due {ordinal(terms.rentDueDay)}</span>
            <span className={`${tag} ${direct ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-900"}`}>
              {direct ? "Landlord Direct" : "Agency Collects"}
            </span>
            <span className={`${tag} bg-group text-slate-700`}>{commissionLabel(terms)} commission</span>
          </span>
          <span className="flex w-full items-center gap-3 sm:w-64">
            <span className="min-w-0 flex-1 font-normal">
              <span className="num flex justify-between gap-2 text-xs text-slate-600">
                <span>
                  <strong className="text-slate-900">{formatKES(plot.collectedRent, actions.currency)}</strong> of{" "}
                  {formatKES(plot.expectedRent, actions.currency)}
                </span>
                <strong className="text-slate-900">{plot.collectionRate}%</strong>
              </span>
              <ProgressBar value={plot.collectionRate} label={`Rent collected for ${name} in ${period}`} className="mt-1.5" />
            </span>
            <ChevronDown
              className={`h-5 w-5 shrink-0 text-slate-500 transition ${open ? "rotate-180" : ""} ${onToggle ? "" : "invisible"}`}
              aria-hidden
            />
          </span>
        </button>
      </h3>
      {!open ? null : rows.length === 0 ? (
        <p className="border-t border-hairline px-5 py-6 text-sm text-slate-600">No units are listed on this plot yet.</p>
      ) : (
        <>
          <div className="hidden overflow-x-auto border-t border-hairline @3xl:block">
            <table className="w-full table-fixed text-left text-sm">
              <colgroup>
                <col className="w-[5.5rem]" />
                <col />
                <col className="hidden w-32 @4xl:table-column" />
                <col className="w-28" />
                <col className="w-28" />
                <col className="hidden w-36 @6xl:table-column" />
                <col className="w-28" />
                <col className="w-44" />
              </colgroup>
              <thead className="border-b border-hairline bg-group text-xs font-semibold text-slate-600">
                <tr>
                  <th scope="col" className="py-2.5 pr-2 pl-5">Unit</th>
                  <th scope="col" className="px-3 py-2.5">Tenant</th>
                  <th scope="col" className="hidden px-3 py-2.5 text-right @4xl:table-cell">Rent</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Paid</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Balance</th>
                  <th scope="col" className="hidden px-3 py-2.5 @6xl:table-cell">Last payment</th>
                  <th scope="col" className="px-3 py-2.5">Status</th>
                  <th scope="col" className="py-2.5 pr-5 pl-3 text-right">Receipt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {rows.map((row) => (
                  <UnitRow key={row.id} row={row} {...actions} />
                ))}
              </tbody>
            </table>
          </div>
          <ul className="divide-y divide-hairline border-t border-hairline @3xl:hidden">
            {rows.map((row) => (
              <UnitCard key={row.id} row={row} {...actions} />
            ))}
          </ul>
        </>
      )}
      {open && rows.length < total ? (
        <p className="num border-t border-hairline px-4 py-2 text-xs text-slate-600 sm:px-5">
          Showing {rows.length} of {total} units
        </p>
      ) : null}
    </section>
  );
}

function Balance({ row, currency }: { row: TenantLedgerItem; currency: string }) {
  const owed = row.balanceForPeriod;
  return (
    <span className={`num font-bold ${owed > 0 ? "text-arrears" : owed < 0 ? "text-sky-800" : "text-collected"}`}>
      {formatKES(Math.abs(owed), currency)}
      {owed < 0 ? " credit" : ""}
    </span>
  );
}

function Actions({
  row,
  latestPayment,
  onRecordPayment,
  onReceipt,
  size,
}: { row: TenantLedgerItem; size: string } & RowActions) {
  const payment = latestPayment.get(row.id);
  const quiet = `inline-flex items-center gap-1 rounded-lg border border-hairline-strong bg-white font-semibold text-slate-700 hover:bg-group ${size}`;
  return (
    <>
      {payment ? (
        <>
          <button
            type="button"
            onClick={() => onReceipt(payment)}
            aria-label={`A4 receipt for unit ${row.unitNumber}`}
            title="A4 receipt"
            className={quiet}
          >
            <Receipt className="h-3.5 w-3.5" aria-hidden />
            A4
          </button>
          <a
            href={thermalReceiptHref(payment.id)}
            target="_blank"
            rel="noopener"
            aria-label={`80mm thermal receipt for unit ${row.unitNumber}`}
            title="80mm thermal receipt"
            className={quiet}
          >
            <Printer className="h-3.5 w-3.5" aria-hidden />
            80mm
          </a>
        </>
      ) : null}
      {isLet(row) && row.balanceForPeriod > 0 ? (
        <button
          type="button"
          onClick={() => onRecordPayment(row.id)}
          aria-label={`Record payment for unit ${row.unitNumber}`}
          className={`inline-flex items-center rounded-lg bg-forest font-semibold text-white hover:bg-accent ${size}`}
        >
          Pay
        </button>
      ) : null}
    </>
  );
}

const who = (row: TenantLedgerItem) => (row.status === "vacant" ? "No tenant" : row.fullName);

function UnitRow({ row, ...actions }: { row: TenantLedgerItem } & RowActions) {
  const { currency, onOpenUnit } = actions;
  return (
    <tr
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest("button, a")) onOpenUnit(row.id);
      }}
      className="cursor-pointer even:bg-slate-50/70 hover:bg-emerald-50/60"
    >
      <td className="py-3.5 pr-2 pl-5">
        <button
          type="button"
          onClick={() => onOpenUnit(row.id)}
          aria-label={`Open unit ${row.unitNumber}`}
          className="num rounded-md bg-group px-2 py-1 text-left text-sm font-bold break-all text-forest hover:bg-emerald-100"
        >
          {row.unitNumber}
        </button>
      </td>
      <td className="px-3 py-3.5">
        <p className={`truncate font-semibold ${isLet(row) ? "text-slate-900" : "text-slate-600"}`} title={who(row)}>
          {who(row)}
        </p>
        {isLet(row) ? (
          <p className="num truncate text-xs text-slate-600">
            {row.phone ? formatPhoneDisplay(row.phone) : "No phone number"}
          </p>
        ) : null}
      </td>
      <td className="num hidden px-3 py-3.5 text-right text-slate-700 @4xl:table-cell">
        {formatKES(row.monthlyRent, currency)}
        {isLet(row) && row.arrearsBroughtForward > 0 ? (
          <span className="block text-xs text-arrears">+{formatKES(row.arrearsBroughtForward, currency)} earlier</span>
        ) : null}
        {row.lockoutActive && row.lockoutPenaltyDue > 0 ? (
          <span className="block text-xs text-arrears">+{formatKES(row.lockoutPenaltyDue, currency)} lockout</span>
        ) : null}
      </td>
      <td className="num px-3 py-3.5 text-right font-semibold text-slate-900">{formatKES(row.paidForPeriod, currency)}</td>
      <td className="px-3 py-3.5 text-right">{isLet(row) ? <Balance row={row} currency={currency} /> : null}</td>
      <td className="num hidden px-3 py-3.5 @6xl:table-cell">
        {row.lastPaymentDate ? (
          <>
            <span className="block truncate text-slate-800">{row.lastMpesaCode || "No code"}</span>
            <span className="block text-xs text-slate-600">{formatShortDate(row.lastPaymentDate)}</span>
          </>
        ) : (
          <span className="text-slate-600">None yet</span>
        )}
      </td>
      <td className="px-3 py-3.5">
        <TenantStatusPill tenant={row} />
      </td>
      <td className="py-3.5 pr-5 pl-3">
        <div className="flex justify-end gap-1">
          <Actions row={row} size="h-8 px-2 text-xs" {...actions} />
        </div>
      </td>
    </tr>
  );
}

function UnitCard({ row, ...actions }: { row: TenantLedgerItem } & RowActions) {
  const { currency, onOpenUnit } = actions;
  const hasActions = actions.latestPayment.has(row.id) || (isLet(row) && row.balanceForPeriod > 0);
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpenUnit(row.id)}
        aria-label={`Open unit ${row.unitNumber}`}
        className={`flex w-full items-start justify-between gap-3 px-4 pt-3.5 text-left active:bg-slate-50 ${hasActions ? "pb-2" : "pb-3.5"}`}
      >
        <span className="min-w-0">
          <span className="flex items-center gap-2">
            <span className="num shrink-0 rounded-md bg-group px-2 py-0.5 text-sm font-bold text-forest">{row.unitNumber}</span>
            <span className={`truncate font-semibold ${isLet(row) ? "text-slate-900" : "text-slate-600"}`}>{who(row)}</span>
          </span>
          <span className="num mt-1.5 block text-sm text-slate-600">
            {isLet(row)
              ? `${formatKES(row.paidForPeriod, currency)} paid of ${formatKES(row.expectedForPeriod, currency)}`
              : `Rent ${formatKES(row.monthlyRent, currency)}`}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1.5">
          <TenantStatusPill tenant={row} />
          {isLet(row) ? <Balance row={row} currency={currency} /> : null}
        </span>
      </button>
      {hasActions ? (
        <div className="flex justify-end gap-2 px-4 pb-3">
          <Actions row={row} size="min-h-11 px-3 text-sm" {...actions} />
        </div>
      ) : null}
    </li>
  );
}
