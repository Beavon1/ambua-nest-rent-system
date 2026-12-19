"use client";

import React, { useEffect, useState } from "react";
import {
  X,
  Printer,
  Building2,
  Stamp,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";
import type {
  Agency,
  PlotSummary,
  RemittanceItem,
  TenantLedgerItem,
} from "@/lib/types";
import {
  formatKES,
  formatKESDecimal,
  formatPeriodLabel,
  formatPlotName,
  formatShortDate,
  getTodayISO,
} from "@/lib/format";
import { BrandLogo } from "./BrandLogo";
import { OfficialStamp } from "./OfficialStamp";
import { AgentSignature } from "./AgentSignature";
import { ComplianceFooter } from "./ComplianceFooter";

interface LandlordStatementModalProps {
  open: boolean;
  onClose: () => void;
  agency: Agency;
  plot: PlotSummary | null;
  tenants: TenantLedgerItem[];
  billingPeriod: string;
  remittances?: RemittanceItem[];
  readOnly?: boolean;
  onRecordRemittance?: (payload: {
    plotId: string;
    landlordName: string;
    billingPeriod: string;
    grossCollected: number;
    commissionRate: number;
    commissionAmount: number;
    netRemitted: number;
    remittanceDate: string;
    referenceCode: string;
    paymentMethod: "Bank Transfer" | "M-Pesa" | "Cash" | "Cheque";
    stampLabel: string;
    notes: string;
  }) => Promise<void>;
}

export function LandlordStatementModal(props: LandlordStatementModalProps) {
  if (!props.open || !props.plot) return null;
  return (
    <LandlordStatementModalInner
      key={`${props.plot.id}-${props.billingPeriod}`}
      {...props}
      plot={props.plot}
    />
  );
}

function LandlordStatementModalInner({
  onClose,
  agency,
  plot,
  tenants,
  billingPeriod,
  remittances = [],
  readOnly = false,
  onRecordRemittance,
}: Omit<LandlordStatementModalProps, "plot"> & { plot: PlotSummary }) {
  const [showRemitForm, setShowRemitForm] = useState(false);
  const [remittanceDate, setRemittanceDate] = useState(getTodayISO());
  const [referenceCode, setReferenceCode] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<
    "Bank Transfer" | "M-Pesa" | "Cash" | "Cheque"
  >("Bank Transfer");
  const [stampLabel, setStampLabel] = useState(
    "COLLECTED & REMITTED TO LANDLORD"
  );
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const cleanup = () => document.body.classList.remove("printing-document");
    window.addEventListener("afterprint", cleanup);
    return () => {
      cleanup();
      window.removeEventListener("afterprint", cleanup);
    };
  }, []);

  const plotTenants = tenants.filter((t) => t.plotId === plot.id);
  const matchingRemittance = remittances.find(
    (r) => r.plotId === plot.id && r.billingPeriod === billingPeriod
  );

  const handlePrint = () => {
    document.body.classList.add("printing-document");
    window.print();
    setTimeout(() => document.body.classList.remove("printing-document"), 500);
  };

  const handleSubmitRemittance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onRecordRemittance) return;
    setSaving(true);
    setError(null);
    try {
      await onRecordRemittance({
        plotId: plot.id,
        landlordName: plot.landlordName,
        billingPeriod,
        grossCollected: plot.collectedRent,
        commissionRate: plot.commissionRate,
        commissionAmount: plot.commissionAmount,
        netRemitted: plot.netLandlordPayable,
        remittanceDate,
        referenceCode: referenceCode.trim().toUpperCase(),
        paymentMethod,
        stampLabel: stampLabel.trim() || "COLLECTED & REMITTED TO LANDLORD",
        notes: notes.trim(),
      });
      setShowRemitForm(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save remittance"
      );
    } finally {
      setSaving(false);
    }
  };

  const activeStampText = matchingRemittance
    ? matchingRemittance.stampLabel || "COLLECTED & REMITTED TO LANDLORD"
    : "RENT COLLECTION STATEMENT";

  const activeStampDate = matchingRemittance
    ? formatShortDate(matchingRemittance.remittanceDate)
    : formatShortDate(getTodayISO());

  return (
    <div
      className="print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px] sm:p-6"
      role="dialog"
      aria-modal="true"
    >
      <div className="print-modal-card max-h-[94vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
        {/* Top Modal Action Bar */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Building2 className="h-5 w-5 text-emerald-800" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Stamped Landlord Remittance Statement
              </h2>
              <p className="text-[11px] text-slate-500">
                {formatPlotName(plot.name)} · {formatPeriodLabel(billingPeriod)}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!readOnly && onRecordRemittance && (
              <button
                type="button"
                onClick={() => setShowRemitForm((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-900 transition hover:bg-amber-100"
              >
                <Stamp className="h-4 w-4" />
                {matchingRemittance
                  ? "Log Additional Payout"
                  : "Stamp & Mark Remitted"}
              </button>
            )}
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-2 rounded-xl bg-[#064E3B] px-4 py-2 text-xs font-bold text-white transition hover:bg-[#047857]"
            >
              <Printer className="h-4 w-4" />
              Print / Save PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              aria-label="Close statement"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Inline Stamp & Record Remittance Form (non-printing) */}
        {showRemitForm && !readOnly && (
          <form
            onSubmit={handleSubmitRemittance}
            className="no-print space-y-3 border-b border-amber-200 bg-amber-50/70 px-6 py-4"
          >
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-amber-950">
                Record Official Landlord Remittance & Apply Stamp
              </p>
              <span className="font-numeric text-xs font-extrabold text-emerald-900">
                Net Payout: {formatKESDecimal(plot.netLandlordPayable, agency.currency)}
              </span>
            </div>

            {error && (
              <div className="flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                  Remittance Date
                </label>
                <input
                  type="date"
                  value={remittanceDate}
                  onChange={(e) => setRemittanceDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium"
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                  Payout Method
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) =>
                    setPaymentMethod(
                      e.target.value as
                        | "Bank Transfer"
                        | "M-Pesa"
                        | "Cash"
                        | "Cheque"
                    )
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium"
                >
                  <option value="Bank Transfer">Bank Transfer</option>
                  <option value="M-Pesa">M-Pesa</option>
                  <option value="Cash">Cash</option>
                  <option value="Cheque">Cheque</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                  Bank / M-Pesa Reference
                </label>
                <input
                  type="text"
                  value={referenceCode}
                  onChange={(e) => setReferenceCode(e.target.value.toUpperCase())}
                  placeholder="e.g. EQB-782910"
                  className="font-numeric w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold uppercase"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                  Stamp Seal Text
                </label>
                <input
                  type="text"
                  value={stampLabel}
                  onChange={(e) => setStampLabel(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold uppercase"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                  Payout Notes (Optional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g. Remitted to Benedict Nyatangi Equity A/C"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRemitForm(false)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#047857] disabled:opacity-60"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {saving ? "Stamping…" : "Save Stamped Remittance"}
              </button>
            </div>
          </form>
        )}

        {/* Printable Document Body */}
        <div className="printable-sheet space-y-6 p-6 sm:p-8">
          {/* Header */}
          <div className="flex flex-col justify-between gap-4 border-b-2 border-[#064E3B] pb-5 sm:flex-row sm:items-start">
            <div className="flex items-center gap-3.5">
              <BrandLogo agency={agency} baseSizePx={54} />
              <div>
                <h3 className="text-xl font-extrabold tracking-tight text-emerald-950">
                  {agency.name}
                </h3>
                {agency.displayName && (
                  <p className="text-xs font-bold text-amber-700">
                    {agency.displayName}
                  </p>
                )}
                <p className="text-xs text-slate-500">
                  {agency.address} · {agency.phone}
                </p>
                <p className="text-xs text-slate-500">
                  {agency.email || "eldorethousefinder.helpdesk@gmail.com"}
                </p>
                <p className="text-xs text-slate-500">
                  Paybill:{" "}
                  <span className="num font-semibold">
                    {agency.paybillNumber}
                  </span>
                </p>
              </div>
            </div>
            <div className="text-left sm:text-right">
              <span className="inline-block rounded-full bg-emerald-900 px-3 py-1 text-[11px] font-bold tracking-wider text-white uppercase">
                {matchingRemittance
                  ? "STAMPED REMITTANCE STATEMENT"
                  : "RENT COLLECTION STATEMENT"}
              </span>
              <p className="mt-1.5 text-sm font-extrabold text-slate-900">
                {formatPeriodLabel(billingPeriod)}
              </p>
              <p className="text-xs text-slate-600">
                Property: <strong>{formatPlotName(plot.name)}</strong> ({plot.code || "Plot"})
              </p>
              <p className="text-xs text-slate-600">
                Landlord: <strong>{plot.landlordName}</strong>
              </p>
              <p className="num mt-1 text-[11px] text-slate-500">
                Ref: STA-{(plot.code || plot.id || "PLOT").toString().replace(/[^A-Za-z0-9]/g, "").toUpperCase()}-{billingPeriod.replace("-", "")}
              </p>
              <p className="text-[11px] text-slate-500">
                Issued: {formatShortDate(getTodayISO())}
              </p>
            </div>
          </div>

          {/* Remittance Verification Banner when Stamped */}
          {matchingRemittance && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-300 bg-emerald-50/80 px-4 py-3 text-xs">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" />
                <div>
                  <p className="font-extrabold tracking-wide text-emerald-950 uppercase">
                    {matchingRemittance.stampLabel}
                  </p>
                  <p className="text-emerald-800">
                    Remitted on{" "}
                    <strong>
                      {formatShortDate(matchingRemittance.remittanceDate)}
                    </strong>{" "}
                    via <strong>{matchingRemittance.paymentMethod}</strong>
                    {matchingRemittance.referenceCode && (
                      <>
                        {" "}
                        · Ref:{" "}
                        <strong className="font-numeric">
                          {matchingRemittance.referenceCode}
                        </strong>
                      </>
                    )}
                  </p>
                </div>
              </div>
              <span className="font-numeric rounded-lg bg-white px-3 py-1.5 text-sm font-extrabold text-emerald-900 ring-1 ring-emerald-200">
                Sent: {formatKESDecimal(matchingRemittance.netRemitted, agency.currency)}
              </span>
            </div>
          )}

          {/* Portfolio totals for the period */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-hairline bg-group/60 p-3.5">
              <p className="text-[11px] font-semibold text-slate-500 uppercase">
                Expected Rent
              </p>
              <p className="num mt-1 text-base font-bold text-slate-900">
                {formatKES(plot.expectedRent, agency.currency)}
              </p>
            </div>
            <div className="rounded-xl border border-hairline bg-collected-soft/70 p-3.5">
              <p className="text-[11px] font-semibold text-collected uppercase">
                Gross Collected
              </p>
              <p className="num mt-1 text-base font-bold text-forest">
                {formatKES(plot.collectedRent, agency.currency)}
              </p>
            </div>
            <div className="rounded-xl border border-hairline bg-card p-3.5">
              <p className="text-[11px] font-semibold text-slate-500 uppercase">
                Arrears Pending
              </p>
              <p className="num mt-1 text-base font-bold text-arrears">
                {formatKES(plot.balanceArrears, agency.currency)}
              </p>
            </div>
            <div className="rounded-xl border border-hairline bg-card p-3.5">
              <p className="text-[11px] font-semibold text-slate-500 uppercase">
                Collection Rate
              </p>
              <p className="num mt-1 text-base font-bold text-forest">
                {plot.expectedRent > 0
                  ? Math.round((plot.collectedRent / plot.expectedRent) * 100)
                  : 0}
                %
              </p>
            </div>
          </div>

          {/* Commission vs. Net Landlord Payout */}
          <div className="overflow-hidden rounded-xl border-2 border-forest">
            <div className="flex items-center justify-between border-b border-hairline bg-forest px-4 py-2">
              <p className="text-[11px] font-bold tracking-wider text-white uppercase">
                Commission vs. Net Landlord Payout
              </p>
              <p className="num text-[11px] font-bold text-emerald-200">
                {formatPeriodLabel(billingPeriod)}
              </p>
            </div>
            <div className="grid grid-cols-1 divide-y divide-hairline sm:grid-cols-2 sm:divide-x sm:divide-y-0">
              <div className="p-4">
                <p className="text-[11px] font-semibold text-gold uppercase">
                  Management Commission ({plot.commissionRate}%)
                </p>
                <p className="num mt-1 text-lg font-bold text-gold">
                  - {formatKESDecimal(plot.commissionAmount, agency.currency)}
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Charged on gross collected rent
                </p>
              </div>
              <div className="bg-forest/5 p-4">
                <p className="text-[11px] font-semibold text-forest uppercase">
                  Net Landlord Payout
                </p>
                <p className="num mt-1 text-lg font-extrabold text-forest">
                  {formatKESDecimal(plot.netLandlordPayable, agency.currency)}
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Payable to {plot.landlordName}
                </p>
              </div>
            </div>
          </div>

          {/* Tenant breakdown table */}
          <div className="overflow-hidden rounded-xl border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3">Unit</th>
                  <th className="px-4 py-3">Tenant & Phone</th>
                  <th className="px-4 py-3 text-right">Expected</th>
                  <th className="px-4 py-3 text-right">Collected</th>
                  <th className="px-4 py-3 text-right">Balance</th>
                  <th className="px-4 py-3">M-Pesa Ref</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {plotTenants.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-50/60">
                    <td className="font-numeric px-4 py-2.5 font-bold text-slate-800">
                      {t.unitNumber}
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="font-semibold text-slate-900">
                        {t.fullName}
                      </p>
                      <p className="font-numeric text-[11px] text-slate-500">
                        {t.phone || "No phone"}
                      </p>
                    </td>
                    <td className="font-numeric px-4 py-2.5 text-right text-slate-600">
                      {formatKES(t.expectedForPeriod, agency.currency)}
                    </td>
                    <td className="font-numeric px-4 py-2.5 text-right font-semibold text-emerald-700">
                      {formatKES(t.paidForPeriod, agency.currency)}
                    </td>
                    <td className="font-numeric px-4 py-2.5 text-right font-semibold text-red-600">
                      {formatKES(
                        Math.max(0, t.balanceForPeriod),
                        agency.currency
                      )}
                    </td>
                    <td className="font-numeric px-4 py-2.5 text-slate-500">
                      {t.lastMpesaCode || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Stamped Certification Footer */}
          <div className="flex flex-col justify-between gap-6 border-t border-slate-200 pt-5 sm:flex-row sm:items-end">
            <div className="space-y-1.5 text-xs text-slate-600">
              <p>
                Prepared & Audited by <strong>{agency.name}</strong>
                {agency.displayName ? ` (${agency.displayName})` : ""}
              </p>
              <p>
                Management Commission:{" "}
                <strong>{plot.commissionRate}%</strong> of Gross Collected Rent
                · Arrears Pending:{" "}
                <strong className="font-numeric text-red-700">
                  {formatKES(plot.balanceArrears, agency.currency)}
                </strong>
              </p>
              {matchingRemittance?.notes && (
                <p className="text-[11px] text-slate-500">
                  Payout Note: {matchingRemittance.notes}
                </p>
              )}
              <div className="pt-3">
                <AgentSignature agency={agency} dateText={activeStampDate} />
              </div>
            </div>

            <div className="flex flex-col items-center sm:items-end">
              <OfficialStamp
                config={agency}
                overrideFooter={activeStampText}
                dateText={activeStampDate}
              />
            </div>
          </div>

          <ComplianceFooter agency={agency} showPoweredBy={false} />
        </div>
      </div>
    </div>
  );
}
