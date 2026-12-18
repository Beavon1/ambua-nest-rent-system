"use client";

import React, { useState } from "react";
import { X, Smartphone, CheckCircle2, CloudOff, AlertCircle } from "lucide-react";
import type { TenantLedgerItem } from "@/lib/types";
import { formatKES, getTodayISO, normalizeMpesaCode } from "@/lib/format";

interface RecordPaymentModalProps {
  open: boolean;
  onClose: () => void;
  tenants: TenantLedgerItem[];
  defaultTenantId?: string;
  defaultPeriod: string;
  isOnline: boolean;
  onSubmitOnline: (payload: {
    tenantId: string;
    amount: number;
    mpesaCode: string;
    paymentMethod: "M-Pesa" | "Bank Transfer" | "Cash" | "Cheque";
    paymentDate: string;
    billingPeriod: string;
    notes: string;
  }) => Promise<void>;
  onQueueOffline: (payload: {
    tenant: TenantLedgerItem;
    amount: number;
    mpesaCode: string;
    paymentMethod: string;
    paymentDate: string;
    billingPeriod: string;
    notes: string;
  }) => void;
}

export function RecordPaymentModal(props: RecordPaymentModalProps) {
  if (!props.open) return null;
  return (
    <RecordPaymentModalInner
      key={`${props.defaultTenantId ?? "first"}-${props.defaultPeriod}`}
      {...props}
    />
  );
}

function RecordPaymentModalInner({
  onClose,
  tenants,
  defaultTenantId,
  defaultPeriod,
  isOnline,
  onSubmitOnline,
  onQueueOffline,
}: RecordPaymentModalProps) {
  const activeTenants = tenants.filter((t) => t.status !== "vacated");
  const selectableTenants = activeTenants.length > 0 ? activeTenants : tenants;

  const initialTenantId = defaultTenantId || selectableTenants[0]?.id || "";
  const initialMatch = selectableTenants.find((t) => t.id === initialTenantId);
  const initialSuggested = initialMatch
    ? initialMatch.balanceForPeriod > 0
      ? initialMatch.balanceForPeriod
      : initialMatch.monthlyRent
    : 0;

  const [tenantId, setTenantId] = useState(initialTenantId);
  const [amount, setAmount] = useState(
    initialSuggested > 0 ? String(initialSuggested) : ""
  );
  const [mpesaCode, setMpesaCode] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<
    "M-Pesa" | "Bank Transfer" | "Cash" | "Cheque"
  >("M-Pesa");
  const [paymentDate, setPaymentDate] = useState(getTodayISO());
  const [billingPeriod, setBillingPeriod] = useState(defaultPeriod);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedTenant = selectableTenants.find((t) => t.id === tenantId);

  const handleTenantChange = (nextId: string) => {
    setTenantId(nextId);
    const match = selectableTenants.find((t) => t.id === nextId);
    if (match) {
      const suggested =
        match.balanceForPeriod > 0 ? match.balanceForPeriod : match.monthlyRent;
      setAmount(suggested > 0 ? String(suggested) : "");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!selectedTenant) {
      setError("Please select a tenant.");
      return;
    }

    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setError("Please enter a valid payment amount greater than 0.");
      return;
    }

    const cleanCode = normalizeMpesaCode(mpesaCode);
    if (paymentMethod === "M-Pesa" && cleanCode.length > 0 && cleanCode.length < 6) {
      setError("M-Pesa transaction code looks too short (usually 10 characters).");
      return;
    }

    if (!isOnline) {
      onQueueOffline({
        tenant: selectedTenant,
        amount: numericAmount,
        mpesaCode: cleanCode,
        paymentMethod,
        paymentDate,
        billingPeriod,
        notes: notes.trim(),
      });
      onClose();
      return;
    }

    setSubmitting(true);
    try {
      await onSubmitOnline({
        tenantId: selectedTenant.id,
        amount: numericAmount,
        mpesaCode: cleanCode,
        paymentMethod,
        paymentDate,
        billingPeriod,
        notes: notes.trim(),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record payment");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="record-payment-title"
    >
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-900 text-white">
              <Smartphone className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="record-payment-title"
                className="text-base font-bold text-slate-900"
              >
                Record Rent Payment
              </h2>
              <p className="text-xs text-slate-500">
                Log M-Pesa confirmation code & update ledger immediately
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            aria-label="Close modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          {!isOnline && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <CloudOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <p>
                <strong>You are currently offline.</strong> This payment will be
                safely queued on your device and synced automatically once
                connectivity returns.
              </p>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <p>{error}</p>
            </div>
          )}

          {/* Tenant selector */}
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              Tenant & Unit
            </label>
            <select
              value={tenantId}
              onChange={(e) => handleTenantChange(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              required
            >
              {selectableTenants.map((t) => (
                <option key={t.id} value={t.id}>
                  [{t.plotName}] {t.unitNumber} — {t.fullName} (Rent:{" "}
                  {formatKES(t.monthlyRent)})
                </option>
              ))}
            </select>
            {selectedTenant && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                <span className="text-slate-500">Expected:</span>
                <span className="font-numeric font-semibold text-slate-900">
                  {formatKES(selectedTenant.expectedForPeriod)}
                </span>
                <span className="text-slate-300">|</span>
                <span className="text-slate-500">Paid:</span>
                <span className="font-numeric font-semibold text-emerald-700">
                  {formatKES(selectedTenant.paidForPeriod)}
                </span>
                <span className="text-slate-300">|</span>
                <span className="text-slate-500">Balance:</span>
                <span
                  className={`font-numeric font-bold ${
                    selectedTenant.balanceForPeriod > 0
                      ? "text-red-600"
                      : "text-emerald-700"
                  }`}
                >
                  {formatKES(Math.max(0, selectedTenant.balanceForPeriod))}
                </span>
              </div>
            )}
          </div>

          {/* Amount + Quick fill */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Amount Paid (KES)
              </label>
              <input
                type="number"
                min="1"
                step="any"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="e.g. 8500"
                className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                required
              />
              {selectedTenant && selectedTenant.balanceForPeriod > 0 && (
                <div className="mt-1.5 flex gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setAmount(String(selectedTenant.balanceForPeriod))
                    }
                    className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
                  >
                    Fill Balance ({formatKES(selectedTenant.balanceForPeriod)})
                  </button>
                </div>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Payment Method
              </label>
              <select
                value={paymentMethod}
                onChange={(e) =>
                  setPaymentMethod(
                    e.target.value as
                      | "M-Pesa"
                      | "Bank Transfer"
                      | "Cash"
                      | "Cheque"
                  )
                }
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              >
                <option value="M-Pesa">M-Pesa</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Cash">Cash</option>
                <option value="Cheque">Cheque</option>
              </select>
            </div>
          </div>

          {/* M-Pesa code */}
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              M-Pesa Transaction Code / Reference
            </label>
            <input
              type="text"
              value={mpesaCode}
              onChange={(e) => setMpesaCode(e.target.value.toUpperCase())}
              placeholder="e.g. TD49K8M2PQ"
              className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold tracking-wider text-slate-900 uppercase placeholder:font-sans placeholder:tracking-normal placeholder:normal-case focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Duplicate M-Pesa codes are automatically detected to prevent double
              entry.
            </p>
          </div>

          {/* Payment Date & Billing Period */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Payment Date
              </label>
              <input
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                required
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Rent Month / Period
              </label>
              <input
                type="month"
                value={billingPeriod}
                onChange={(e) => setBillingPeriod(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                required
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              Notes (Optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Received via Paybill 522533"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-xl bg-[#064E3B] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#047857] disabled:opacity-60"
            >
              <CheckCircle2 className="h-4 w-4" />
              {submitting
                ? "Recording…"
                : isOnline
                ? "Confirm Payment"
                : "Queue Offline"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
