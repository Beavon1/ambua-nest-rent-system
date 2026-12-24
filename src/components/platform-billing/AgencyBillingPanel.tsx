"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CreditCard,
  Loader2,
  Printer,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { formatKES } from "@/lib/format";
import { AgencyCheckoutModal } from "./AgencyCheckoutModal";
import type { PlatformInvoice } from "./types";

interface EntitlementsView {
  hasPaidSubscription: boolean;
  graceActive: boolean;
  degradationActive: boolean;
  graceEndsAt: string;
  overdueInvoiceCount: number;
  receiptsReadable: true;
  planTier: string;
  features: Record<
    "listing_boost" | "extra_caretaker_seats",
    { allowed: boolean; total: number; used: number; remaining: number; reason: string }
  >;
}

const PLAN_OPTIONS = [
  { tier: "starter", name: "Starter", price: 1000, units: "Up to 100 units" },
  { tier: "pro", name: "Pro", price: 2500, units: "Up to 500 units" },
  { tier: "unlimited", name: "Unlimited", price: 5000, units: "Unlimited units" },
] as const;

function statusBadge(status: string): string {
  if (status === "PAID") return "bg-emerald-100 text-emerald-800";
  if (status === "CANCELLED") return "bg-slate-200 text-slate-600";
  return "bg-amber-100 text-amber-800";
}

/**
 * Agency billing overview (`/settings/billing`): every platform invoice the
 * agency was issued, self-service subscription invoices at list price, and
 * the receipt links for settled ones. Payment itself happens in
 * `AgencyCheckoutModal` (STK Push to Till 9597373 + manual fallback).
 */
export function AgencyBillingPanel() {
  const [invoices, setInvoices] = useState<PlatformInvoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [till, setTill] = useState("9597373");
  const [tillOwner, setTillOwner] = useState("Beavon Atambo");
  const [stkConfigured, setStkConfigured] = useState(false);
  const [agencyPhone, setAgencyPhone] = useState("");
  const [selected, setSelected] = useState<PlatformInvoice | null>(null);
  const [planTier, setPlanTier] = useState<(typeof PLAN_OPTIONS)[number]["tier"]>("starter");
  const [months, setMonths] = useState(1);
  const [creating, setCreating] = useState(false);
  const [entitlements, setEntitlements] = useState<EntitlementsView | null>(null);
  const [featureBusy, setFeatureBusy] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [res, entRes] = await Promise.all([
        fetch("/api/payments/invoices", { cache: "no-store" }),
        fetch("/api/agency/entitlements", { cache: "no-store" }),
      ]);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not load billing invoices.");
      setInvoices(json.invoices ?? []);
      if (json.till) setTill(json.till);
      if (json.tillOwner) setTillOwner(json.tillOwner);
      setStkConfigured(Boolean(json.stkConfigured));
      setAgencyPhone(json.agencyPhone ?? "");
      const entJson = await entRes.json().catch(() => ({}));
      if (entRes.ok && entJson.entitlements) setEntitlements(entJson.entitlements);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load billing invoices.");
    } finally {
      setLoading(false);
    }
  }, []);

  const activateFeature = async (feature: "listing_boost" | "extra_caretaker_seats") => {
    setFeatureBusy(feature);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/agency/entitlements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feature }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "This feature requires a paid subscription.");
      setNotice(
        `${feature === "listing_boost" ? "Listing boost" : "Extra caretaker seat"} activated — ${json.remaining} remaining.`
      );
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Feature is not available.");
    } finally {
      setFeatureBusy("");
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial invoices load
    void load();
  }, [load]);

  const createSubscriptionInvoice = async () => {
    setCreating(true);
    setError("");
    try {
      const res = await fetch("/api/payments/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "subscription", planTier, months }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not create the invoice.");
      const invoice = { ...json.invoice, latestIntent: null } as PlatformInvoice;
      setInvoices((current) => [invoice, ...current]);
      setSelected(invoice);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the invoice.");
    } finally {
      setCreating(false);
    }
  };

  const plan = PLAN_OPTIONS.find((option) => option.tier === planTier) ?? PLAN_OPTIONS[0];

  return (
    <div className="space-y-4">
      <header className="rounded-3xl bg-forest p-5 text-white shadow-xl">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-emerald-200">
              <CreditCard className="h-3.5 w-3.5" /> Platform billing
            </p>
            <h1 className="mt-1.5 text-xl font-black sm:text-2xl">Ambua Nest subscription</h1>
            <p className="mt-1 max-w-xl text-[12px] leading-relaxed text-emerald-100/80">
              Pay by M-Pesa STK Push or manually to Buy Goods Till{" "}
              <strong className="text-white">{till}</strong> ({tillOwner}). Payments reconcile
              automatically and activate your plan instantly.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-[11px] font-bold text-white transition hover:bg-white/20"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Refresh
          </button>
        </div>
      </header>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {entitlements && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-extrabold text-slate-900">Plan entitlements</h2>
            <span
              className={`rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase ${
                entitlements.degradationActive
                  ? "bg-amber-100 text-amber-800"
                  : "bg-emerald-100 text-emerald-800"
              }`}
            >
              {entitlements.degradationActive
                ? entitlements.hasPaidSubscription
                  ? "Grace ended — features paused"
                  : "Awaiting paid plan"
                : entitlements.graceActive
                  ? "In grace period"
                  : "Active"}
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
            Boosts and extra caretaker seats require a paid invoice in good standing.
            <strong className="text-slate-700">
              {" "}
              Your invoices and existing printable receipts always stay visible, even when an
              account is overdue.
            </strong>
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {(
              [
                ["listing_boost", "Listing boosts"],
                ["extra_caretaker_seats", "Extra caretaker seats"],
              ] as const
            ).map(([key, label]) => {
              const decision = entitlements.features[key];
              return (
                <div
                  key={key}
                  className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-extrabold text-slate-800">{label}</p>
                    <p className="text-[10px] font-bold text-slate-500">
                      {decision.remaining} / {decision.total} left
                    </p>
                  </div>
                  {decision.reason && (
                    <p className="mt-1 text-[10px] leading-relaxed text-amber-800">
                      {decision.reason}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => void activateFeature(key)}
                    disabled={!decision.allowed || Boolean(featureBusy)}
                    className="mt-2 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[10px] font-bold text-emerald-800 disabled:opacity-50"
                  >
                    {featureBusy === key ? "Activating…" : `Use ${label.toLowerCase()}`}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-sm font-extrabold text-slate-900">Buy or renew a subscription</h2>
        <p className="mt-0.5 text-[11px] text-slate-500">
          Priced by the platform at list price — you are charged {formatKES(plan.price)} × months,
          never an amount typed in the browser.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto_auto]">
          <select
            value={planTier}
            onChange={(event) => setPlanTier(event.target.value as typeof planTier)}
            className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-semibold focus:border-emerald-600 focus:outline-none"
          >
            {PLAN_OPTIONS.map((option) => (
              <option key={option.tier} value={option.tier}>
                {option.name} — KES {option.price.toLocaleString()}/month · {option.units}
              </option>
            ))}
          </select>
          <select
            value={months}
            onChange={(event) => setMonths(Number(event.target.value))}
            className="rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs font-bold text-slate-700"
          >
            {[1, 3, 6, 12].map((option) => (
              <option key={option} value={option}>
                {option} month{option === 1 ? "" : "s"}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void createSubscriptionInvoice()}
            disabled={creating}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-forest px-4 py-2 text-xs font-bold text-white transition hover:bg-forest-deep disabled:opacity-60"
          >
            {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Smartphone className="h-3.5 w-3.5" />}
            Create &amp; pay {formatKES(plan.price * months)}
          </button>
        </div>
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-2.5">
          <p className="text-xs font-extrabold text-slate-900">Your platform invoices</p>
        </div>
        {loading && invoices.length === 0 ? (
          <p className="flex items-center gap-2 px-4 py-6 text-[11px] text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading invoices…
          </p>
        ) : invoices.length === 0 ? (
          <p className="px-4 py-6 text-[11px] text-slate-500">
            No invoices yet. Create a subscription invoice above, or Ambua Nest Realty will issue
            one here when a boost or custom charge applies.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {invoices.map((invoice) => (
              <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-[12px] font-extrabold text-slate-900">
                    {invoice.reference}
                    <span
                      className={`ml-2 rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase ${statusBadge(invoice.status)}`}
                    >
                      {invoice.status}
                    </span>
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-slate-500">
                    {invoice.description || invoice.kind}
                    {invoice.paidAt && invoice.status === "PAID"
                      ? ` · paid ${invoice.paidAt.slice(0, 10)} · ${invoice.mpesaReceiptNumber}`
                      : invoice.dueAt && invoice.status === "PENDING"
                        ? ` · due ${invoice.dueAt.slice(0, 10)}`
                        : ""}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[12px] font-black text-slate-900">{formatKES(invoice.amount)}</span>
                  {invoice.status === "PENDING" && (
                    <button
                      type="button"
                      onClick={() => setSelected(invoice)}
                      className="inline-flex items-center gap-1 rounded-lg bg-forest px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-forest-deep"
                    >
                      <Smartphone className="h-3.5 w-3.5" /> Pay via M-Pesa
                    </button>
                  )}
                  {invoice.status === "PAID" && (
                    <>
                      <a
                        href={`/print/platform-receipt/${encodeURIComponent(invoice.reference)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700"
                      >
                        <Printer className="h-3.5 w-3.5" /> A4
                      </a>
                      <a
                        href={`/print/platform-receipt/${encodeURIComponent(invoice.reference)}?thermal=1`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700"
                      >
                        <Printer className="h-3.5 w-3.5" /> 80mm
                      </a>
                      <a
                        href={`/print/platform-receipt/${encodeURIComponent(invoice.reference)}?thermal=58`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700"
                      >
                        <Printer className="h-3.5 w-3.5" /> 58mm
                      </a>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {selected && (
        <AgencyCheckoutModal
          invoice={selected}
          defaultPhone={agencyPhone}
          till={till}
          tillOwner={tillOwner}
          stkConfigured={stkConfigured}
          onClose={() => setSelected(null)}
          onPaid={() => void load()}
        />
      )}
    </div>
  );
}
