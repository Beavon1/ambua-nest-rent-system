import { formatKES, formatPeriodLabel, formatShortDate } from "@/lib/format";
import type { TotalPayable } from "@/lib/total-payable";
import { MoneyRow, card } from "./ui-kit";

/** Signed balance, labelled as credit when the tenant is ahead. */
function signedLabel(value: number): string {
  return value < 0 ? `CR ${formatKES(-value)}` : formatKES(value);
}

/**
 * Itemised bill: rent, water, fees and earlier balances in one total, with
 * the Rent Balance and Water Balance always shown separately above the
 * Combined Total Payable so neither side of the account is hidden.
 */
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
  const hasWater =
    payable.waterBalance !== 0 || payable.waterCredit > 0 ||
    payable.lines.some((line) => line.key === "water" || line.key === "water_arrears" || line.key === "fee");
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
      <div className="mt-3 grid grid-cols-3 gap-2" aria-label="Rent and water balances">
        <div className="rounded-xl bg-slate-50 px-2.5 py-2">
          <p className="text-[10px] font-semibold tracking-wide text-slate-500 uppercase">Rent balance</p>
          <p className={`num mt-0.5 text-sm font-bold ${payable.rentBalance > 0 ? "text-slate-900" : "text-collected"}`}>
            {signedLabel(payable.rentBalance)}
          </p>
        </div>
        <div className="rounded-xl bg-sky-50 px-2.5 py-2">
          <p className="text-[10px] font-semibold tracking-wide text-sky-700 uppercase">Water balance</p>
          <p className={`num mt-0.5 text-sm font-bold ${payable.waterBalance > 0 ? "text-sky-900" : "text-collected"}`}>
            {hasWater || payable.waterCredit > 0 ? signedLabel(payable.waterBalance) : formatKES(0)}
          </p>
        </div>
        <div className="rounded-xl bg-emerald-50 px-2.5 py-2">
          <p className="text-[10px] font-semibold tracking-wide text-emerald-700 uppercase">Combined payable</p>
          <p className="num mt-0.5 text-sm font-bold text-emerald-900">{signedLabel(payable.total)}</p>
        </div>
      </div>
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
