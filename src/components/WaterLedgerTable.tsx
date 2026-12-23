"use client";

/**
 * Water Bills & Arrears ledger (migration 0015) — every plot's water account
 * in one tabular-nums table:
 *
 *   Unit & Tenant · Billing Mode · Arrears B/F · Current Month Bill ·
 *   Total Due · Water Paid · Balance/Credit · Last M-Pesa · Actions
 *
 * The figures are the GROSS billed amounts (arrears B/F + current month)
 * with Water Paid applied arrears-first, so Total Due − Paid = Balance
 * exactly; an overpayment shows as a negative (CR) balance with a Credit
 * badge. The Current Month Bill cell is inline-editable (Direct Amount
 * entry); "Set Water Bill" opens the full modal where the entry can be
 * overridden to Meter Reading Mode (Previous/Current × rate) for that bill.
 */
import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  Droplets,
  Loader2,
  Pencil,
  Plus,
  Printer,
  ReceiptText,
  X,
} from "lucide-react";
import { formatKES, formatPeriodLabel, formatShortDate, getCurrentPeriod } from "@/lib/format";
import { waterCredit } from "@/lib/payment-allocation";
import type { PaymentItem, TenantLedgerItem } from "@/lib/types";
import {
  waterEntryModeLabel,
  type WaterEntryMode,
} from "@/lib/water-billing";
import type { MeterUnit } from "@/lib/water-readings";

type LedgerTenant = TenantLedgerItem;

const num = (value: unknown): number => Number(value) || 0;
const money = (value: number) => formatKES(Math.max(0, value));

function statusBadge(tenant: LedgerTenant): { label: string; className: string } {
  if (tenant.waterCredit > 0 && tenant.waterBalance < 0) {
    return { label: "Credit", className: "border-emerald-200 bg-emerald-50 text-emerald-700" };
  }
  if (tenant.waterBalance > 0) {
    return { label: "Arrears", className: "border-amber-200 bg-amber-50 text-amber-800" };
  }
  return { label: "Paid", className: "border-slate-200 bg-slate-50 text-slate-600" };
}

async function postUtilities(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch("/api/utilities", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & {
    error?: string;
    warning?: string | null;
  };
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  return data;
}

interface ToastFn {
  (type: "success" | "error" | "info", message: string): void;
}

export function WaterLedgerTable({
  tenants,
  payments,
  onChanged,
  onPostWaterPayment,
  onReceipt,
  onToast,
  canEdit = true,
}: {
  tenants: LedgerTenant[];
  payments: PaymentItem[];
  onChanged: () => Promise<void>;
  /** Opens the Record Water Payment modal for this tenant. */
  onPostWaterPayment: (tenantId: string) => void;
  /** Opens the A4 receipt for a payment in the console. */
  onReceipt?: (payment: PaymentItem) => void;
  onToast: ToastFn;
  canEdit?: boolean;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState("");
  const [setTarget, setSetTarget] = useState<LedgerTenant | null>(null);
  const [filter, setFilter] = useState<"all" | "arrears" | "credit" | "paid">("all");

  /** Latest water payment per tenant (for the receipt actions). */
  const lastWaterPayment = useMemo(() => {
    const map = new Map<string, PaymentItem>();
    const sorted = [...payments].sort((a, b) =>
      `${b.paymentDate} ${b.createdAt}`.localeCompare(`${a.paymentDate} ${a.createdAt}`)
    );
    for (const payment of sorted) {
      if (waterCredit(payment) <= 0) continue;
      if (!map.has(payment.tenantId)) map.set(payment.tenantId, payment);
    }
    return map;
  }, [payments]);

  const visible = useMemo(() => {
    const active = tenants.filter(
      (tenant) => tenant.status === "active" || tenant.status === "notice"
    );
    if (filter === "all") return active;
    return active.filter((tenant) => tenant.waterStatus === filter);
  }, [tenants, filter]);

  const totals = useMemo(
    () =>
      visible.reduce(
        (acc, tenant) => ({
          arrears: acc.arrears + num(tenant.waterArrearsBf),
          current: acc.current + num(tenant.waterCurrentGross),
          paid: acc.paid + num(tenant.waterPaid),
          balance: acc.balance + num(tenant.waterBalance),
        }),
        { arrears: 0, current: 0, paid: 0, balance: 0 }
      ),
    [visible]
  );

  const saveInline = async (tenant: LedgerTenant) => {
    const raw = drafts[tenant.id];
    if (raw === undefined) return;
    const amount = Math.round((Number(raw.replace(/[^0-9.]/g, "")) || 0) * 100) / 100;
    if (amount === num(tenant.waterCurrentGross)) {
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[tenant.id];
        return next;
      });
      return;
    }
    setSavingId(tenant.id);
    try {
      await postUtilities({
        action: "set_water_direct",
        tenantId: tenant.id,
        amount,
        billingMonth: tenant.waterBillingMonth || getCurrentPeriod(),
        entryMode: "direct",
      });
      onToast("success", `Water bill saved for Unit ${tenant.unitNumber} — ${formatKES(amount)}.`);
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[tenant.id];
        return next;
      });
      await onChanged();
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "Could not save the water bill.");
    } finally {
      setSavingId("");
    }
  };

  const cellClass = "px-3 py-2.5 text-right tabular-nums";
  const headClass =
    "px-3 py-2.5 text-[10px] font-bold uppercase tracking-wide text-slate-500 whitespace-nowrap";

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
            <Droplets className="h-4 w-4 text-sky-600" />
            Water Bills &amp; Arrears — all plots
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Default: Direct Amount entry (type the charge). Meter Reading Mode is one
            toggle away in “Set Water Bill”. Water Paid deducts from the balance;
            anything unpaid carries forward as next month’s Arrears B/F.
          </p>
        </div>
        <div className="flex gap-1" role="group" aria-label="Water status filter">
          {(
            [
              ["all", "All"],
              ["arrears", "Arrears"],
              ["paid", "Paid"],
              ["credit", "Credit"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-bold ${
                filter === id
                  ? "bg-sky-700 text-white"
                  : "border border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[1080px] text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50/80">
            <tr>
              <th className={headClass}>Unit &amp; Tenant</th>
              <th className={headClass}>Billing Mode</th>
              <th className={`${headClass} text-right`}>Water Arrears B/F</th>
              <th className={`${headClass} text-right`}>Current Month Water Bill</th>
              <th className={`${headClass} text-right`}>Total Water Due</th>
              <th className={`${headClass} text-right`}>Water Paid</th>
              <th className={`${headClass} text-right`}>Water Balance / Credit</th>
              <th className={headClass}>Last Water M-Pesa</th>
              <th className={`${headClass} text-right`}>Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.map((tenant) => {
              const badge = statusBadge(tenant);
              const modeLabel = waterEntryModeLabel(
                tenant.waterCurrentMode && tenant.waterCurrentMode !== ""
                  ? tenant.waterCurrentMode
                  : tenant.waterBillingMode
              );
              const metric = tenant.waterCurrentMode === "metered" ? "Metered" : tenant.waterCurrentMode === "shared" ? "Shared Split" : "Direct Amount";
              const draft = drafts[tenant.id];
              const lastPayment = lastWaterPayment.get(tenant.id);
              return (
                <tr key={tenant.id} className="hover:bg-sky-50/40">
                  <td className="px-3 py-2.5">
                    <span className="font-numeric font-bold text-slate-900">
                      {tenant.plotName} · Unit {tenant.unitNumber}
                    </span>
                    <span className="block font-semibold text-slate-700">{tenant.fullName}</span>
                    {tenant.waterBillingMonth && (
                      <span className="block text-[10px] text-slate-400">
                        {formatPeriodLabel(tenant.waterBillingMonth)}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span
                      className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-extrabold ${
                        metric === "Metered"
                          ? "border-teal-200 bg-teal-50 text-teal-800"
                          : metric === "Shared Split"
                            ? "border-violet-200 bg-violet-50 text-violet-800"
                            : "border-sky-200 bg-sky-50 text-sky-800"
                      }`}
                      title={
                        tenant.waterBillingModeOverride
                          ? `This unit is pinned to ${modeLabel === "Direct Amount" ? "Direct Amount" : "Meter Reading"} entry (plot default: ${tenant.waterBillingMode === "metered" ? "Metered" : "Direct Amount"})`
                          : `Plot default entry mode: ${tenant.waterBillingMode === "metered" ? "Metered" : "Direct Amount"}`
                      }
                    >
                      {metric}
                    </span>
                  </td>
                  <td className={cellClass}>{money(tenant.waterArrearsBf)}</td>
                  <td className={cellClass}>
                    <div className="flex items-center justify-end gap-1">
                      <input
                        value={draft ?? String(num(tenant.waterCurrentGross) || "")}
                        disabled={!canEdit || savingId === tenant.id}
                        inputMode="decimal"
                        aria-label={`Current water bill for Unit ${tenant.unitNumber}`}
                        placeholder="0"
                        className="font-numeric w-24 rounded-lg border border-slate-200 bg-white px-2 py-1 text-right text-xs font-bold text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none disabled:bg-slate-50"
                        onChange={(event) =>
                          setDrafts((prev) => ({ ...prev, [tenant.id]: event.target.value }))
                        }
                        onBlur={() => void saveInline(tenant)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                        }}
                      />
                      {savingId === tenant.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-600" />
                      ) : (
                        <button
                          type="button"
                          title="Set Water Bill (full modal)"
                          disabled={!canEdit}
                          onClick={() => setSetTarget(tenant)}
                          className="rounded border border-slate-200 p-1 text-slate-500 hover:bg-slate-50 disabled:opacity-40"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </td>
                  <td className={`${cellClass} font-extrabold text-slate-900`}>
                    {money(tenant.waterArrearsBf + tenant.waterCurrentGross)}
                  </td>
                  <td className={cellClass}>{money(tenant.waterPaid)}</td>
                  <td className={cellClass}>
                    <span className="font-extrabold text-slate-900">
                      {tenant.waterBalance < 0
                        ? `CR ${money(-tenant.waterBalance)}`
                        : money(tenant.waterBalance)}
                    </span>
                    <span
                      className={`ml-1.5 inline-block rounded-full border px-1.5 py-0 text-[9px] font-extrabold uppercase ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    {tenant.lastWaterMpesaCode || tenant.lastWaterPaymentDate ? (
                      <>
                        <span className="font-mono font-bold text-slate-800">
                          {tenant.lastWaterMpesaCode || "—"}
                        </span>
                        {tenant.lastWaterPaymentDate && (
                          <span className="block text-[10px] text-slate-400">
                            {formatShortDate(tenant.lastWaterPaymentDate)}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-slate-400">No water payment yet</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => onPostWaterPayment(tenant.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-2 py-1 text-[10px] font-bold text-white hover:bg-sky-800 disabled:opacity-40"
                      >
                        <Plus className="h-3 w-3" /> Post Water Payment
                      </button>
                      {lastPayment ? (
                        <>
                          <a
                            href={`/print/thermal/${encodeURIComponent(lastPayment.id)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="80mm thermal receipt"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-[10px] font-bold text-slate-700 hover:bg-slate-50"
                          >
                            <Printer className="h-3 w-3" /> 80mm
                          </a>
                          {onReceipt ? (
                            <button
                              type="button"
                              onClick={() => onReceipt(lastPayment)}
                              title="A4 receipt"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-[10px] font-bold text-slate-700 hover:bg-slate-50"
                            >
                              <ReceiptText className="h-3 w-3" /> A4
                            </button>
                          ) : (
                            <a
                              href={`/print/receipt/${encodeURIComponent(lastPayment.id)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="A4 receipt"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-[10px] font-bold text-slate-700 hover:bg-slate-50"
                            >
                              <ReceiptText className="h-3 w-3" /> A4
                            </a>
                          )}
                        </>
                      ) : (
                        <span className="text-[10px] text-slate-300">Receipt after payment</span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {visible.length === 0 && (
              <tr>
                <td colSpan={9} className="px-5 py-8 text-center text-slate-500">
                  No active units{something(filter)}.
                </td>
              </tr>
            )}
          </tbody>
          {visible.length > 0 && (
            <tfoot className="border-t border-slate-200 bg-slate-50/70">
              <tr className="text-xs font-extrabold text-slate-800">
                <td className="px-3 py-2.5" colSpan={2}>
                  Totals ({visible.length} unit{visible.length === 1 ? "" : "s"})
                </td>
                <td className={cellClass}>{money(totals.arrears)}</td>
                <td className={cellClass}>{money(totals.current)}</td>
                <td className={cellClass}>{money(totals.arrears + totals.current)}</td>
                <td className={cellClass}>{money(totals.paid)}</td>
                <td className={cellClass}>
                  {totals.balance < 0 ? `CR ${money(-totals.balance)}` : money(totals.balance)}
                </td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {setTarget && (
        <SetWaterBillModal
          tenant={setTarget}
          onClose={() => setSetTarget(null)}
          onSaved={async () => {
            setSetTarget(null);
            await onChanged();
          }}
          onToast={onToast}
        />
      )}
    </div>
  );
}

function something(filter: string): string {
  return filter === "all" ? "" : ` with ${filter} water status`;
}

/* ------------------------------------------------------------------------- */
/* Set Water Bill modal — Direct Amount (default) or Meter Reading override  */
/* ------------------------------------------------------------------------- */

export function SetWaterBillModal({
  tenant,
  onClose,
  onSaved,
  onToast,
}: {
  tenant: LedgerTenant;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
  onToast: ToastFn;
}) {
  const initialMode: WaterEntryMode =
    tenant.waterCurrentMode === "metered" || tenant.waterCurrentMode === "direct"
      ? tenant.waterCurrentMode
      : tenant.waterBillingMode === "metered"
        ? "metered"
        : "direct";
  const [entryMode, setEntryMode] = useState<WaterEntryMode>(initialMode);
  const [arrearsBf, setArrearsBf] = useState(String(num(tenant.waterArrearsBf) || 0));
  const [charge, setCharge] = useState(String(num(tenant.waterCurrentGross) || ""));
  const [billingMonth, setBillingMonth] = useState(
    tenant.waterBillingMonth || getCurrentPeriod()
  );
  const [prevReading, setPrevReading] = useState("");
  const [currReading, setCurrReading] = useState("");
  const [rate, setRate] = useState("");
  const [saveAsUnitDefault, setSaveAsUnitDefault] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Prefill the meter sheet (previous reading + plot rate) for Metered entry.
  useEffect(() => {
    if (entryMode !== "metered") return;
    let live = true;
    fetch(`/api/water-readings?period=${encodeURIComponent(billingMonth)}`, {
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { units?: MeterUnit[] } | null) => {
        if (!live || !data?.units) return;
        const unit = data.units.find((item) => item.tenantId === tenant.id);
        if (!unit) return;
        if (unit.previousReading !== null) setPrevReading(String(unit.previousReading));
        if (unit.currentReading !== null) setCurrReading(String(unit.currentReading));
        if (unit.ratePerUnit > 0) setRate(String(unit.ratePerUnit));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [entryMode, billingMonth, tenant.id]);

  const parse = (value: string) => {
    const parsed = Number(value.replace(/[^0-9.]/g, ""));
    return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : 0;
  };

  const unitsUsed =
    prevReading !== "" && currReading !== "" && Number(currReading) >= Number(prevReading)
      ? Math.round((Number(currReading) - Number(prevReading)) * 1000) / 1000
      : null;
  const meteredCharge =
    unitsUsed !== null && Number(rate) > 0
      ? Math.round(unitsUsed * Number(rate) * 100) / 100
      : null;

  const save = async () => {
    setError(null);
    const arrearsValue = parse(arrearsBf);
    const body: Record<string, unknown> = {
      action: "set_water_direct",
      tenantId: tenant.id,
      arrearsBf: arrearsValue,
      billingMonth,
      entryMode,
      saveAsUnitDefault,
    };
    if (entryMode === "direct") {
      body.amount = parse(charge);
    } else {
      if (prevReading === "" || currReading === "") {
        setError("Enter both the previous and current meter readings.");
        return;
      }
      if (Number(currReading) < Number(prevReading)) {
        setError("Current reading is below the previous reading. Check the meter.");
        return;
      }
      if (!(Number(rate) > 0)) {
        setError("Enter the water rate per unit.");
        return;
      }
      body.amount = meteredCharge ?? 0;
      body.prevReading = Number(prevReading);
      body.currReading = Number(currReading);
      body.ratePerUnit = Number(rate);
    }
    setSaving(true);
    try {
      const data = await postUtilities(body);
      const warning = typeof data.warning === "string" ? data.warning : "";
      onToast(
        "success",
        `Water bill saved for Unit ${tenant.unitNumber} (${entryMode === "direct" ? "Direct Amount" : "Metered"}).${warning ? ` ${warning}` : ""}`
      );
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the water bill.");
    } finally {
      setSaving(false);
    }
  };

  const labelClass = "mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500";
  const inputClass =
    "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-bold text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Set water bill">
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-sky-50/70 px-5 py-4">
          <div>
            <h3 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
              <Droplets className="h-4 w-4 text-sky-600" />
              Set Water Bill — Unit {tenant.unitNumber}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              {tenant.fullName} · {tenant.plotName}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {error && (
            <p className="flex items-start gap-1.5 rounded-lg bg-rose-50 px-2.5 py-2 text-xs font-semibold text-rose-800">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
            </p>
          )}

          <fieldset>
            <legend className={labelClass}>Billing mode for this entry</legend>
            <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Billing mode for this entry">
              {(
                [
                  ["direct", "Direct Amount", "Type the charge (default)"],
                  ["metered", "Meter Reading", "Previous → Current × rate"],
                ] as const
              ).map(([id, label, hint]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={entryMode === id}
                  onClick={() => setEntryMode(id)}
                  className={`rounded-xl border px-3 py-2 text-left ${
                    entryMode === id
                      ? "border-sky-600 bg-sky-600 text-white"
                      : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  <span className="block text-xs font-extrabold">{label}</span>
                  <span className={`block text-[10px] ${entryMode === id ? "text-sky-100" : "text-slate-400"}`}>
                    {hint}
                  </span>
                </button>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-slate-500">
              Plot default: {tenant.waterBillingMode === "metered" ? "Meter Reading" : "Direct Amount"}
              {tenant.waterBillingModeOverride ? " · this unit is pinned to the other mode" : ""}. The
              choice can be made per entry here, or remembered below.
            </p>
          </fieldset>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass} htmlFor="swb-arrears">Water Arrears B/F (KES)</label>
              <input id="swb-arrears" className={inputClass} inputMode="decimal" value={arrearsBf} onChange={(e) => setArrearsBf(e.target.value)} />
            </div>
            <div>
              <label className={labelClass} htmlFor="swb-month">Billing month</label>
              <input id="swb-month" type="month" className={inputClass} value={billingMonth} onChange={(e) => setBillingMonth(e.target.value)} />
            </div>
          </div>

          {entryMode === "direct" ? (
            <div>
              <label className={labelClass} htmlFor="swb-charge">Monthly Water Charge (KES)</label>
              <input id="swb-charge" className={inputClass} inputMode="decimal" placeholder="e.g. 2015" value={charge} onChange={(e) => setCharge(e.target.value)} autoFocus />
            </div>
          ) : (
            <div className="space-y-3 rounded-xl border border-teal-200 bg-teal-50/50 p-3">
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className={labelClass} htmlFor="swb-prev">Previous reading</label>
                  <input id="swb-prev" className={inputClass} inputMode="decimal" value={prevReading} onChange={(e) => setPrevReading(e.target.value)} />
                </div>
                <div>
                  <label className={labelClass} htmlFor="swb-curr">Current reading</label>
                  <input id="swb-curr" className={inputClass} inputMode="decimal" value={currReading} onChange={(e) => setCurrReading(e.target.value)} autoFocus />
                </div>
                <div>
                  <label className={labelClass} htmlFor="swb-rate">Rate / unit (KES)</label>
                  <input id="swb-rate" className={inputClass} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
                </div>
              </div>
              <p className="text-xs font-bold text-teal-900">
                {unitsUsed !== null
                  ? `${unitsUsed} units consumed → ${meteredCharge !== null ? formatKES(meteredCharge) : "enter a rate"}`
                  : "Enter both readings — consumption and charge calculate automatically."}
              </p>
            </div>
          )}

          <div className="flex items-center justify-between rounded-xl border border-sky-200 bg-sky-50 px-3 py-2">
            <span className="text-[11px] font-bold uppercase tracking-wide text-sky-900">Total Water Due</span>
            <span className="font-numeric text-base font-extrabold text-sky-900 tabular-nums">
              {money(parse(arrearsBf) + (entryMode === "direct" ? parse(charge) : (meteredCharge ?? 0)))}
            </span>
          </div>

          <label className="flex items-start gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-sky-700"
              checked={saveAsUnitDefault}
              onChange={(event) => setSaveAsUnitDefault(event.target.checked)}
            />
            <span>
              Remember {entryMode === "direct" ? "Direct Amount" : "Meter Reading"} as this unit’s
              default water billing mode (office only).
            </span>
          </label>

          <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
            <button type="button" onClick={onClose} className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-700 px-4 py-2 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              Save Water Bill
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
