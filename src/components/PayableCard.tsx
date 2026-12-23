import { formatKES, formatPeriodLabel } from "@/lib/format";
import type { TotalPayable } from "@/lib/total-payable";
import { MoneyRow, card } from "./ui-kit";

/** Itemised bill: rent, water, fees and earlier balances in one total. */
export function PayableCard({ payable, period }: { payable: TotalPayable; period: string }) {
  const credit = payable.total < 0;
  return (
    <section className={card} aria-label="Total payable">
      <p className="text-sm text-slate-600">
        {credit ? "In credit" : "Total payable"}, {formatPeriodLabel(period)}
      </p>
      <p className={`num text-3xl font-bold ${payable.total > 0 ? "text-slate-900" : "text-collected"}`}>
        {formatKES(Math.abs(payable.total))}
      </p>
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
