import { formatKES, formatPeriodLabel, formatShortDate } from "@/lib/format";
import type { TotalPayable } from "@/lib/total-payable";
import { MoneyRow, card } from "./ui-kit";

/** Itemised bill: rent, water, fees and earlier balances in one total. */
export function PayableCard({
  payable,
  period,
  due,
}: {
  payable: TotalPayable;
  period: string;
  /** Rent due date of the plot, and where to pay. */
  due?: { date: string; payTo: string };
}) {
  const credit = payable.total < 0;
  return (
    <section className={card} aria-label="Total payable">
      <p className="text-sm text-slate-600">
        {credit ? "In credit" : "Total payable"}, {formatPeriodLabel(period)}
      </p>
      <p className={`num text-3xl font-bold ${payable.total > 0 ? "text-slate-900" : "text-collected"}`}>
        {formatKES(Math.abs(payable.total))}
      </p>
      {due?.date ? (
        <p className="mt-1 text-sm text-slate-600">
          Rent is due on <strong className="text-slate-900">{formatShortDate(due.date)}</strong>
          {due.payTo ? (
            <>
              . Pay to <strong className="num text-slate-900">{due.payTo}</strong>
            </>
          ) : null}
        </p>
      ) : null}
      <div className="mt-3 divide-y divide-hairline border-t border-hairline">
        {payable.lines.map((line) => (
          <MoneyRow
            key={line.key}
            label={line.label}
            note={line.note}
            value={line.amount < 0 ? `− ${formatKES(-line.amount)}` : formatKES(line.amount)}
          />
        ))}
        <MoneyRow strong label={credit ? "Credit" : "Total payable"} value={formatKES(Math.abs(payable.total))} />
      </div>
    </section>
  );
}
