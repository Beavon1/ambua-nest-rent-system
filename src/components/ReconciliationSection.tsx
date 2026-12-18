"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  ShieldAlert,
  X,
} from "lucide-react";
import { formatKES, formatPeriodLabel } from "@/lib/format";
import { formatKenyanPhone } from "@/lib/phone";

interface ReviewSuggestion {
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  plotId: string;
  plotName: string;
  phone: string;
}

interface ReviewItem {
  id: string;
  source: string;
  mpesaReceiptNumber: string;
  amount: number;
  senderPhone: string;
  senderName: string;
  accountReference: string;
  billingPeriod: string;
  status: string;
  matchStrategy: string;
  matchConfidence: number;
  reasons: string[];
  tenantId: string;
  plotId: string;
  plotName: string;
  paymentId: string;
  reviewedBy: string;
  reviewedAt: string;
  reviewNote: string;
  rawMessage: string;
  createdAt: string;
  suggestions: ReviewSuggestion[];
}

interface TenantOption {
  id: string;
  fullName: string;
  unitNumber: string;
  plotName: string;
}

type Filter = "needs_review" | "pending_verification" | "matched" | "rejected";

const FILTER_LABEL: Record<Filter, string> = {
  needs_review: "Needs review",
  pending_verification: "Caretaker proofs",
  matched: "Matched",
  rejected: "Dismissed",
};

export default function ReconciliationSection({
  tenants,
  onToast,
  onChanged,
}: {
  tenants: TenantOption[];
  onToast: (type: "success" | "error" | "info", message: string) => void;
  onChanged?: () => void;
}) {
  const [filter, setFilter] = useState<Filter>("needs_review");
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [counts, setCounts] = useState({ needsReview: 0, pendingVerification: 0 });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [selections, setSelections] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = useCallback(
    async (nextFilter: Filter) => {
      try {
        const response = await fetch(`/api/mpesa/review?status=${nextFilter}&limit=100`, {
          cache: "no-store",
        });
        if (response.status === 401 || response.status === 403) {
          onToast("error", "Only agency admins can review M-Pesa confirmations.");
          setItems([]);
          return;
        }
        if (!response.ok) throw new Error("Failed to load queue");
        const data = (await response.json()) as {
          items: ReviewItem[];
          counts: { needsReview: number; pendingVerification: number };
        };
        setItems(data.items ?? []);
        setCounts(data.counts ?? { needsReview: 0, pendingVerification: 0 });
      } catch {
        onToast("error", "Could not load the M-Pesa review queue.");
      } finally {
        setLoading(false);
      }
    },
    [onToast]
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void load(filter);
    }, 0);
    return () => clearTimeout(timer);
  }, [filter, load]);

  async function resolve(item: ReviewItem, action: "assign" | "dismiss") {
    const tenantId = selections[item.id];
    if (action === "assign" && !tenantId) {
      onToast("error", "Pick the tenant this payment belongs to first.");
      return;
    }
    setBusyId(item.id);
    try {
      const response = await fetch(`/api/mpesa/review/${item.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          tenantId: action === "assign" ? tenantId : undefined,
          note: notes[item.id] ?? "",
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        onToast("error", data.error || "Could not resolve this entry.");
        return;
      }
      onToast(
        "success",
        action === "assign"
          ? `Posted ${formatKES(item.amount)} to the ledger and sent the receipt.`
          : "Entry dismissed — no ledger change was made."
      );
      setItems((prev) => prev.filter((row) => row.id !== item.id));
      onChanged?.();
    } catch {
      onToast("error", "Network error while resolving the entry.");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="rounded-xl bg-amber-100 p-2 text-amber-700">
              <ShieldAlert className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                M-Pesa reconciliation
              </h2>
              <p className="mt-0.5 max-w-2xl text-xs text-slate-500">
                Every callback and pasted confirmation lands here exactly once.
                Only unambiguous matches (unit reference + matching sender phone)
                are auto-posted — everything else waits for your decision.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/* Deliberate plain anchor: this is a CSV download from a route
                handler, not a page navigation, so next/link must not prefetch it. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a
              href="/api/export/mpesa-ingestion"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> Export CSV
            </a>
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                void load(filter);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          {(Object.keys(FILTER_LABEL) as Filter[]).map((key) => {
            const badge =
              key === "needs_review"
                ? counts.needsReview
                : key === "pending_verification"
                ? counts.pendingVerification
                : 0;
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setLoading(true);
                  setFilter(key);
                }}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition ${
                  active
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                {FILTER_LABEL[key]}
                {badge > 0 && (
                  <span
                    className={`rounded-full px-1.5 text-[10px] ${
                      active ? "bg-white/20" : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading confirmations…
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
          <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-500" />
          <p className="mt-2 text-sm font-semibold text-slate-700">
            Nothing in this queue
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {filter === "needs_review"
              ? "Every recent M-Pesa confirmation matched a unit cleanly."
              : "No records with this status yet."}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const busy = busyId === item.id;
            const resolved = item.status === "matched" || item.status === "rejected";
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-extrabold text-slate-900">
                        {formatKES(item.amount)}
                      </span>
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                        {item.mpesaReceiptNumber || "no receipt"}
                      </span>
                      <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                        {item.source}
                      </span>
                      {item.billingPeriod && (
                        <span className="text-[11px] text-slate-500">
                          {formatPeriodLabel(item.billingPeriod)}
                        </span>
                      )}
                      {resolved && (
                        <span className="rounded-md bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                          {item.status}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">
                      {item.senderName || "Unknown sender"}
                      {item.senderPhone
                        ? ` · ${formatKenyanPhone(item.senderPhone)}`
                        : " · no phone"}
                      {item.accountReference ? ` · ref ${item.accountReference}` : ""}
                      {` · received ${new Date(item.createdAt).toLocaleString("en-KE")}`}
                    </p>
                  </div>
                  <span className="rounded-md bg-amber-50 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-amber-800">
                    {item.matchStrategy === "none" ? "unmatched" : item.matchStrategy}
                    {item.matchConfidence ? ` · ${item.matchConfidence}%` : ""}
                  </span>
                </div>

                {item.reasons.length > 0 && (
                  <ul className="mt-2 space-y-1 rounded-xl bg-amber-50/70 p-2.5 text-[11px] text-amber-900">
                    {item.reasons.map((reason, index) => (
                      <li key={index} className="flex gap-1.5">
                        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                        <span>{reason}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {item.suggestions.length > 0 && !resolved && (
                  <p className="mt-2 text-[11px] text-slate-500">
                    Likely unit:{" "}
                    {item.suggestions
                      .slice(0, 3)
                      .map((s) => `${s.tenantName} (${s.plotName} ${s.unitNumber})`)
                      .join(" · ")}
                  </p>
                )}

                {!resolved && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <select
                      value={selections[item.id] ?? ""}
                      onChange={(e) =>
                        setSelections((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      className="min-w-[220px] flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      aria-label={`Assign ${item.mpesaReceiptNumber || "confirmation"} to a tenant`}
                    >
                      <option value="">Select tenant / unit…</option>
                      {tenants.map((tenant) => (
                        <option key={tenant.id} value={tenant.id}>
                          {tenant.plotName} · Unit {tenant.unitNumber} — {tenant.fullName}
                        </option>
                      ))}
                    </select>
                    <input
                      value={notes[item.id] ?? ""}
                      onChange={(e) =>
                        setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      placeholder="Note (optional)"
                      className="min-w-[160px] flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void resolve(item, "assign")}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {busy ? "Posting…" : "Post to ledger"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void resolve(item, "dismiss")}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" /> Dismiss
                    </button>
                  </div>
                )}

                {resolved && (
                  <p className="mt-2 text-[11px] text-slate-500">
                    {item.reviewedBy ? `Reviewed by ${item.reviewedBy}` : "Resolved"}
                    {item.reviewedAt
                      ? ` · ${new Date(item.reviewedAt).toLocaleString("en-KE")}`
                      : ""}
                    {item.reviewNote ? ` · ${item.reviewNote}` : ""}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
