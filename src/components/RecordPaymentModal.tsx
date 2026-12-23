"use client";

import React, { useEffect, useMemo, useState } from "react";
import { X, Smartphone, CheckCircle2, CloudOff, AlertCircle, ClipboardPaste } from "lucide-react";
import type { TenantLedgerItem } from "@/lib/types";
import { formatKES, getTodayISO, normalizeMpesaCode } from "@/lib/format";
import { kenyaDateTimeToIso, parseMpesaSms } from "@/lib/mpesa-parse";
import { suggestPayers, type MatchAlias } from "@/lib/payer-match";

/** Transaction details that travel with the payment when an SMS was pasted. */
interface SmsTransactionFields {
  rawMessage: string;
  transactionTime: string;
  transactionAt: string;
  payerName: string;
  payerPhone: string;
}

/** What the money is for — posted to the matching charge column server-side. */
export type PaymentChargeType = "rent" | "deposit" | "water";

export const PAYMENT_CHARGE_TYPES: { id: PaymentChargeType; label: string }[] = [
  { id: "rent", label: "Rent" },
  { id: "deposit", label: "Security Deposit" },
  { id: "water", label: "Water Bill" },
];

interface RecordPaymentModalProps {
  open: boolean;
  onClose: () => void;
  tenants: TenantLedgerItem[];
  defaultTenantId?: string;
  /** Pre-selected payment type (e.g. "water" from the Water Ledger's "+ Post Water Payment"). */
  defaultChargeType?: PaymentChargeType;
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
    chargeType: PaymentChargeType;
    rentAmount: number;
    waterAmount: number;
    depositAmount: number;
  } & SmsTransactionFields) => Promise<void>;
  onQueueOffline: (payload: {
    tenant: TenantLedgerItem;
    amount: number;
    mpesaCode: string;
    paymentMethod: string;
    paymentDate: string;
    billingPeriod: string;
    notes: string;
    chargeType: PaymentChargeType;
    rentAmount: number;
    waterAmount: number;
    depositAmount: number;
  } & SmsTransactionFields) => void;
}

export function RecordPaymentModal(props: RecordPaymentModalProps) {
  if (!props.open) return null;
  return (
    <RecordPaymentModalInner
      key={`${props.defaultTenantId ?? "first"}-${props.defaultPeriod}-${props.defaultChargeType ?? "rent"}`}
      {...props}
    />
  );
}

function RecordPaymentModalInner({
  onClose,
  tenants,
  defaultTenantId,
  defaultChargeType = "rent",
  defaultPeriod,
  isOnline,
  onSubmitOnline,
  onQueueOffline,
}: RecordPaymentModalProps) {
  const activeTenants = tenants.filter((t) => t.status !== "vacated");
  const selectableTenants = activeTenants.length > 0 ? activeTenants : tenants;
  const plotNames = [...new Set(selectableTenants.map((t) => t.plotName))];

  /** The unit the user chose, or opened this form from. Empty until then. */
  const [pickedTenantId, setPickedTenantId] = useState(defaultTenantId ?? "");
  /** Payment type: Rent | Security Deposit | Water Bill (whole amount to that charge). */
  const [chargeType, setChargeType] = useState<PaymentChargeType>(defaultChargeType);
  /** What the user typed; null while the amount follows the message or the balance. */
  const [typedAmount, setTypedAmount] = useState<string | null>(null);
  const [aliases, setAliases] = useState<MatchAlias[]>([]);
  const [mpesaCode, setMpesaCode] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<
    "M-Pesa" | "Bank Transfer" | "Cash" | "Cheque"
  >("M-Pesa");
  const [paymentDate, setPaymentDate] = useState(getTodayISO());
  const [billingPeriod, setBillingPeriod] = useState(defaultPeriod);
  const [notes, setNotes] = useState("");
  const [smsText, setSmsText] = useState("");
  const [transactionTime, setTransactionTime] = useState("");
  const [payerName, setPayerName] = useState("");
  const [payerPhone, setPayerPhone] = useState("");
  const [smsNotice, setSmsNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    // Matching still works on phones, unit references and names without these.
    fetch("/api/mpesa/aliases", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { aliases?: MatchAlias[] } | null) => {
        if (live && data?.aliases) setAliases(data.aliases);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const parsedSms = useMemo(() => (smsText.trim() ? parseMpesaSms(smsText) : null), [smsText]);
  const suggestions = useMemo(
    () => (parsedSms ? suggestPayers(parsedSms, tenants, aliases) : []),
    [parsedSms, tenants, aliases]
  );
  const certain = suggestions.find((item) => item.confidence === "high");
  const tenantId = pickedTenantId || certain?.tenantId || "";
  const selectedTenant = selectableTenants.find((t) => t.id === tenantId);
  const matched = suggestions.find((item) => item.tenantId === tenantId);
  const offers = matched
    ? []
    : suggestions.flatMap((item) => {
        const tenant = selectableTenants.find((t) => t.id === item.tenantId);
        return tenant ? [{ ...item, tenant }] : [];
      });

  const parsedAmount = parsedSms?.amount ?? 0;
  const rentDue = selectedTenant ? Math.max(0, selectedTenant.balanceForPeriod) : 0;
  /** What this tenant still owes for water (net of water payments already applied). */
  const waterDue = selectedTenant ? Math.max(0, selectedTenant.waterTotalDue) : 0;
  const usualAmount = selectedTenant
    ? chargeType === "water"
      ? waterDue
      : chargeType === "deposit"
        ? 0
        : rentDue || selectedTenant.monthlyRent
    : 0;
  const amount = typedAmount ?? (parsedAmount > 0 ? String(parsedAmount) : usualAmount > 0 ? String(usualAmount) : "");

  /** The whole amount belongs to the chosen charge type (server splits it). */
  const chargeSplit = (value: number) => ({
    chargeType,
    rentAmount: chargeType === "rent" ? value : 0,
    waterAmount: chargeType === "water" ? value : 0,
    depositAmount: chargeType === "deposit" ? value : 0,
  });

  /** Parses a pasted M-Pesa SMS and prefills every field it can read. */
  const handleSmsChange = (value: string) => {
    setSmsText(value);
    setTypedAmount(null);
    if (!value.trim()) {
      setSmsNotice(null);
      return;
    }
    const parsed = parseMpesaSms(value);
    const found: string[] = [];
    if (parsed.mpesaCode) {
      setMpesaCode(parsed.mpesaCode);
      found.push("code");
    }
    if (parsed.amount > 0) {
      found.push("amount");
    }
    if (parsed.paymentDate) {
      setPaymentDate(parsed.paymentDate);
      found.push("date");
    }
    if (parsed.paymentTime) {
      setTransactionTime(parsed.paymentTime);
      found.push("time");
    }
    setPaymentMethod("M-Pesa");
    if (parsed.senderName) setPayerName(parsed.senderName);
    if (parsed.senderPhone) setPayerPhone(parsed.senderPhone);
    if (parsed.senderName || parsed.senderPhone) found.push("payer");
    setSmsNotice(
      found.length > 0
        ? `Read from SMS: ${found.join(", ")}. Check the fields below before saving.`
        : "Could not read this message. Fill the fields below manually."
    );
  };

  const smsFields = (): SmsTransactionFields => {
    const hasSms = smsText.trim().length > 0;
    return {
      rawMessage: hasSms ? smsText.trim() : "",
      transactionTime: hasSms ? transactionTime : "",
      transactionAt: hasSms ? kenyaDateTimeToIso(paymentDate, transactionTime) : "",
      payerName: hasSms ? payerName.trim() : "",
      payerPhone: hasSms ? payerPhone.trim() : "",
    };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!selectedTenant) {
      setError("Choose the unit this payment is for.");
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
        ...chargeSplit(numericAmount),
        ...smsFields(),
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
        ...chargeSplit(numericAmount),
        ...smsFields(),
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
                {chargeType === "water"
                  ? "Record Water Payment"
                  : chargeType === "deposit"
                    ? "Record Security Deposit"
                    : "Record Rent Payment"}
              </h2>
              <p className="text-xs text-slate-500">
                Log M-Pesa confirmation code &amp; update ledger immediately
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

          {/* Paste full M-Pesa SMS: prefills code, amount, date/time and payer */}
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
            <label
              htmlFor="mpesa-sms-paste"
              className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-emerald-900"
            >
              <ClipboardPaste className="h-3.5 w-3.5" />
              Paste Full M-Pesa SMS
            </label>
            <textarea
              id="mpesa-sms-paste"
              value={smsText}
              onChange={(e) => handleSmsChange(e.target.value)}
              rows={3}
              placeholder="e.g. ULAGY56QOU Confirmed. Ksh5,000.00 received from JANE WANJIKU 0714228901 on 10/12/26 at 2:15 PM…"
              className="w-full rounded-lg border border-emerald-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
            />
            {smsNotice && (
              <p className="mt-1.5 text-[11px] text-emerald-900">{smsNotice}</p>
            )}
            {parsedSms && suggestions.length === 0 && !tenantId ? (
              <p className="mt-1.5 text-xs text-slate-700">No tenant matches this payer. Choose the unit below.</p>
            ) : null}
            {(payerName || payerPhone) && smsText.trim() && (
              <p className="mt-1 text-[11px] text-slate-600">
                Payer: <strong>{payerName || "—"}</strong>
                {payerPhone ? ` · ${payerPhone}` : ""}
              </p>
            )}
          </div>

          {offers.length > 0 ? (
            <div className="rounded-xl border border-sky-200 bg-sky-50 p-3">
              <p className="text-sm font-semibold text-sky-950">
                {offers.length === 1 ? "Suggested match" : "Suggested matches"}
              </p>
              <ul className="mt-1 divide-y divide-sky-200">
                {offers.map(({ tenant, reason }) => (
                  <li key={tenant.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">
                        {tenant.plotName}, Unit {tenant.unitNumber}: {tenant.fullName}
                      </p>
                      <p className="text-xs text-slate-700">{reason}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPickedTenantId(tenant.id)}
                      className="tap-target shrink-0 rounded-lg bg-sky-800 px-3 text-sm font-semibold text-white hover:bg-sky-900"
                    >
                      Use this
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Tenant selector */}
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              Tenant & Unit
            </label>
            <select
              value={tenantId}
              onChange={(e) => setPickedTenantId(e.target.value)}
              aria-label="Tenant and unit"
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              required
            >
              <option value="">Choose a unit</option>
              {plotNames.map((plotName) => (
                <optgroup key={plotName} label={plotName}>
                  {selectableTenants
                    .filter((t) => t.plotName === plotName)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.unitNumber}, {t.fullName} (rent {formatKES(t.monthlyRent)})
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            {matched ? (
              <p className="mt-2 flex items-start gap-1.5 text-xs text-emerald-900">
                <CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
                {matched.reason}.
              </p>
            ) : null}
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
                <span className="text-slate-300">|</span>
                <span className="text-slate-500">Water balance:</span>
                <span
                  className={`font-numeric font-bold ${
                    selectedTenant.waterBalance > 0
                      ? "text-sky-700"
                      : selectedTenant.waterCredit > 0
                        ? "text-emerald-700"
                        : "text-slate-600"
                  }`}
                >
                  {selectedTenant.waterCredit > 0 && selectedTenant.waterBalance < 0
                    ? `CR ${formatKES(-selectedTenant.waterBalance)}`
                    : formatKES(Math.max(0, selectedTenant.waterBalance))}
                </span>
              </div>
            )}
          </div>

          {/* Payment type: the whole amount posts to this charge */}
          <fieldset>
            <legend className="mb-1.5 block text-xs font-semibold text-slate-700">
              Payment Type
            </legend>
            <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Payment type">
              {PAYMENT_CHARGE_TYPES.map((option) => {
                const active = chargeType === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => {
                      setChargeType(option.id);
                      setTypedAmount(null);
                    }}
                    className={`rounded-xl border px-2 py-2 text-[12px] font-bold transition ${
                      active
                        ? option.id === "water"
                          ? "border-sky-600 bg-sky-600 text-white"
                          : "border-emerald-700 bg-emerald-700 text-white"
                        : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-[11px] text-slate-500">
              {chargeType === "water"
                ? "Posts to the water account only — rent and commission figures are untouched, and any unpaid water carries forward as arrears."
                : chargeType === "deposit"
                  ? "Posts to the security deposit held for this tenant — never counted as rent or commission."
                  : "Posts to rent for the billing month below."}
            </p>
          </fieldset>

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
                onChange={(e) => setTypedAmount(e.target.value)}
                placeholder="e.g. 8500"
                className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                required
              />
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {parsedAmount > 0 && selectedTenant && parsedAmount !== rentDue ? (
                  <span className="num rounded-md bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900 ring-1 ring-amber-200 ring-inset">
                    Parsed {formatKES(parsedAmount)} from SMS
                  </span>
                ) : null}
                {parsedAmount > 0 && Number(amount) !== parsedAmount ? (
                  <button
                    type="button"
                    onClick={() => setTypedAmount(null)}
                    className="rounded-md bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                  >
                    Use {formatKES(parsedAmount)}
                  </button>
                ) : null}
                {chargeType === "rent" && rentDue > 0 && Number(amount) !== rentDue ? (
                  <button
                    type="button"
                    onClick={() => setTypedAmount(String(rentDue))}
                    className="rounded-md bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                  >
                    Use rent balance {formatKES(rentDue)}
                  </button>
                ) : null}
                {chargeType === "water" && waterDue > 0 && Number(amount) !== waterDue ? (
                  <button
                    type="button"
                    onClick={() => setTypedAmount(String(waterDue))}
                    className="rounded-md bg-sky-50 px-2 py-1 text-xs font-semibold text-sky-800 hover:bg-sky-100"
                  >
                    Use water balance {formatKES(waterDue)}
                  </button>
                ) : null}
              </div>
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
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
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
                Payment Time
              </label>
              <input
                type="time"
                value={transactionTime}
                onChange={(e) => setTransactionTime(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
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
              placeholder="e.g. Received via Paybill"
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
              className="inline-flex items-center gap-2 rounded-xl bg-forest px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-collected disabled:opacity-60"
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
