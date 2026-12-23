"use client";

import React, { useState } from "react";
import {
  X,
  FileText,
  Save,
  AlertCircle,
  Sparkles,
  Lock,
  ShieldCheck,
} from "lucide-react";
import type {
  Agency,
  AgreementItem,
  PlotSummary,
  TenantLedgerItem,
} from "@/lib/types";
import { getTodayISO } from "@/lib/format";
import { buildTenancyAgreementDraft } from "@/lib/agreement-template";

export interface AgreementSavePayload {
  id?: string;
  tenantId: string;
  agreementDate: string;
  startDate: string;
  endDate: string;
  monthlyRent: number;
  depositAmount: number;
  rentDueDay: number;
  rentDueTime: string;
  lockoutPenalty: number;
  agreementFee: number;
  noticePeriodDays: number;
  status: "active" | "expired" | "terminated";
  terms: string;
  signedAt: string;
}

interface AgreementModalProps {
  open: boolean;
  onClose: () => void;
  agency: Agency;
  plots: PlotSummary[];
  tenants: TenantLedgerItem[];
  editingAgreement?: AgreementItem | null;
  onSave: (payload: AgreementSavePayload) => Promise<void>;
}

export function AgreementModal(props: AgreementModalProps) {
  if (!props.open) return null;
  return (
    <AgreementModalInner
      key={props.editingAgreement?.id ?? `new-agr-${props.tenants[0]?.id ?? "none"}`}
      {...props}
    />
  );
}

function AgreementModalInner({
  onClose,
  agency,
  plots,
  tenants,
  editingAgreement = null,
  onSave,
}: AgreementModalProps) {
  const generateDraft = (opts: {
    tId: string;
    agrDate: string;
    stDate: string;
    enDate: string;
    rent: number;
    deposit: number;
    dueDay: number;
    dueTime: string;
    lockout: number;
    agrFee: number;
    noticeDays: number;
  }) => {
    const tenant = tenants.find((t) => t.id === opts.tId);
    const plot = tenant
      ? plots.find((p) => p.id === tenant.plotId)
      : undefined;

    return buildTenancyAgreementDraft({
      agencyName: agency.name,
      agencyDisplayName: agency.displayName,
      agencyPhone: agency.phone,
      agencyAddress: agency.address,
      paybillNumber: agency.paybillNumber,
      accountPrefix: agency.accountPrefix,
      currency: agency.currency,
      plotName: plot?.name || tenant?.plotName || "Managed Plot",
      plotLocation: plot?.location || "",
      unitNumber: tenant?.unitNumber || "Unit",
      landlordName:
        plot?.landlordName || tenant?.landlordName || "Benedict Nyatangi",
      caretakerName: plot?.caretakerName || tenant?.caretakerName || "",
      tenantName: tenant?.fullName || "Tenant",
      tenantPhone: tenant?.phone || "",
      tenantIdNumber: tenant?.idNumber || "",
      agreementDate: opts.agrDate,
      startDate: opts.stDate,
      endDate: opts.enDate,
      monthlyRent: opts.rent,
      depositAmount: opts.deposit,
      rentDueDay: opts.dueDay,
      payTo: tenant?.payTo,
      rentDueTime: opts.dueTime,
      lockoutPenalty: opts.lockout,
      agreementFee: opts.agrFee,
      noticePeriodDays: opts.noticeDays,
    });
  };

  const today = getTodayISO();
  const firstTenant = tenants[0];
  const initTenantId = editingAgreement?.tenantId ?? firstTenant?.id ?? "";
  const initAgreementDate =
    editingAgreement?.agreementDate ||
    editingAgreement?.signedAt ||
    editingAgreement?.startDate ||
    today;
  const initStartDate =
    editingAgreement?.startDate || firstTenant?.moveInDate || today;
  const initEndDate = editingAgreement ? editingAgreement.endDate || "" : "2026-12-31";
  const initRent = editingAgreement?.monthlyRent ?? firstTenant?.monthlyRent ?? 7000;
  const initDeposit =
    editingAgreement?.depositAmount ?? (firstTenant?.depositAmount || initRent);

  const defaultDueDay = tenants.find((t) => t.id === initTenantId)?.rentDueDay ?? 5;

  const [tenantId, setTenantId] = useState(initTenantId);
  const [agreementDate, setAgreementDate] = useState(initAgreementDate);
  const [startDate, setStartDate] = useState(initStartDate);
  const [endDate, setEndDate] = useState(initEndDate);
  const [monthlyRent, setMonthlyRent] = useState(String(initRent));
  const [depositAmount, setDepositAmount] = useState(String(initDeposit));
  const [rentDueDay, setRentDueDay] = useState(
    String(editingAgreement?.rentDueDay || defaultDueDay)
  );
  const [rentDueTime, setRentDueTime] = useState(
    editingAgreement?.rentDueTime || "5:00 PM"
  );
  const [lockoutPenalty, setLockoutPenalty] = useState(
    String(editingAgreement?.lockoutPenalty ?? 1000)
  );
  const [agreementFee, setAgreementFee] = useState(
    String(editingAgreement?.agreementFee ?? 1000)
  );
  const [noticePeriodDays, setNoticePeriodDays] = useState(
    String(editingAgreement?.noticePeriodDays || 30)
  );
  const [status, setStatus] = useState<"active" | "expired" | "terminated">(
    editingAgreement?.status === "expired" ||
      editingAgreement?.status === "terminated"
      ? editingAgreement.status
      : "active"
  );
  const [terms, setTerms] = useState(
    editingAgreement
      ? editingAgreement.terms || ""
      : generateDraft({
          tId: initTenantId,
          agrDate: initAgreementDate,
          stDate: initStartDate,
          enDate: initEndDate,
          rent: initRent,
          deposit: initDeposit,
          dueDay: 10,
          dueTime: "5:00 PM",
          lockout: 1000,
          agrFee: 1000,
          noticeDays: 30,
        })
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isLocked = Boolean(
    editingAgreement?.isLocked || editingAgreement?.workflowStage === "executed"
  );

  const handleTenantChange = (nextId: string) => {
    setTenantId(nextId);
    const match = tenants.find((t) => t.id === nextId);
    if (match && !editingAgreement) {
      const rent = match.monthlyRent;
      const deposit = match.depositAmount || rent;
      const stDate = match.moveInDate || startDate;
      setMonthlyRent(String(rent));
      setDepositAmount(String(deposit));
      setStartDate(stDate);
      setRentDueDay(String(match.rentDueDay));
      setTerms(
        generateDraft({
          tId: nextId,
          agrDate: agreementDate,
          stDate,
          enDate: endDate,
          rent,
          deposit,
          dueDay: match.rentDueDay,
          dueTime: rentDueTime || "5:00 PM",
          lockout: Number(lockoutPenalty) || 1000,
          agrFee: Number(agreementFee) || 1000,
          noticeDays: Number(noticePeriodDays) || 30,
        })
      );
    }
  };

  const handleRegenerateDraft = () => {
    if (isLocked) return;
    setTerms(
      generateDraft({
        tId: tenantId,
        agrDate: agreementDate,
        stDate: startDate,
        enDate: endDate,
        rent: Math.max(0, Number(monthlyRent) || 0),
        deposit: Math.max(0, Number(depositAmount) || 0),
        dueDay: Math.max(1, Math.min(31, Number(rentDueDay) || defaultDueDay)),
        dueTime: rentDueTime || "5:00 PM",
        lockout: Math.max(0, Number(lockoutPenalty) || 0),
        agrFee: Math.max(0, Number(agreementFee) || 0),
        noticeDays: Math.max(1, Number(noticePeriodDays) || 30),
      })
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (isLocked) {
      setError(
        "This tenancy agreement is Signed & Locked (Immutable) and cannot be edited."
      );
      return;
    }
    if (!tenantId) {
      setError("Please select a tenant.");
      return;
    }

    setSaving(true);
    try {
      await onSave({
        id: editingAgreement?.id,
        tenantId,
        agreementDate: agreementDate || getTodayISO(),
        startDate: startDate || getTodayISO(),
        endDate,
        signedAt: editingAgreement?.signedAt || "",
        monthlyRent: Math.max(0, Number(monthlyRent) || 0),
        depositAmount: Math.max(0, Number(depositAmount) || 0),
        rentDueDay: Math.max(1, Math.min(31, Number(rentDueDay) || defaultDueDay)),
        rentDueTime: rentDueTime.trim() || "5:00 PM",
        lockoutPenalty: Math.max(0, Number(lockoutPenalty) || 0),
        agreementFee: Math.max(0, Number(agreementFee) || 0),
        noticePeriodDays: Math.max(1, Number(noticePeriodDays) || 30),
        status,
        terms: terms.trim(),
      });
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save lease agreement"
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[94vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-forest text-white">
              {isLocked ? (
                <Lock className="h-5 w-5" />
              ) : (
                <FileText className="h-5 w-5" />
              )}
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                {isLocked
                  ? "Signed & Locked Tenancy Agreement (Read-Only)"
                  : editingAgreement
                  ? "Edit Draft Tenancy Agreement"
                  : "Draft New Tenancy Agreement"}
              </h2>
              <p className="text-xs text-slate-500">
                Auto-filled {agency.name} / {agency.displayName} template ·
                Editable until signed & locked
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          {isLocked && (
            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 text-xs text-emerald-950">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
              <div>
                <p className="font-extrabold">Signed & Locked (Immutable)</p>
                <p className="mt-0.5 text-emerald-800">
                  This tenancy agreement has been signed and permanently locked
                  against editing or deletion. Use &ldquo;View / Print&rdquo; to
                  download or print official PDF copies.
                </p>
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              Tenant, Plot & Unit
            </label>
            <select
              value={tenantId}
              onChange={(e) => handleTenantChange(e.target.value)}
              disabled={Boolean(editingAgreement) || isLocked}
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 disabled:bg-slate-100 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              required
            >
              {tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  [{t.plotName}] {t.unitNumber} — {t.fullName} ({t.phone || "No phone"})
                </option>
              ))}
            </select>
          </div>

          {/* Dates Row */}
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Agreement Date
              </label>
              <input
                type="date"
                value={agreementDate}
                onChange={(e) => setAgreementDate(e.target.value)}
                disabled={isLocked}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 disabled:bg-slate-100 focus:border-emerald-600 focus:outline-none"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Start Date
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                disabled={isLocked}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 disabled:bg-slate-100 focus:border-emerald-600 focus:outline-none"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                End Date (Optional)
              </label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                disabled={isLocked}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 disabled:bg-slate-100 focus:border-emerald-600 focus:outline-none"
              />
            </div>
          </div>

          {/* Core Financial Fields */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Monthly Rent (KES)
              </label>
              <input
                type="number"
                min="0"
                value={monthlyRent}
                onChange={(e) => setMonthlyRent(e.target.value)}
                disabled={isLocked}
                className="font-numeric w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-900 disabled:bg-slate-100"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Deposit (KES)
              </label>
              <input
                type="number"
                min="0"
                value={depositAmount}
                onChange={(e) => setDepositAmount(e.target.value)}
                disabled={isLocked}
                className="font-numeric w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-900 disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-emerald-900">
                Agreement Fee (KES)
              </label>
              <input
                type="number"
                min="0"
                value={agreementFee}
                onChange={(e) => setAgreementFee(e.target.value)}
                disabled={isLocked}
                className="font-numeric w-full rounded-xl border border-emerald-300 bg-emerald-50/40 px-3 py-2 text-xs font-bold text-emerald-950 disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-red-700">
                Lockout Penalty (KES)
              </label>
              <input
                type="number"
                min="0"
                value={lockoutPenalty}
                onChange={(e) => setLockoutPenalty(e.target.value)}
                disabled={isLocked}
                className="font-numeric w-full rounded-xl border border-red-200 bg-red-50/40 px-3 py-2 text-xs font-bold text-red-900 disabled:bg-slate-100"
              />
            </div>
          </div>

          {/* Policy Summary Fields (10th @ 5:00 PM + 30-Day Notice) */}
          <div className="grid grid-cols-2 gap-3 rounded-xl border border-amber-200 bg-amber-50/50 p-3.5 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-[11px] font-bold text-amber-950">
                Rent Due Day
              </label>
              <input
                type="number"
                min="1"
                max="31"
                value={rentDueDay}
                onChange={(e) => setRentDueDay(e.target.value)}
                disabled={isLocked}
                className="font-numeric w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-bold disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-amber-950">
                Due Cutoff Time
              </label>
              <input
                type="text"
                value={rentDueTime}
                onChange={(e) => setRentDueTime(e.target.value)}
                disabled={isLocked}
                placeholder="5:00 PM"
                className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-bold disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-amber-950">
                Vacate Notice (Days)
              </label>
              <input
                type="number"
                min="1"
                max="365"
                value={noticePeriodDays}
                onChange={(e) => setNoticePeriodDays(e.target.value)}
                disabled={isLocked}
                className="font-numeric w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-bold disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-amber-950">
                Lease Status
              </label>
              <select
                value={status}
                onChange={(e) =>
                  setStatus(
                    e.target.value as "active" | "expired" | "terminated"
                  )
                }
                disabled={isLocked}
                className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-bold disabled:bg-slate-100"
              >
                <option value="active">Active</option>
                <option value="expired">Expired</option>
                <option value="terminated">Terminated</option>
              </select>
            </div>
          </div>

          {/* Editable Full Agreement Body */}
          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-700">
                Complete Tenancy Agreement Text (Editable before Locking)
              </label>
              {!isLocked && (
                <button
                  type="button"
                  onClick={handleRegenerateDraft}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
                >
                  <Sparkles className="h-3 w-3" />
                  Refresh Auto-Fill Template
                </button>
              )}
            </div>
            <textarea
              rows={11}
              value={terms}
              onChange={(e) => setTerms(e.target.value)}
              disabled={isLocked}
              className="font-sans w-full rounded-xl border border-slate-300 bg-slate-50/40 p-3.5 text-xs leading-relaxed text-slate-900 disabled:bg-slate-100 disabled:text-slate-600 focus:border-emerald-600 focus:bg-white focus:outline-none"
              required
            />
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50"
            >
              Close
            </button>
            {!isLocked && (
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 rounded-xl bg-forest px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-collected disabled:opacity-60"
              >
                <Save className="h-4 w-4" />
                {saving
                  ? "Saving…"
                  : editingAgreement
                  ? "Update Draft Agreement"
                  : "Create & Start Approval Workflow"}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
