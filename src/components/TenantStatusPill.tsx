import React from "react";
import { formatShortDate } from "@/lib/format";
import type { TenantLedgerItem, TenantPaymentStatus } from "@/lib/types";

const STATUS: Record<TenantPaymentStatus, { label: string; tone: string }> = {
  paid: { label: "Paid", tone: "bg-emerald-50 text-emerald-800 ring-emerald-200" },
  overpaid: { label: "Credit", tone: "bg-sky-50 text-sky-800 ring-sky-200" },
  partial: { label: "Part paid", tone: "bg-rose-50 text-rose-800 ring-rose-200" },
  arrears: { label: "Arrears", tone: "bg-rose-50 text-rose-800 ring-rose-200" },
  due_soon: { label: "Due", tone: "bg-white text-slate-700 ring-slate-300" },
  vacant: { label: "Vacant", tone: "bg-slate-100 text-slate-700 ring-slate-200" },
  vacated: { label: "Moved out", tone: "bg-slate-100 text-slate-700 ring-slate-200" },
};

const pill = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ring-1 ring-inset";

export function TenantStatusPill({ tenant }: { tenant: TenantLedgerItem }) {
  const { label, tone } = STATUS[tenant.paymentStatus];
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className={`${pill} ${tone}`}>
        {tenant.paymentStatus === "due_soon"
          ? `${label} ${formatShortDate(tenant.rentDueDate).replace(/ \d{4}$/, "")}`
          : label}
      </span>
      {tenant.lockoutActive ? <span className={`${pill} bg-slate-800 text-white ring-slate-800`}>Locked out</span> : null}
    </span>
  );
}
