"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { formatKES } from "@/lib/format";
import type { ReconciliationTransaction } from "./types";

interface AgencyOption {
  id: string;
  name: string;
  planTier: string;
}

interface ReconciliationAuditEntry {
  id: string;
  transactionId: string;
  mpesaReceiptNumber: string;
  action: string;
  matchedBy: string;
  matchedAt: string;
  reconciliationNote: string;
  auditReason: string;
  previousMatchStatus: string;
  newMatchStatus: string;
  invoiceId: string;
  previousInvoiceId: string;
  amount: number;
  createdAt: string;
}

type QueueTab = "UNMATCHED" | "MATCHED" | "IGNORED" | "AUDIT";

const MATCH_REASON_LABELS: Record<string, string> = {
  amount_mismatch: "Amount differs from invoice",
  bill_ref_unmatched: "Reference not recognised",
  phone_unmatched: "No reference or phone match",
  wrong_short_code: "Wrong Till/shortcode",
  invoice_already_paid: "Invoice already paid",
  missing_receipt: "Missing receipt number",
  reversed: "Reversed by audit",
};

function reasonLabel(reason: string): string {
  return MATCH_REASON_LABELS[reason] ?? reason.replace(/_/g, " ");
}

/**
 * Platform-owner billing desk (embedded in /super-admin):
 *  - issue subscription/boost/custom invoices to any partner agency;
 *  - the reconciliation queue — every Till 9597373 receipt that could not
 *    auto-match — with mandatory reconciliation notes, matched_by/matched_at
 *    stamped from the session/server, a MATCHED tab with audited unmatch /
 *    reversal, and the immutable reconciliation audit trail.
 */
export function PlatformBillingAdmin() {
  const [agencies, setAgencies] = useState<AgencyOption[]>([]);
  const [queue, setQueue] = useState<ReconciliationTransaction[]>([]);
  const [auditEntries, setAuditEntries] = useState<ReconciliationAuditEntry[]>([]);
  const [tab, setTab] = useState<QueueTab>("UNMATCHED");
  const [unmatchedCount, setUnmatchedCount] = useState(0);
  const [matchedCount, setMatchedCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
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
    setTimeout(() => setToast(""), 5000);
  }, []);

  const load = useCallback(
    async (status: QueueTab = tab) => {
      setLoading(true);
      setError("");
      try {
        const [agenciesRes, queueRes, auditRes] = await Promise.all([
          fetch("/api/super-admin/agencies", { cache: "no-store" }),
          status === "AUDIT"
            ? Promise.resolve(null)
            : fetch(`/api/admin/payments/reconciliation?status=${status}`, {
                cache: "no-store",
              }),
          fetch("/api/admin/payments/reconciliation/audit?limit=25", { cache: "no-store" }),
        ]);
        const agenciesJson = await agenciesRes.json().catch(() => ({}));
        if (!agenciesRes.ok) throw new Error(agenciesJson.error || "Could not load agencies.");
        const list = (agenciesJson.agencies ?? []) as Array<AgencyOption & { isPlatformOwner: boolean }>;
        const partners = list.filter((agency) => !agency.isPlatformOwner);
        setAgencies(partners);
        setAgencyId((current) => current || partners[0]?.id || "");

        if (queueRes) {
          const queueJson = await queueRes.json().catch(() => ({}));
          if (!queueRes.ok) throw new Error(queueJson.error || "Could not load the reconciliation queue.");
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
        }
        const auditJson = await auditRes.json().catch(() => ({}));
        if (auditRes.ok) setAuditEntries(auditJson.entries ?? []);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load platform billing.");
      } finally {
        setLoading(false);
      }
    },
    [tab]
  );

  const initialLoadDone = useRef(false);
  useEffect(() => {
    if (initialLoadDone.current) return;
    initialLoadDone.current = true;
    void load("UNMATCHED");
  }, [load]);

  const switchTab = (next: QueueTab) => {
    setTab(next);
    void load(next);
  };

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

  const act = async (
    row: ReconciliationTransaction,
    action: "match" | "ignore" | "unmatch"
  ) => {
    const invoiceId = choices[row.id] ?? "";
    if (action === "match" && !invoiceId) {
      setError("Choose the invoice this receipt settles first.");
      return;
    }
    const body: Record<string, string> =
      action === "unmatch"
        ? { action, auditReason: (reasons[row.id] ?? "").trim() }
        : {
            action,
            reconciliationNote: (notes[row.id] ?? "").trim(),
            ...(action === "match" ? { invoiceId } : {}),
          };
    const text = action === "unmatch" ? body.auditReason : body.reconciliationNote;
    if (!text || text.length < 8) {
      setError(
        action === "unmatch"
          ? "Enter an unmatch / reversal audit reason of at least 8 characters."
          : "Enter a reconciliation note of at least 8 characters (matched_by and matched_at are stamped automatically)."
      );
      return;
    }
    setBusyKey(`${row.id}:${action}`);
    setError("");
    try {
      const res = await fetch(`/api/admin/payments/reconciliation/${row.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Reconciliation action failed.");
      flash(json.message || "Done.");
      setQueue((current) => current.filter((item) => item.id !== row.id));
      setUnmatchedCount((count) => Math.max(0, count + (action === "unmatch" ? 1 : -1)));
      setMatchedCount((count) => Math.max(0, count + (action === "match" ? 1 : action === "unmatch" ? -1 : 0)));
      void load(tab);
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
                9597373 (Beavon Atambo).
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
              <option value="boost">Boost (grants listing boosts)</option>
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
            9597373 (Beavon Atambo) or manually with the payment reference. Custom invoices can
            grant features with <code>feature:extra_caretaker_seats:2</code> in the notes.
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
              onClick={() => void load(tab)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[10px] font-bold text-slate-600"
            >
              {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
              Refresh
            </button>
          </div>

          <div className="flex flex-wrap gap-1 border-b border-slate-100 bg-slate-50 px-4 py-2">
            {(["UNMATCHED", "MATCHED", "IGNORED", "AUDIT"] as QueueTab[]).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => switchTab(option)}
                className={`rounded-lg px-2.5 py-1 text-[10px] font-bold transition ${
                  tab === option
                    ? "bg-forest text-white"
                    : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                }`}
              >
                {option === "AUDIT" ? "Audit trail" : option.charAt(0) + option.slice(1).toLowerCase()}
              </button>
            ))}
          </div>

          {error && (
            <p className="flex items-start gap-2 border-b border-red-100 bg-red-50 px-4 py-2 text-[11px] text-red-700">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
            </p>
          )}

          {tab === "AUDIT" ? (
            auditEntries.length === 0 ? (
              <p className="flex items-center gap-2 px-4 py-6 text-[11px] text-slate-500">
                <ShieldCheck className="h-4 w-4 text-emerald-600" /> No reconciliation actions logged
                yet.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {auditEntries.map((entry) => (
                  <li key={entry.id} className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] font-extrabold text-slate-900">
                        <span
                          className={`mr-1.5 rounded-full px-2 py-0.5 text-[9px] font-bold ${
                            entry.action === "UNMATCH"
                              ? "bg-rose-100 text-rose-800"
                              : entry.action === "MATCH"
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {entry.action}
                        </span>
                        {entry.mpesaReceiptNumber} · {formatKES(entry.amount)}
                      </p>
                      <p className="text-[10px] text-slate-400">
                        {entry.matchedBy || "System"} · {entry.matchedAt.slice(0, 16).replace("T", " ")}
                      </p>
                    </div>
                    <p className="mt-0.5 text-[10.5px] text-slate-600">
                      {entry.previousMatchStatus} → {entry.newMatchStatus}
                      {entry.auditReason ? ` · Reason: ${entry.auditReason}` : ""}
                      {entry.reconciliationNote ? ` · Note: ${entry.reconciliationNote}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            )
          ) : loading && queue.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-6 text-[11px] text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
            </p>
          ) : queue.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-6 text-[11px] text-slate-500">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Nothing in {tab.toLowerCase()} — every Till 9597373 receipt is accounted for.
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
                  {row.matchedBy && (
                    <p className="mt-0.5 text-[10px] text-slate-400">
                      Matched by {row.matchedBy}
                      {row.matchedAt ? ` at ${row.matchedAt.slice(0, 16).replace("T", " ")}` : ""}
                      {row.reconciliationNote ? ` · ${row.reconciliationNote}` : ""}
                    </p>
                  )}
                  {row.reversalReason && (
                    <p className="mt-0.5 text-[10px] text-rose-700">
                      Reversal reason: {row.reversalReason}
                    </p>
                  )}

                  {row.matchStatus === "UNMATCHED" && (
                    <div className="mt-2 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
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
                      </div>
                      <input
                        value={notes[row.id] ?? ""}
                        onChange={(event) =>
                          setNotes((current) => ({ ...current, [row.id]: event.target.value }))
                        }
                        placeholder="Reconciliation note (required, ≥ 8 chars)…"
                        className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] focus:border-emerald-600 focus:outline-none"
                      />
                      <div className="flex flex-wrap items-center gap-1.5">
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
                          Ignore (with note)
                        </button>
                        <span className="text-[9.5px] text-slate-400">
                          matched_by / matched_at stamped from session &amp; server; immutable audit
                          entry written.
                        </span>
                      </div>
                    </div>
                  )}

                  {row.matchStatus === "MATCHED" && (
                    <div className="mt-2 space-y-1.5">
                      <input
                        value={reasons[row.id] ?? ""}
                        onChange={(event) =>
                          setReasons((current) => ({ ...current, [row.id]: event.target.value }))
                        }
                        placeholder="Unmatch / reversal audit reason (required, ≥ 8 chars)…"
                        className="w-full rounded-lg border border-rose-200 px-2 py-1.5 text-[11px] focus:border-rose-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void act(row, "unmatch")}
                        disabled={busyKey.startsWith(row.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-bold text-rose-800 disabled:opacity-50"
                      >
                        {busyKey === `${row.id}:unmatch` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" />
                        )}
                        Unmatch / reverse
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}
