import { formatKES, formatPeriodLabel, formatPlotName, formatShortDate } from "@/lib/format";
import { chargeLabel } from "@/lib/payment-allocation";
import type { PaymentItem } from "@/lib/types";
import { thermalReceiptHref } from "./UnitDrawer";

const action = "inline-flex min-h-11 items-center text-sm font-semibold underline-offset-2 hover:underline";

/** Payments on a phone; wider screens use the table. */
export function PaymentCards({
  payments,
  onReceipt,
  onSplit,
  onVoid,
}: {
  payments: PaymentItem[];
  onReceipt: (payment: PaymentItem) => void;
  onSplit?: (payment: PaymentItem) => void;
  onVoid?: (payment: PaymentItem) => void;
}) {
  if (payments.length === 0) {
    return <p className="p-6 text-center text-sm text-slate-600 md:hidden">No payments recorded for this filter.</p>;
  }
  return (
    <ul className="divide-y divide-hairline md:hidden">
      {payments.map((payment) => (
        <li key={payment.id} className="px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold text-slate-900">
                Unit {payment.unitNumber}, {payment.tenantName}
              </p>
              <p className="text-sm text-slate-600">
                {formatPlotName(payment.plotName)}. {chargeLabel(payment)}, {formatPeriodLabel(payment.billingPeriod)}
              </p>
              <p className="num text-sm text-slate-600">
                {[formatShortDate(payment.paymentDate), payment.mpesaCode || payment.paymentMethod].join(", ")}
              </p>
            </div>
            <p className="num shrink-0 font-bold text-collected">{formatKES(payment.amount)}</p>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 text-forest">
            <a className={action} href={thermalReceiptHref(payment.id)} target="_blank" rel="noopener">
              80mm Thermal Receipt
            </a>
            <button type="button" className={action} onClick={() => onReceipt(payment)}>
              A4 Receipt
            </button>
            {onSplit ? (
              <button type="button" className={action} onClick={() => onSplit(payment)}>
                Edit / Split
              </button>
            ) : null}
            {onVoid ? (
              <button type="button" className={`${action} text-rose-700`} onClick={() => onVoid(payment)}>
                Void
              </button>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
