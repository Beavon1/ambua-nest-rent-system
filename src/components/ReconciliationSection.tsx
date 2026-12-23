"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import { formatKES, formatPeriodLabel, formatShortDate } from "@/lib/format";
import {
  ALLOCATION_CATEGORIES,
  roundMoney,
  validateAllocations,
  type AllocationCategory,
} from "@/lib/payment-allocation";
import type { PayerAliasView } from "@/lib/payer-aliases";
import { formatKenyanPhone } from "@/lib/phone";
import {
  Field,
  Pill,
  api,
  card,
  errorText,
  field,
  primaryButton,
  quietButton,
  type PillTone,
} from "./ui-kit";

interface Suggestion {
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  plotName: string;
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
  reasons: string[];
  reviewedBy: string;
  reviewedAt: string;
  reviewNote: string;
  createdAt: string;
  suggestions: Suggestion[];
  canRemember: boolean;
}

interface TenantOption {
  id: string;
  fullName: string;
  unitNumber: string;
  plotName: string;
  status?: string;
}

interface SplitLine {
  key: number;
  tenantId: string;
  category: AllocationCategory;
  amount: string;
  billingPeriod: string;
}

type View = "needs_review" | "refund_flagged" | "pending_verification" | "matched" | "rejected" | "payers";

const VIEWS: Array<{ id: View; label: string; empty: string }> = [
  { id: "needs_review", label: "Unmatched", empty: "Every payment has a unit. Nothing is waiting." },
  { id: "refund_flagged", label: "To refund", empty: "No payment is marked for refund." },
  { id: "pending_verification", label: "Caretaker proofs", empty: "No caretaker proofs are waiting." },
  { id: "matched", label: "Matched", empty: "No matched payments yet." },
  { id: "rejected", label: "Dismissed", empty: "No dismissed payments." },
  { id: "payers", label: "Remembered payers", empty: "Tick “Remember this payer” when you match a payment." },
];

const STATUS: Record<string, { label: string; tone: PillTone }> = {
  needs_review: { label: "Unmatched", tone: "warn" },
  pending_verification: { label: "Awaiting approval", tone: "warn" },
  refund_flagged: { label: "To refund", tone: "bad" },
  matched: { label: "Matched", tone: "good" },
  rejected: { label: "Dismissed", tone: "neutral" },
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
  const [view, setView] = useState<View>("needs_review");
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [payers, setPayers] = useState<PayerAliasView[]>([]);
  const [counts, setCounts] = useState({ needsReview: 0, pendingVerification: 0, refundFlagged: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (view === "payers") {
        setPayers((await api<{ aliases: PayerAliasView[] }>("/api/mpesa/aliases")).aliases);
      } else {
        const data = await api<{ items: ReviewItem[]; counts: typeof counts }>(
          `/api/mpesa/review?status=${view}&limit=100`
        );
        setItems(data.items);
        setCounts(data.counts);
      }
      setError("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  const badge: Partial<Record<View, number>> = {
    needs_review: counts.needsReview,
    refund_flagged: counts.refundFlagged,
    pending_verification: counts.pendingVerification,
  };
  const occupied = tenants.filter((t) => t.status !== "vacant" && t.status !== "vacated");
  const empty = view === "payers" ? payers.length === 0 : items.length === 0;

  return (
    <section className="space-y-4" aria-label="Unmatched payments">
      <div className={card}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Unmatched and suspense payments</h2>
            <p className="max-w-2xl text-sm text-slate-600">
              A payment is posted on its own only when the unit and the payer are certain. The rest
              wait here for you.
            </p>
          </div>
          <div className="flex gap-2">
            {/* A CSV download from a route handler, not a page. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/api/export/mpesa-ingestion" className={quietButton}>
              Export CSV
            </a>
            <button type="button" className={quietButton} onClick={() => void load()} aria-label="Refresh">
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden />
            </button>
          </div>
        </div>
        <div className="no-scrollbar mt-3 flex gap-2 overflow-x-auto">
          {VIEWS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={view === item.id}
              onClick={() => setView(item.id)}
              className={`tap-target shrink-0 rounded-full border px-4 text-sm font-semibold ${
                view === item.id
                  ? "border-forest bg-forest text-white"
                  : "border-hairline-strong bg-white text-slate-700 hover:bg-group"
              }`}
            >
              {item.label}
              {badge[item.id] ? <span className="num ml-1.5">{badge[item.id]}</span> : null}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </p>
      ) : null}
      {!error && empty ? (
        <p className={`${card} py-10 text-center text-sm text-slate-600`}>
          {loading ? "Loading…" : VIEWS.find((item) => item.id === view)?.empty}
        </p>
      ) : null}

      {view === "payers"
        ? payers.map((payer) => (
            <div key={payer.id} className={`${card} flex flex-wrap items-center justify-between gap-3`}>
              <div className="text-sm">
                <p className="font-semibold text-slate-900">
                  {payer.payerLabel}
                  {payer.payerPhone ? (
                    <span className="num ml-2 font-normal text-slate-600">
                      {formatKenyanPhone(payer.payerPhone)}
                    </span>
                  ) : null}
                </p>
                <p className="text-slate-600">
                  Pays for {payer.plotName} Unit {payer.unitNumber}, {payer.tenantName}
                </p>
                <p className="text-xs text-slate-500">
                  Verified by {payer.verifiedByName}. Matched {payer.useCount}{" "}
                  {payer.useCount === 1 ? "payment" : "payments"} since.
                </p>
              </div>
              <button
                type="button"
                className={quietButton}
                onClick={async () => {
                  try {
                    await api(`/api/mpesa/aliases?id=${encodeURIComponent(payer.id)}`, {
                      method: "DELETE",
                    });
                    onToast("success", "This payer is no longer matched automatically.");
                    await load();
                  } catch (err) {
                    onToast("error", errorText(err));
                  }
                }}
              >
                Forget payer
              </button>
            </div>
          ))
        : items.map((item) => (
            <ReviewCard
              key={`${item.id}-${item.status}`}
              item={item}
              tenants={occupied}
              onDone={async (message) => {
                onToast("success", message);
                await load();
                onChanged?.();
              }}
            />
          ))}
    </section>
  );
}

function ReviewCard({
  item,
  tenants,
  onDone,
}: {
  item: ReviewItem;
  tenants: TenantOption[];
  onDone: (message: string) => Promise<void>;
}) {
  const [tenantId, setTenantId] = useState(
    item.suggestions.length === 1 ? item.suggestions[0].tenantId : ""
  );
  const [remember, setRemember] = useState(false);
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<SplitLine[] | null>(null);
  const [mode, setMode] = useState<"assign" | "refund" | "dismiss">("assign");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const open = item.status === "needs_review" || item.status === "refund_flagged";
  const status = STATUS[item.status] ?? STATUS.needs_review;
  const suggested = new Set(item.suggestions.map((s) => s.tenantId));
  const allocations = lines?.map((line) => ({
    tenantId: line.tenantId,
    category: line.category,
    amount: Number(line.amount) || 0,
    billingPeriod: line.billingPeriod,
  }));
  const left = roundMoney(
    item.amount - (allocations ?? []).reduce((sum, line) => sum + line.amount, 0)
  );

  const unitOptions = (
    <>
      <option value="">Choose unit</option>
      {[...tenants]
        .sort((a, b) => Number(suggested.has(b.id)) - Number(suggested.has(a.id)))
        .map((tenant) => (
          <option key={tenant.id} value={tenant.id}>
            {suggested.has(tenant.id) ? "Likely: " : ""}
            {tenant.plotName} · {tenant.unitNumber} · {tenant.fullName}
          </option>
        ))}
    </>
  );
  const addLine = (current: SplitLine[]) => [
    ...current,
    {
      key: Date.now(),
      tenantId: current[current.length - 1]?.tenantId ?? tenantId,
      category: "rent" as AllocationCategory,
      amount: "",
      billingPeriod: item.billingPeriod,
    },
  ];
  const patch = (key: number, change: Partial<SplitLine>) =>
    setLines((prev) => prev?.map((line) => (line.key === key ? { ...line, ...change } : line)) ?? null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (mode === "assign") {
      const invalid = allocations
        ? allocations.some((line) => !line.tenantId)
          ? "Choose a unit on every line."
          : validateAllocations(allocations, item.amount)
        : tenantId
          ? null
          : "Choose the unit this payment is for.";
      if (invalid) return setError(invalid);
    }
    setBusy(true);
    try {
      await api(`/api/mpesa/review/${encodeURIComponent(item.id)}`, {
        method: "POST",
        body: JSON.stringify({
          action: mode === "assign" ? "assign" : mode === "refund" ? "flag_refund" : "dismiss",
          ...(mode === "assign"
            ? allocations
              ? { allocations }
              : { tenantId }
            : {}),
          rememberPayer: mode === "assign" && remember,
          note,
        }),
      });
      await onDone(
        mode === "assign"
          ? `${formatKES(item.amount)} posted to the ledger.`
          : mode === "refund"
            ? "Marked for refund. It is not on the ledger."
            : item.status === "refund_flagged"
              ? "Refund recorded and closed."
              : "Payment dismissed. The ledger did not change."
      );
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <article className={card}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="num text-lg font-bold text-slate-900">{formatKES(item.amount)}</p>
          <p className="text-sm text-slate-700">
            {item.senderName || "Unknown sender"}
            {item.senderPhone ? <span className="num"> · {formatKenyanPhone(item.senderPhone)}</span> : null}
          </p>
          <p className="num text-xs text-slate-500">
            {item.mpesaReceiptNumber || "No M-Pesa code"} · {formatShortDate(item.createdAt)}
            {item.accountReference ? ` · account ${item.accountReference}` : ""} ·{" "}
            {formatPeriodLabel(item.billingPeriod)}
          </p>
        </div>
        <Pill tone={status.tone}>{status.label}</Pill>
      </div>
      {item.status === "needs_review" && item.reasons.length ? (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {item.reasons.join(" ")}
        </p>
      ) : null}
      {item.reviewNote ? (
        <p className="mt-2 text-sm text-slate-600">
          {item.reviewNote}
          {item.reviewedBy ? ` (${item.reviewedBy})` : ""}
        </p>
      ) : null}

      {open ? (
        <form onSubmit={submit} className="mt-3 space-y-3 border-t border-hairline pt-3">
          {mode === "assign" ? (
            <>
              {lines ? (
                <ul className="space-y-2">
                  {lines.map((line, index) => (
                    <li
                      key={line.key}
                      className="grid grid-cols-2 gap-2 rounded-xl border border-hairline p-3 lg:grid-cols-[2fr_1fr_1fr_1fr_auto]"
                    >
                      <div className="col-span-2 lg:col-span-1">
                        <Field label="Unit">
                          <select
                            className={field}
                            value={line.tenantId}
                            onChange={(e) => patch(line.key, { tenantId: e.target.value })}
                          >
                            {unitOptions}
                          </select>
                        </Field>
                      </div>
                      <Field label="For">
                        <select
                          className={field}
                          value={line.category}
                          onChange={(e) =>
                            patch(line.key, { category: e.target.value as AllocationCategory })
                          }
                        >
                          {ALLOCATION_CATEGORIES.map((category) => (
                            <option key={category.id} value={category.id}>
                              {category.label}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Amount (KES)">
                        <input
                          className={`${field} num`}
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          value={line.amount}
                          onChange={(e) => patch(line.key, { amount: e.target.value })}
                        />
                      </Field>
                      <Field label="Month">
                        <input
                          className={field}
                          type="month"
                          value={line.billingPeriod}
                          onChange={(e) => patch(line.key, { billingPeriod: e.target.value })}
                        />
                      </Field>
                      <button
                        type="button"
                        aria-label={`Remove line ${index + 1}`}
                        className={`${quietButton} self-end`}
                        disabled={lines.length <= 2}
                        onClick={() => setLines(lines.filter((entry) => entry.key !== line.key))}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </button>
                    </li>
                  ))}
                  <li className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className={quietButton}
                      disabled={lines.length >= 12}
                      onClick={() => setLines(addLine(lines))}
                    >
                      <Plus className="h-4 w-4" aria-hidden /> Add line
                    </button>
                    <button type="button" className={quietButton} onClick={() => setLines(null)}>
                      Do not split
                    </button>
                    <span
                      aria-live="polite"
                      className={`num ml-auto text-sm font-semibold ${left === 0 ? "text-emerald-800" : "text-rose-700"}`}
                    >
                      {left === 0
                        ? "Adds up to the payment"
                        : left > 0
                          ? `${formatKES(left)} left to place`
                          : `${formatKES(-left)} too much`}
                    </span>
                  </li>
                </ul>
              ) : (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-56 flex-1">
                    <Field label="Unit">
                      <select className={field} value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
                        {unitOptions}
                      </select>
                    </Field>
                  </div>
                  <button
                    type="button"
                    className={quietButton}
                    onClick={() =>
                      setLines(
                        [String(item.amount), ""].map((amount, index) => ({
                          key: index,
                          tenantId,
                          category: "rent" as AllocationCategory,
                          amount,
                          billingPeriod: item.billingPeriod,
                        }))
                      )
                    }
                  >
                    Split
                  </button>
                </div>
              )}
              {item.canRemember ? (
                <label className="flex items-start gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-5 w-5 accent-emerald-800"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                  />
                  <span>
                    Remember Payer Alias for This Unit
                    <span className="block text-xs text-slate-500">
                      Later payments from this sender will post to the unit on their own.
                    </span>
                  </span>
                </label>
              ) : null}
            </>
          ) : null}
          <Field
            label={
              mode === "refund"
                ? "Why should this money go back?"
                : mode === "dismiss"
                  ? item.status === "refund_flagged"
                    ? "M-Pesa code of the refund"
                    : "Why is this not a tenant payment?"
                  : "Note (optional)"
            }
          >
            <input
              className={field}
              value={note}
              maxLength={400}
              required={mode !== "assign"}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          {error ? (
            <p role="alert" className="text-sm font-medium text-rose-700">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button className={primaryButton} disabled={busy}>
              {busy
                ? "Saving…"
                : mode === "assign"
                  ? "Post to ledger"
                  : mode === "refund"
                    ? "Mark for refund"
                    : item.status === "refund_flagged"
                      ? "Close as refunded"
                      : "Dismiss payment"}
            </button>
            {mode === "assign" ? (
              <>
                {item.status !== "refund_flagged" ? (
                  <button type="button" className={quietButton} onClick={() => setMode("refund")}>
                    Flag for refund
                  </button>
                ) : null}
                <button type="button" className={quietButton} onClick={() => setMode("dismiss")}>
                  {item.status === "refund_flagged" ? "Refund sent, close" : "Dismiss"}
                </button>
              </>
            ) : (
              <button type="button" className={quietButton} onClick={() => setMode("assign")}>
                Cancel
              </button>
            )}
          </div>
        </form>
      ) : null}
    </article>
  );
}
