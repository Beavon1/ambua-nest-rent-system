"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  Banknote,
  CheckCircle2,
  ClipboardCopy,
  CreditCard,
  Landmark,
  Layers,
  Loader2,
  MessageCircle,
  RefreshCw,
  Send,
  Smartphone,
  Wallet,
} from "lucide-react";
import type { StaffRole } from "@/lib/types";

/* ------------------------------------------------------------------ types */

interface Rail {
  rail: "paybill" | "till" | "bank" | "cash";
  label: string;
  businessNo: string;
  accountNo: string;
  accountRefRule: string;
  bankName: string;
  bankCode: string;
  bankAccountName: string;
  bankAccountNumber: string;
  isDefault: boolean;
  stkCapable: boolean;
  source: string;
}

interface RailsPayload {
  rails: Rail[];
  paymentModes: string[];
  receivingDefault: string;
  collectionModeDefault: string;
  stkEnabled: boolean;
  railLines: string[];
  canManage: boolean;
}

interface StkRequest {
  id: string;
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  plotName: string;
  chargeType: string;
  amount: number;
  phone: string;
  status: string;
  statusLabel: string;
  fallbackMode: string;
  resultDesc: string;
  mpesaReceiptNumber: string;
  createdAt: string;
}

interface IntakeRow {
  id: string;
  rawLine: string;
  mpesaCode: string;
  amount: number;
  senderName: string;
  senderPhone: string;
  accountReference: string;
  detectedRail: string;
  matchedTenantName: string;
  matchStrategy: string;
  status: "verified" | "duplicate" | "unmatched" | "mismatch_suspected";
  reasons: string;
  paymentId: string;
}

interface PayoutBatch {
  id: string;
  plotId: string;
  landlordName: string;
  billingPeriod: string;
  collectionMode: string;
  grossCollected: number;
  rentCollected: number;
  commissionRate: number;
  commissionAmount: number;
  expensesAmount: number;
  netLandlordPayable: number;
  status: string;
  referenceCode: string;
  approvedByName: string;
}

interface TenantOption {
  id: string;
  fullName: string;
  unitNumber: string;
  phone: string;
  monthlyRent: number;
  plotId: string;
}

interface PromptResult {
  text: string;
  whatsappUrl: string;
  shortText: string;
}

/* ---------------------------------------------------------------- helpers */

const money = (value: number) =>
  new Intl.NumberFormat("en-KE", { style: "currency", currency: "KES", maximumFractionDigits: 0 }).format(
    Number(value) || 0
  );

const STATUS_TONE: Record<string, string> = {
  verified: "bg-emerald-100 text-emerald-800",
  duplicate: "bg-amber-100 text-amber-800",
  unmatched: "bg-slate-200 text-slate-700",
  mismatch_suspected: "bg-rose-100 text-rose-800",
  paid: "bg-emerald-100 text-emerald-800",
  pending: "bg-amber-100 text-amber-800",
  cancelled: "bg-slate-200 text-slate-700",
  timeout: "bg-slate-200 text-slate-700",
  failed: "bg-rose-100 text-rose-800",
  draft: "bg-slate-100 text-slate-600",
  approved: "bg-sky-100 text-sky-800",
  rejected: "bg-rose-100 text-rose-800",
};

const cardClass =
  "rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const labelClass = "mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500";
const inputClass =
  "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-800 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-200 disabled:bg-slate-100";

const CHARGE_TYPES = ["rent", "penalty", "water", "power"] as const;

/* -------------------------------------------------------------- component */

/**
 * Payments & rails: modes of payment, modes of receiving, STK Push prompts,
 * copy-ready prompts, bulk paste verification and landlord payouts.
 *
 * Everything is scoped server-side by the session's `agency_id`; this component
 * only ever renders what that agency's API returned.
 */
export function PaymentsRailsSection({ actorRole = "agency_owner" }: { actorRole?: StaffRole }) {
  const isOwner = actorRole === "agency_owner";

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [rails, setRails] = useState<RailsPayload | null>(null);
  const [stkRequests, setStkRequests] = useState<StkRequest[]>([]);
  const [stkConfigured, setStkConfigured] = useState(false);
  const [stkProblems, setStkProblems] = useState<string[]>([]);

  const [tenants, setTenants] = useState<TenantOption[]>([]);
  const [stkForm, setStkForm] = useState({
    tenantId: "",
    chargeType: "rent" as (typeof CHARGE_TYPES)[number],
    amount: "",
    phone: "",
    destination: "paybill" as "paybill" | "till" | "landlord_number",
  });

  const [promptKind, setPromptKind] = useState<"tenant" | "landlord" | "caretaker">("tenant");
  const [promptTenantId, setPromptTenantId] = useState("");
  const [prompt, setPrompt] = useState<PromptResult | null>(null);

  const [paste, setPaste] = useState("");
  const [intakeRows, setIntakeRows] = useState<IntakeRow[]>([]);
  const [intakeFilter, setIntakeFilter] = useState("");
  const [intakeSummary, setIntakeSummary] = useState<Record<string, number>>({});

  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [batches, setBatches] = useState<PayoutBatch[]>([]);
  const [missingPlots, setMissingPlots] = useState<Array<{ id: string; name: string }>>([]);
  const [canApprove, setCanApprove] = useState(false);

  const loadRails = useCallback(async () => {
    const [railsRes, stkRes, intakeRes] = await Promise.all([
      fetch("/api/payment-rails", { cache: "no-store" }),
      fetch("/api/mpesa/stk-push", { cache: "no-store" }),
      fetch("/api/payments/intake", { cache: "no-store" }),
    ]);
    if (railsRes.ok) setRails((await railsRes.json()) as RailsPayload);
    if (stkRes.ok) {
      const data = (await stkRes.json()) as {
        requests?: StkRequest[];
        stkConfigured?: boolean;
        stkProblems?: string[];
      };
      setStkRequests(data.requests ?? []);
      setStkConfigured(Boolean(data.stkConfigured));
      setStkProblems(data.stkProblems ?? []);
    }
    if (intakeRes.ok) {
      const data = (await intakeRes.json()) as {
        rows?: IntakeRow[];
        summary?: Record<string, number>;
      };
      setIntakeRows(data.rows ?? []);
      setIntakeSummary(data.summary ?? {});
    }
  }, []);

  const loadTenants = useCallback(async () => {
    const response = await fetch("/api/tenants", { cache: "no-store" });
    if (!response.ok) return;
    const data = (await response.json()) as { tenants?: Array<Record<string, unknown>> };
    setTenants(
      (data.tenants ?? []).map((row) => ({
        id: String(row.id ?? ""),
        fullName: String(row.fullName ?? ""),
        unitNumber: String(row.unitNumber ?? ""),
        phone: String(row.phone ?? ""),
        monthlyRent: Number(row.monthlyRent ?? 0),
        plotId: String(row.plotId ?? ""),
      }))
    );
  }, []);

  const loadPayouts = useCallback(async (value: string) => {
    const response = await fetch(`/api/payouts?period=${encodeURIComponent(value)}`, {
      cache: "no-store",
    });
    if (!response.ok) return;
    const data = (await response.json()) as {
      batches?: PayoutBatch[];
      missingPlots?: Array<{ id: string; name: string }>;
      canApprove?: boolean;
    };
    setBatches(data.batches ?? []);
    setMissingPlots(data.missingPlots ?? []);
    setCanApprove(Boolean(data.canApprove));
  }, []);

  useEffect(() => {
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        await Promise.all([loadRails(), loadTenants(), loadPayouts(period)]);
      } catch {
        setError("Could not load the payments workspace.");
      } finally {
        setLoading(false);
      }
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadRails, loadTenants, loadPayouts]);

  const say = (message: string) => {
    setNotice(message);
    setError(null);
    setTimeout(() => setNotice(null), 6000);
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      say("Copied — paste it into WhatsApp.");
    } catch {
      setError("Copy failed — select the text and copy manually.");
    }
  };

  /* ---- STK push ----------------------------------------------------- */
  const sendStk = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("stk");
    setError(null);
    try {
      const response = await fetch("/api/mpesa/stk-push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: stkForm.tenantId,
          chargeType: stkForm.chargeType,
          amount: Number(stkForm.amount),
          phone: stkForm.phone,
          destination: stkForm.destination,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        code?: string;
        error?: string;
        fallbackMode?: string;
        request?: StkRequest;
      };
      if (!response.ok) {
        setError(data.error || "The prompt could not be sent.");
        if (data.fallbackMode === "manual_whatsapp") {
          say("This rail cannot be prompted — use the copy-ready prompt below instead.");
        }
      } else {
        say(
          data.code === "DUPLICATE"
            ? "A prompt for this amount was just sent — waiting for the tenant's PIN."
            : "STK Push sent. The tenant will get the M-Pesa prompt on their phone."
        );
        setStkForm((prev) => ({ ...prev, amount: "" }));
      }
      await loadRails();
    } catch {
      setError("The prompt could not be sent.");
    } finally {
      setBusy("");
    }
  };

  const queryStk = async (id: string) => {
    setBusy(id);
    try {
      const response = await fetch(`/api/mpesa/stk-push/${id}/query`, { method: "POST" });
      const data = (await response.json().catch(() => ({}))) as {
        statusLabel?: string;
        error?: string;
        applied?: boolean;
      };
      if (!response.ok) setError(data.error || "The status could not be checked.");
      else
        say(
          `${data.statusLabel ?? "Pending"}${data.applied ? " — the ledger has been updated." : "."}`
        );
      await loadRails();
    } finally {
      setBusy("");
    }
  };

  /* ---- prompts ------------------------------------------------------ */
  const buildPrompt = async () => {
    setBusy("prompt");
    setPrompt(null);
    try {
      const params = new URLSearchParams({
        kind: promptKind,
        billingPeriod: period,
      });
      if (promptKind === "tenant" || promptKind === "caretaker") {
        if (!promptTenantId) {
          setError("Choose a tenant first.");
          return;
        }
        params.set("tenantId", promptTenantId);
      } else {
        const tenant = tenants.find((row) => row.id === promptTenantId);
        if (!tenant) {
          setError("Choose a tenant on the plot you want the landlord prompt for.");
          return;
        }
        params.set("plotId", tenant.plotId);
      }
      const response = await fetch(`/api/prompts?${params.toString()}`, { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as {
        prompt?: PromptResult;
        error?: string;
      };
      if (!response.ok || !data.prompt) {
        setError(data.error || "The prompt could not be built.");
        return;
      }
      setPrompt(data.prompt);
    } finally {
      setBusy("");
    }
  };

  /* ---- intake ------------------------------------------------------- */
  const parsePaste = async () => {
    if (!paste.trim()) return;
    setBusy("parse");
    try {
      const response = await fetch("/api/payments/intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "parse", raw: paste, billingPeriod: period }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      if (!response.ok) setError(data.error || "The lines could not be parsed.");
      else {
        say(data.message || "Lines parsed.");
        setPaste("");
        await loadRails();
      }
    } finally {
      setBusy("");
    }
  };

  const postVerified = async () => {
    const ids = visibleIntake
      .filter((row) => row.status === "verified" && !row.paymentId)
      .map((row) => row.id);
    if (!ids.length) {
      setError("There are no unposted verified lines to send to the ledger.");
      return;
    }
    setBusy("post");
    try {
      const response = await fetch("/api/payments/intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "post", rowIds: ids, billingPeriod: period }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      if (!response.ok) setError(data.error || "Could not post the lines.");
      else {
        say(data.message || "Posted.");
        await loadRails();
      }
    } finally {
      setBusy("");
    }
  };

  /* ---- payouts ------------------------------------------------------ */
  const payoutAction = async (body: Record<string, unknown>, key: string) => {
    setBusy(key);
    try {
      const response = await fetch("/api/payouts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, billingPeriod: period }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        batches?: PayoutBatch[];
        missingPlots?: Array<{ id: string; name: string }>;
        error?: string;
      };
      if (!response.ok) {
        setError(data.error || "The payout action failed.");
        return;
      }
      setBatches(data.batches ?? []);
      setMissingPlots(data.missingPlots ?? []);
      say("Payout updated.");
    } finally {
      setBusy("");
    }
  };

  const markPaid = async (batch: PayoutBatch) => {
    const reference = window.prompt(
      `Reference number for the ${money(batch.netLandlordPayable)} payout to ${batch.landlordName} (M-Pesa code, bank ref or cheque no):`
    );
    if (!reference) return;
    await payoutAction(
      { action: "mark_paid", batchId: batch.id, referenceCode: reference, payoutRail: "bank" },
      `paid-${batch.id}`
    );
  };

  // Plain derivation: the React Compiler memoises this itself, and an explicit
  // useMemo here would make it skip the component.
  const visibleIntake = intakeFilter
    ? intakeRows.filter((row) => row.status === intakeFilter)
    : intakeRows;

  const tenantLabel = (row: TenantOption) =>
    `${row.unitNumber} · ${row.fullName || "Unnamed unit"}${row.monthlyRent ? ` · ${money(row.monthlyRent)}` : ""}`;

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-1.5 text-lg font-black tracking-tight text-slate-900">
            <Wallet size={18} className="text-emerald-600" />
            Payments &amp; rails
          </h1>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-slate-600">
            Modes of payment, modes of receiving, STK Push prompts, bulk paste verification and
            landlord payouts — all scoped to this agency.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadRails();
            void loadPayouts(period);
          }}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </header>

      {error ? (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] font-semibold text-rose-800">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span className="flex-1">{error}</span>
        </div>
      ) : null}
      {notice ? (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11.5px] font-semibold text-emerald-800">
          <BadgeCheck size={14} className="mt-0.5 shrink-0" />
          <span>{notice}</span>
        </div>
      ) : null}

      {/* ------------------------------------------------ rails & modes */}
      <div className={cardClass}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900">
            <Layers size={14} className="text-slate-500" /> Modes of payment &amp; receiving
          </h2>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
            {rails?.collectionModeDefault === "direct_to_landlord"
              ? "Direct to landlord"
              : "Agency collects & remits"}
          </span>
        </div>

        <div className="mb-3 flex flex-wrap gap-1.5">
          {(rails?.paymentModes ?? []).map((mode) => (
            <span
              key={mode}
              className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-700"
            >
              {mode.replace(/_/g, " ")}
            </span>
          ))}
        </div>

        {rails?.rails?.length ? (
          <ul className="divide-y divide-slate-100">
            {rails.rails.map((rail) => (
              <li key={`${rail.rail}-${rail.businessNo}-${rail.bankAccountNumber}`} className="flex items-center justify-between gap-2 py-1.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  {rail.rail === "bank" ? (
                    <Landmark size={12} className="text-slate-400" />
                  ) : rail.rail === "cash" ? (
                    <Banknote size={12} className="text-slate-400" />
                  ) : (
                    <Smartphone size={12} className="text-slate-400" />
                  )}
                  <span className="truncate text-[11.5px] text-slate-800">
                    {rail.rail === "bank"
                      ? `${rail.bankName || "Bank"} · ${rail.bankAccountNumber}`
                      : rail.rail === "cash"
                        ? "Cash at the office"
                        : `${rail.label} ${rail.businessNo}${rail.accountRefRule ? ` · ${rail.accountRefRule}-<unit>` : ""}`}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {rail.isDefault ? (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-800">
                      default
                    </span>
                  ) : null}
                  {rail.stkCapable ? (
                    <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[9px] font-bold text-sky-800">
                      STK
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[11px] text-slate-500">No rails configured yet.</p>
        )}
        <p className="mt-2 text-[10px] text-slate-500">
          {isOwner
            ? "Change these on the WhatsApp/rail settings below — tenants see the same list in their prompt."
            : "Read-only: only the agency owner can change where tenants send money."}
        </p>
      </div>

      {/* ------------------------------------------------------ STK push */}
      <div className={cardClass}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900">
            <CreditCard size={14} className="text-slate-500" /> M-Pesa STK Push prompt
          </h2>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
              stkConfigured ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
            }`}
          >
            {stkConfigured ? "Daraja configured" : "Manual prompt only"}
          </span>
        </div>

        {!stkConfigured ? (
          <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
            STK Push is not configured on this deployment
            {stkProblems.length ? ` (${stkProblems.join("; ")})` : ""}. Use the copy-ready prompt
            below and the tenant pays on the Paybill/Till.
          </p>
        ) : null}

        <form onSubmit={sendStk} className="grid gap-2.5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className={labelClass} htmlFor="stk-tenant">
              Tenant
            </label>
            <select
              id="stk-tenant"
              className={inputClass}
              value={stkForm.tenantId}
              onChange={(e) => {
                const tenant = tenants.find((row) => row.id === e.target.value);
                setStkForm((prev) => ({
                  ...prev,
                  tenantId: e.target.value,
                  phone: tenant?.phone ?? "",
                  amount: tenant?.monthlyRent ? String(tenant.monthlyRent) : prev.amount,
                }));
              }}
            >
              <option value="">Choose a tenant…</option>
              {tenants.map((tenant) => (
                <option key={tenant.id} value={tenant.id}>
                  {tenantLabel(tenant)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor="stk-charge">
              Charge
            </label>
            <select
              id="stk-charge"
              className={inputClass}
              value={stkForm.chargeType}
              onChange={(e) =>
                setStkForm((prev) => ({
                  ...prev,
                  chargeType: e.target.value as (typeof CHARGE_TYPES)[number],
                }))
              }
            >
              {CHARGE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type[0].toUpperCase() + type.slice(1)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor="stk-amount">
              Amount (KES)
            </label>
            <input
              id="stk-amount"
              type="number"
              min={1}
              className={inputClass}
              value={stkForm.amount}
              onChange={(e) => setStkForm((prev) => ({ ...prev, amount: e.target.value }))}
            />
          </div>
          <div>
            <label className={labelClass} htmlFor="stk-phone">
              Phone
            </label>
            <input
              id="stk-phone"
              className={inputClass}
              placeholder="07xx xxx xxx"
              value={stkForm.phone}
              onChange={(e) => setStkForm((prev) => ({ ...prev, phone: e.target.value }))}
            />
          </div>
          <div>
            <label className={labelClass} htmlFor="stk-destination">
              Destination
            </label>
            <select
              id="stk-destination"
              className={inputClass}
              value={stkForm.destination}
              onChange={(e) =>
                setStkForm((prev) => ({
                  ...prev,
                  destination: e.target.value as typeof prev.destination,
                }))
              }
            >
              <option value="paybill">Agency Paybill</option>
              <option value="till">Agency Till (penalties)</option>
              <option value="landlord_number">Landlord number (manual only)</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={busy === "stk" || !stkForm.tenantId}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
            >
              {busy === "stk" ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
              Send prompt
            </button>
          </div>
        </form>

        {stkRequests.length ? (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-[11px]">
              <thead>
                <tr className="border-b border-slate-200 text-[9.5px] uppercase tracking-wide text-slate-500">
                  <th className="py-1.5 pr-2 font-bold">Tenant</th>
                  <th className="py-1.5 pr-2 font-bold">Charge</th>
                  <th className="py-1.5 pr-2 font-bold">Amount</th>
                  <th className="py-1.5 pr-2 font-bold">Status</th>
                  <th className="py-1.5 font-bold" />
                </tr>
              </thead>
              <tbody>
                {stkRequests.slice(0, 8).map((row) => (
                  <tr key={row.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-1.5 pr-2 text-slate-800">
                      {row.unitNumber} · {row.tenantName}
                    </td>
                    <td className="py-1.5 pr-2 capitalize text-slate-600">{row.chargeType}</td>
                    <td className="py-1.5 pr-2 font-semibold text-slate-800">{money(row.amount)}</td>
                    <td className="py-1.5 pr-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${
                          STATUS_TONE[row.status] ?? "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {row.statusLabel}
                      </span>
                      {row.fallbackMode === "manual_whatsapp" ? (
                        <span className="ml-1 rounded bg-amber-100 px-1 text-[9px] font-bold text-amber-800">
                          manual
                        </span>
                      ) : null}
                    </td>
                    <td className="py-1.5 text-right">
                      {row.status === "pending" ? (
                        <button
                          type="button"
                          onClick={() => void queryStk(row.id)}
                          disabled={busy === row.id}
                          className="rounded border border-slate-300 px-1.5 py-0.5 text-[9.5px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {busy === row.id ? "…" : "Query"}
                        </button>
                      ) : row.mpesaReceiptNumber ? (
                        <span className="font-mono text-[9.5px] text-emerald-700">
                          {row.mpesaReceiptNumber}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      {/* ------------------------------------------------------- prompts */}
      <div className={cardClass}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900">
            <MessageCircle size={14} className="text-slate-500" /> Copy-ready prompts
          </h2>
          <div className="flex gap-1">
            {(["tenant", "caretaker", "landlord"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => setPromptKind(kind)}
                className={`rounded-lg px-2 py-1 text-[10px] font-bold capitalize ${
                  promptKind === kind
                    ? "bg-slate-900 text-white"
                    : "border border-slate-300 bg-white text-slate-600"
                }`}
              >
                {kind}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-[1fr_auto]">
          <select
            className={inputClass}
            value={promptTenantId}
            onChange={(e) => setPromptTenantId(e.target.value)}
            aria-label="Choose a tenant"
          >
            <option value="">
              {promptKind === "landlord" ? "Choose a tenant on the plot…" : "Choose a tenant…"}
            </option>
            {tenants.map((tenant) => (
              <option key={tenant.id} value={tenant.id}>
                {tenantLabel(tenant)}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void buildPrompt()}
            disabled={busy === "prompt"}
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {busy === "prompt" ? <Loader2 size={12} className="animate-spin" /> : <ClipboardCopy size={12} />}
            Build prompt
          </button>
        </div>

        {prompt ? (
          <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-slate-800">
              {prompt.text}
            </pre>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => void copy(prompt.text)}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[10.5px] font-bold text-white hover:bg-emerald-700"
              >
                <ClipboardCopy size={11} /> Copy
              </button>
              <a
                href={prompt.whatsappUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[10.5px] font-bold text-emerald-800 hover:bg-emerald-50"
              >
                <Send size={11} /> Open in WhatsApp
              </a>
            </div>
          </div>
        ) : null}
      </div>

      {/* -------------------------------------------------- bulk intake */}
      <div className={cardClass}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900">
            <ClipboardCopy size={14} className="text-slate-500" /> Paste &amp; verify payments
          </h2>
          <span className="text-[10px] text-slate-500">
            {intakeSummary.verified ?? 0} verified · {intakeSummary.duplicate ?? 0} duplicate ·{" "}
            {intakeSummary.unmatched ?? 0} unmatched · {intakeSummary.mismatch_suspected ?? 0} flagged
          </span>
        </div>

        <textarea
          rows={4}
          className={inputClass}
          placeholder={
            "Paste M-Pesa / bank SMS lines here, one per line. HFCB and rail references are highlighted automatically."
          }
          value={paste}
          onChange={(e) => setPaste(e.target.value)}
        />
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void parsePaste()}
            disabled={busy === "parse" || !paste.trim()}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {busy === "parse" ? <Loader2 size={12} className="animate-spin" /> : <Layers size={12} />}
            Parse lines
          </button>
          <button
            type="button"
            onClick={() => void postVerified()}
            disabled={busy === "post"}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-[11px] font-bold text-emerald-800 hover:bg-emerald-50 disabled:opacity-60"
          >
            {busy === "post" ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
            Post verified
          </button>
          <select
            className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10.5px] font-semibold text-slate-700"
            value={intakeFilter}
            onChange={(e) => setIntakeFilter(e.target.value)}
            aria-label="Filter by status"
          >
            <option value="">All statuses</option>
            <option value="verified">Verified</option>
            <option value="duplicate">Duplicate</option>
            <option value="unmatched">Unmatched</option>
            <option value="mismatch_suspected">Mismatch suspected</option>
          </select>
        </div>

        {visibleIntake.length ? (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-[11px]">
              <thead>
                <tr className="border-b border-slate-200 text-[9.5px] uppercase tracking-wide text-slate-500">
                  <th className="py-1.5 pr-2 font-bold">Code</th>
                  <th className="py-1.5 pr-2 font-bold">Amount</th>
                  <th className="py-1.5 pr-2 font-bold">Payer</th>
                  <th className="py-1.5 pr-2 font-bold">Matched</th>
                  <th className="py-1.5 pr-2 font-bold">Status</th>
                  <th className="py-1.5 font-bold">Why</th>
                </tr>
              </thead>
              <tbody>
                {visibleIntake.slice(0, 40).map((row) => (
                  <tr key={row.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-1.5 pr-2 font-mono text-[10px] text-slate-700">
                      {row.mpesaCode || "—"}
                    </td>
                    <td className="py-1.5 pr-2 font-semibold text-slate-800">{money(row.amount)}</td>
                    <td className="py-1.5 pr-2 text-slate-600">
                      <span className="block">{row.senderName || "—"}</span>
                      <span className="text-[9.5px] text-slate-400">{row.senderPhone}</span>
                    </td>
                    <td className="py-1.5 pr-2 text-slate-700">
                      {row.matchedTenantName || "—"}
                      <span className="ml-1 text-[9px] uppercase text-slate-400">{row.matchStrategy}</span>
                    </td>
                    <td className="py-1.5 pr-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${
                          STATUS_TONE[row.status] ?? "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {row.status.replace(/_/g, " ")}
                      </span>
                      {row.paymentId ? (
                        <span className="ml-1 text-[9px] font-bold text-emerald-700">posted</span>
                      ) : null}
                    </td>
                    <td className="py-1.5 max-w-[220px] text-[9.5px] text-slate-500">
                      {row.reasons || "clean match"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-3 rounded-lg border border-dashed border-slate-300 px-3 py-3 text-center text-[11px] text-slate-500">
            Nothing pasted yet. Every line lands here with a status before any money moves.
          </p>
        )}
      </div>

      {/* ------------------------------------------------------ payouts */}
      <div className={cardClass}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900">
            <Landmark size={14} className="text-slate-500" /> Landlord payouts
          </h2>
          <div className="flex items-center gap-1.5">
            <input
              type="month"
              className="rounded-lg border border-slate-300 px-2 py-1 text-[10.5px] font-semibold text-slate-700"
              value={period}
              onChange={(e) => {
                setPeriod(e.target.value);
                void loadPayouts(e.target.value);
              }}
            />
            <button
              type="button"
              onClick={() => void payoutAction({ action: "build_all" }, "build-all")}
              disabled={busy === "build-all"}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[10.5px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {busy === "build-all" ? <Loader2 size={11} className="animate-spin" /> : <Layers size={11} />}
              Build all
            </button>
          </div>
        </div>

        {batches.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-[11px]">
              <thead>
                <tr className="border-b border-slate-200 text-[9.5px] uppercase tracking-wide text-slate-500">
                  <th className="py-1.5 pr-2 font-bold">Landlord</th>
                  <th className="py-1.5 pr-2 font-bold">Gross</th>
                  <th className="py-1.5 pr-2 font-bold">Commission</th>
                  <th className="py-1.5 pr-2 font-bold">Expenses</th>
                  <th className="py-1.5 pr-2 font-bold">Net payable</th>
                  <th className="py-1.5 pr-2 font-bold">Status</th>
                  <th className="py-1.5 font-bold">Action</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => (
                  <tr key={batch.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-1.5 pr-2 text-slate-800">
                      {batch.landlordName}
                      {batch.collectionMode === "direct_to_landlord" ? (
                        <span className="ml-1 rounded bg-sky-100 px-1 text-[9px] font-bold text-sky-800">
                          direct
                        </span>
                      ) : null}
                    </td>
                    <td className="py-1.5 pr-2 text-slate-700">{money(batch.grossCollected)}</td>
                    <td className="py-1.5 pr-2 text-slate-700">
                      {money(batch.commissionAmount)}
                      <span className="ml-1 text-[9px] text-slate-400">{batch.commissionRate}%</span>
                    </td>
                    <td className="py-1.5 pr-2 text-slate-700">{money(batch.expensesAmount)}</td>
                    <td className="py-1.5 pr-2 font-bold text-slate-900">
                      {money(batch.netLandlordPayable)}
                    </td>
                    <td className="py-1.5 pr-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${
                          STATUS_TONE[batch.status] ?? "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {batch.status}
                      </span>
                      {batch.referenceCode ? (
                        <span className="ml-1 font-mono text-[9px] text-slate-500">{batch.referenceCode}</span>
                      ) : null}
                    </td>
                    <td className="py-1.5">
                      {canApprove && isOwner ? (
                        <span className="flex flex-wrap gap-1">
                          {batch.status === "draft" || batch.status === "rejected" ? (
                            <button
                              type="button"
                              onClick={() =>
                                void payoutAction({ action: "approve", batchId: batch.id }, `ap-${batch.id}`)
                              }
                              disabled={busy === `ap-${batch.id}`}
                              className="rounded border border-emerald-300 px-1.5 py-0.5 text-[9.5px] font-bold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                            >
                              Approve
                            </button>
                          ) : null}
                          {batch.status === "approved" ? (
                            <button
                              type="button"
                              onClick={() => void markPaid(batch)}
                              disabled={busy === `paid-${batch.id}`}
                              className="rounded border border-sky-300 px-1.5 py-0.5 text-[9.5px] font-bold text-sky-700 hover:bg-sky-50 disabled:opacity-50"
                            >
                              Mark paid
                            </button>
                          ) : null}
                          {batch.status !== "paid" ? (
                            <button
                              type="button"
                              onClick={() =>
                                void payoutAction({ action: "reject", batchId: batch.id, reason: "Figures need review" }, `rj-${batch.id}`)
                              }
                              disabled={busy === `rj-${batch.id}`}
                              className="rounded border border-slate-300 px-1.5 py-0.5 text-[9.5px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Reject
                            </button>
                          ) : null}
                        </span>
                      ) : (
                        <span className="text-[9.5px] text-slate-400">
                          {batch.approvedByName ? `by ${batch.approvedByName}` : "CEO approval"}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-slate-300 px-3 py-3 text-center text-[11px] text-slate-500">
            No payout batches for {period}. Build them once the period&apos;s rent is in.
          </p>
        )}

        {missingPlots.length ? (
          <p className="mt-2 text-[10px] text-slate-500">
            {missingPlots.length} plot(s) still without a batch:{" "}
            {missingPlots.slice(0, 6).map((plot) => plot.name).join(", ")}
            {missingPlots.length > 6 ? "…" : ""}
          </p>
        ) : null}
      </div>
    </section>
  );
}
