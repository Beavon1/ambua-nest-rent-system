"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Plus,
  RefreshCw,
  Scale,
  ShieldAlert,
} from "lucide-react";
import { formatKES } from "@/lib/format";
import type { ReconciliationTransaction } from "./types";

interface AgencyOption {
  id: string;
  name: string;
  planTier: string;
}

const MATCH_REASON_LABELS: Record<string, string> = {
  amount_mismatch: "Amount differs from invoice",
  bill_ref_unmatched: "Reference not recognised",
  phone_unmatched: "No reference or phone match",
  wrong_short_code: "Wrong Till/shortcode",
  invoice_already_paid: "Invoice already paid",
  missing_receipt: "Missing receipt number",
};

function reasonLabel(reason: string): string {
  return MATCH_REASON_LABELS[reason] ?? reason.replace(/_/g, " ");
}

/**
 * Platform-owner billing desk (embedded in /super-admin):
 *  - issue subscription/boost/custom invoices to any partner agency;
 *  - the reconciliation queue — every Till 9597373 receipt that could not
 *    auto-match — with a one-click manual match (settles the invoice and
 *    activates the plan) or ignore action.
 */
export function PlatformBillingAdmin() {
  const [agencies, setAgencies] = useState<AgencyOption[]>([]);
  const [queue, setQueue] = useState<ReconciliationTransaction[]>([]);
  const [unmatchedCount, setUnmatchedCount] = useState(0);
  const [matchedCount, setMatchedCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState("");

  // Create-invoice form state.
  const [agencyId, setAgencyId] = useState("");
  const [kind, setKind] = useState<"subscription" | "boost" | "custom">("subscription");
  const [planTier, setPlanTier] = useState("starter");
  const [months, setMonths] = useState(1);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);

  const flash = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => setToast(""), 4000);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [agenciesRes, queueRes] = await Promise.all([
        fetch("/api/super-admin/agencies", { cache: "no-store" }),
        fetch("/api/admin/payments/reconciliation?status=UNMATCHED", { cache: "no-store" }),
      ]);
      const agenciesJson = await agenciesRes.json().catch(() => ({}));
      const queueJson = await queueRes.json().catch(() => ({}));
      if (!agenciesRes.ok) throw new Error(agenciesJson.error || "Could not load agencies.");
      if (!queueRes.ok) throw new Error(queueJson.error || "Could not load the reconciliation queue.");
      const list = (agenciesJson.agencies ?? []) as Array<AgencyOption & { isPlatformOwner: boolean }>;
      const partners = list.filter((agency) => !agency.isPlatformOwner);
      setAgencies(partners);
      if (partners.length && !agencyId) setAgencyId(partners[0].id);
      const rows = (queueJson.transactions ?? []) as ReconciliationTransaction[];
      setQueue(rows);
      setUnmatchedCount(queueJson.unmatchedCount ?? rows.length);
      setMatchedCount(queueJson.matchedCount ?? 0);
      setChoices((current) => {
        const next = { ...current };
        for (const row of rows) {
          if (!next[row.id] && row.candidateInvoices[0]) {
            next[row.id] = row.candidateInvoices[0].id;
          }
        }
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load platform billing.");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial billing load
    void load();
  }, [load]);

  const createInvoice = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setError("");
    try {
      const res = await fetch("/api/payments/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agencyId,
          kind,
          planTier,
          months,
          amount: amount.trim() ? Number(amount) : undefined,
          description: description.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not create the invoice.");
      flash(
        `Invoice ${json.invoice.reference} issued for ${formatKES(json.invoice.amount)} — the agency pays it from Settings → Platform Billing (Till ${json.till}).`
      );
      setAmount("");
      setDescription("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the invoice.");
    } finally {
      setCreating(false);
    }
  };

  const act = async (row: ReconciliationTransaction, action: "match" | "ignore") => {
    const invoiceId = choices[row.id] ?? "";
    if (action === "match" && !invoiceId) {
      setError("Choose the invoice this receipt settles first.");
      return;
    }
    setBusyKey(`${row.id}:${action}`);
    setError("");
    try {
      const res = await fetch(`/api/admin/payments/reconciliation/${row.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "match" ? { action, invoiceId } : { action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Reconciliation action failed.");
      flash(json.message || "Done.");
      if (action === "match") setMatchedCount((count) => count + 1);
      setQueue((current) => current.filter((item) => item.id !== row.id));
      setUnmatchedCount((count) => Math.max(0, count - 1));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reconciliation action failed.");
    } finally {
      setBusyKey("");
    }
  };

  return (
    <>
      {toast && (
        <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-forest px-4 py-2 text-xs font-bold text-white shadow-lg">
          {toast}
        </div>
      )}

      <section className="grid gap-3 lg:grid-cols-[1fr_1.4fr]">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-forest">
              <Plus className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">Issue an invoice</h2>
              <p className="text-[11px] text-slate-500">
                Subscription (list price unless overridden), boost or custom — payable to Till
                9597373.
              </p>
            </div>
          </div>
          <form onSubmit={createInvoice} className="mt-3 grid gap-2 sm:grid-cols-2">
            <select
              value={agencyId}
              onChange={(event) => setAgencyId(event.target.value)}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold focus:border-emerald-600 focus:outline-none sm:col-span-2"
              required
            >
              {agencies.map((agency) => (
                <option key={agency.id} value={agency.id}>
                  {agency.name} ({agency.planTier})
                </option>
              ))}
            </select>
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value as typeof kind)}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold focus:border-emerald-600 focus:outline-none"
            >
              <option value="subscription">Subscription</option>
              <option value="boost">Boost</option>
              <option value="custom">Custom invoice</option>
            </select>
            {kind === "subscription" ? (
              <select
                value={planTier}
                onChange={(event) => setPlanTier(event.target.value)}
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold focus:border-emerald-600 focus:outline-none"
              >
                <option value="starter">Starter — KES 1,000/mo</option>
                <option value="pro">Pro — KES 2,500/mo</option>
                <option value="unlimited">Unlimited — KES 5,000/mo</option>
              </select>
            ) : (
              <input
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                inputMode="numeric"
                placeholder="Amount (KES)"
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-emerald-600 focus:outline-none"
                required
              />
            )}
            {kind !== "boost" && kind !== "custom" && (
              <>
                <select
                  value={months}
                  onChange={(event) => setMonths(Number(event.target.value))}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-bold text-slate-700"
                >
                  {[1, 3, 6, 12].map((option) => (
                    <option key={option} value={option}>
                      {option} month{option === 1 ? "" : "s"}
                    </option>
                  ))}
                </select>
                <input
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  inputMode="numeric"
                  placeholder="Amount override (optional)"
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-emerald-600 focus:outline-none"
                />
              </>
            )}
            <input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Description (optional)"
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-emerald-600 focus:outline-none sm:col-span-2"
            />
            <button
              type="submit"
              disabled={creating || !agencyId}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-forest px-3 py-2 text-xs font-bold text-white transition hover:bg-forest-deep disabled:opacity-60 sm:col-span-2"
            >
              {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              Issue invoice
            </button>
          </form>
          <p className="mt-2 text-[10px] leading-relaxed text-slate-400">
            The agency sees it under Settings → Platform Billing and pays by STK Push to Till
            9597373 (Beavon Atambo) or manually with the payment reference.
          </p>
        </div>

        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
            <p className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
              <Scale className="h-3.5 w-3.5 text-forest" /> Reconciliation queue
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[9.5px] font-bold text-amber-800">
                {unmatchedCount} unmatched
              </span>
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[9.5px] font-bold text-emerald-800">
                {matchedCount} matched
              </span>
            </p>
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[10px] font-bold text-slate-600"
            >
              {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
              Refresh
            </button>
          </div>

          {error && (
            <p className="flex items-start gap-2 border-b border-red-100 bg-red-50 px-4 py-2 text-[11px] text-red-700">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
            </p>
          )}

          {loading && queue.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-6 text-[11px] text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
            </p>
          ) : queue.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-6 text-[11px] text-slate-500">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Nothing waiting — every Till 9597373 receipt is matched.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {queue.map((row) => (
                <li key={row.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[12px] font-extrabold text-slate-900">
                      {formatKES(row.amount)}
                      <span className="ml-2 font-mono text-[11px] font-bold text-slate-600">
                        {row.mpesaReceiptNumber}
                      </span>
                      <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[9.5px] font-bold text-amber-800">
                        <ShieldAlert className="h-3 w-3" /> {reasonLabel(row.matchReason)}
                      </span>
                    </p>
                    <p className="text-[10px] text-slate-400">
                      {(row.transTime || row.createdAt).slice(0, 16).replace("T", " ")}
                    </p>
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {row.senderName || "Unknown sender"} · {row.phone || "no phone"}
                    {row.billRefNumber ? ` · BillRef ${row.billRefNumber}` : ""}
                    {row.businessShortCode ? ` · Shortcode ${row.businessShortCode}` : ""}
                    {row.agencyName ? ` · likely ${row.agencyName}` : ""}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <select
                      value={choices[row.id] ?? ""}
                      onChange={(event) =>
                        setChoices((current) => ({ ...current, [row.id]: event.target.value }))
                      }
                      className="min-w-[14rem] flex-1 rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] font-semibold focus:border-emerald-600 focus:outline-none"
                    >
                      <option value="">Choose invoice to settle…</option>
                      {row.candidateInvoices.map((candidate) => (
                        <option key={candidate.id} value={candidate.id}>
                          {candidate.reference} — {candidate.agencyName || "agency"} ·{" "}
                          {formatKES(candidate.amount)} ({candidate.kind})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void act(row, "match")}
                      disabled={busyKey.startsWith(row.id) || !choices[row.id]}
                      className="inline-flex items-center gap-1 rounded-lg bg-forest px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-forest-deep disabled:opacity-50"
                    >
                      {busyKey === `${row.id}:match` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      Match &amp; mark paid
                    </button>
                    <button
                      type="button"
                      onClick={() => void act(row, "ignore")}
                      disabled={busyKey.startsWith(row.id)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-600 disabled:opacity-50"
                    >
                      Ignore
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}
