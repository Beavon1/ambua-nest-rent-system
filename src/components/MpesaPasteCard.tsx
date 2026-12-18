"use client";

import React, { useMemo, useState } from "react";
import {
  Smartphone,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock,
  Sparkles,
} from "lucide-react";
import type {
  MpesaSubmissionItem,
  TenantLedgerItem,
} from "@/lib/types";
import { formatKES, formatShortDate } from "@/lib/format";

interface MpesaPasteCardProps {
  role: "admin" | "caretaker";
  tenants: TenantLedgerItem[];
  submissions: MpesaSubmissionItem[];
  billingPeriod: string;
  currency?: string;
  onRefresh: () => Promise<void>;
  onDirectPosted?: (paymentId: string) => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

function quickParsePreview(raw: string) {
  const text = raw.trim().replace(/\s+/g, " ");
  const codeMatch =
    text.match(/\b([A-Z0-9]{8,12})\s+Confirmed\b/i) ??
    text.match(/\b([A-Z]{2,4}[A-Z0-9]{5,9})\b/);
  const code = codeMatch && /\d/.test(codeMatch[1]) ? codeMatch[1].toUpperCase() : "";
  const amtMatch = text.match(
    /(?:Kshs?|KES)\.?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/i
  );
  const amount = amtMatch ? Number(amtMatch[1].replace(/,/g, "")) || 0 : 0;
  return { code, amount };
}

export function MpesaPasteCard({
  role,
  tenants,
  submissions,
  billingPeriod,
  currency = "KES",
  onRefresh,
  onDirectPosted,
  onToast,
}: MpesaPasteCardProps) {
  const [pickedTenantId, setTenantId] = useState(tenants[0]?.id ?? "");
  const tenantId = tenants.some((t) => t.id === pickedTenantId)
    ? pickedTenantId
    : tenants[0]?.id ?? "";
  const [rawMessage, setRawMessage] = useState("");
  const [overrideAmount, setOverrideAmount] = useState("");
  const [overrideCode, setOverrideCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const preview = useMemo(() => quickParsePreview(rawMessage), [rawMessage]);
  const pendingSubs = useMemo(
    () => submissions.filter((s) => s.status === "pending_approval"),
    [submissions]
  );

  const handlePasteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!tenantId) {
      setError("Please select the tenant unit for this M-Pesa message.");
      return;
    }
    if (!rawMessage.trim()) {
      setError("Please paste the full M-Pesa confirmation SMS.");
      return;
    }

    setSubmitting(true);
    try {
      const selectedTen = tenants.find((t) => t.id === tenantId);
      const res = await fetch("/api/mpesa", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-ambua-role": role,
          ...(role === "caretaker" && selectedTen?.caretakerName
            ? { "x-ambua-caretaker": selectedTen.caretakerName }
            : {}),
        },
        body: JSON.stringify({
          tenantId,
          rawMessage: rawMessage.trim(),
          submittedByRole: role,
          submittedByName:
            role === "caretaker"
              ? selectedTen?.caretakerName || "Caretaker"
              : "Admin / Agent",
          overrideAmount: overrideAmount ? Number(overrideAmount) : undefined,
          overrideCode: overrideCode.trim() || undefined,
          billingPeriod,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || "Could not process M-Pesa message.");
        onToast("error", json.error || "Duplicate or invalid M-Pesa message.");
        return;
      }

      setRawMessage("");
      setOverrideAmount("");
      setOverrideCode("");

      if (json.mode === "direct_posted") {
        onToast(
          "success",
          `M-Pesa ${json.payment?.mpesaCode} posted cleanly (strict dedup passed) — Receipt generated!`
        );
        if (onDirectPosted && json.payment?.id) {
          await onDirectPosted(json.payment.id);
        } else {
          await onRefresh();
        }
      } else {
        onToast(
          "success",
          `M-Pesa ${json.submission?.mpesaCode} routed to Admin Approval queue! Duplicate-checked.`
        );
        await onRefresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Submission error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdminReview = async (
    subId: string,
    action: "approve" | "reject"
  ) => {
    setReviewingId(subId);
    try {
      const res = await fetch(`/api/mpesa/${encodeURIComponent(subId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reviewedBy: "Admin / Agent" }),
      });
      const json = await res.json();
      if (!res.ok) {
        onToast("error", json.error || "Could not review submission.");
        return;
      }
      if (action === "approve") {
        onToast(
          "success",
          "Caretaker M-Pesa submission approved & posted to ledger!"
        );
        if (onDirectPosted && json.payment?.id) {
          await onDirectPosted(json.payment.id);
        } else {
          await onRefresh();
        }
      } else {
        onToast("info", "M-Pesa submission rejected & caretaker notified.");
        await onRefresh();
      }
    } finally {
      setReviewingId(null);
    }
  };

  const handleFillSample = () => {
    const t = tenants.find((item) => item.id === tenantId) ?? tenants[0];
    const randSuffix = Math.random().toString(36).slice(2, 6).toUpperCase();
    setRawMessage(
      `TD58${randSuffix}PQ Confirmed. Ksh${(t?.monthlyRent || 7500).toLocaleString()}.00 received from ${(t?.fullName || "TENANT NAME").toUpperCase()} ${t?.phone || "0714228901"} on ${new Date().getDate()}/${new Date().getMonth() + 1}/${String(new Date().getFullYear()).slice(-2)} at 10:25 AM. New M-PESA balance is Ksh54,200.00.`
    );
  };

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-emerald-200/90 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#064E3B] text-white">
              <Smartphone className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-extrabold text-slate-900">
                  Paste M-Pesa Confirmation SMS
                </h3>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800 ring-1 ring-emerald-200">
                  <ShieldCheck className="h-3 w-3" />
                  Strict Deduplication
                </span>
              </div>
              <p className="text-xs text-slate-500">
                {role === "caretaker"
                  ? "Caretaker pastes are automatically checked for duplicates and routed to Admin Approval before posting."
                  : "Auto-extracts M-Pesa code & amount, blocks duplicate codes/SMS hashes, and posts straight to the ledger."}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleFillSample}
            className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
          >
            <Sparkles className="h-3 w-3" />
            Insert Sample SMS
          </button>
        </div>

        <form onSubmit={handlePasteSubmit} className="mt-4 space-y-3.5">
          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Tenant & Room (Natural Order)
              </label>
              <select
                value={tenantId}
                onChange={(e) => setTenantId(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
                required
              >
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    [{t.plotName}] {t.unitNumber} — {t.fullName} (Bal:{" "}
                    {formatKES(Math.max(0, t.balanceForPeriod), currency)})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col justify-end">
              {(preview.code || preview.amount > 0) && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-[11px]">
                  <span className="font-bold text-emerald-900">Detected:</span>{" "}
                  <span className="font-numeric font-extrabold">
                    {preview.code || "—"}
                  </span>{" "}
                  ·{" "}
                  <span className="font-numeric font-extrabold text-emerald-800">
                    {preview.amount > 0
                      ? formatKES(preview.amount, currency)
                      : "—"}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Paste Full M-Pesa SMS Text
            </label>
            <textarea
              rows={3}
              value={rawMessage}
              onChange={(e) => setRawMessage(e.target.value)}
              placeholder="e.g. TD49K8M2PQ Confirmed. Ksh8,500.00 received from GRACE WANJIKU 0714228901 on 4/4/26 at 10:15 AM..."
              className="w-full rounded-xl border border-slate-300 bg-slate-50/60 p-3 text-xs text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none"
              required
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">
                Override Code (Optional)
              </label>
              <input
                type="text"
                value={overrideCode}
                onChange={(e) => setOverrideCode(e.target.value.toUpperCase())}
                placeholder={preview.code || "Auto-detected"}
                className="font-numeric w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold uppercase"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">
                Override Amount (Optional)
              </label>
              <input
                type="number"
                value={overrideAmount}
                onChange={(e) => setOverrideAmount(e.target.value)}
                placeholder={preview.amount ? String(preview.amount) : "Auto"}
                className="font-numeric w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold"
              />
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#064E3B] px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-[#047857] disabled:opacity-60"
              >
                <CheckCircle2 className="h-4 w-4" />
                {submitting
                  ? "Checking & Saving…"
                  : role === "caretaker"
                  ? "Submit to Admin Approval"
                  : "Verify & Post to Ledger"}
              </button>
            </div>
          </div>
        </form>
      </div>

      {/* Caretaker Submissions Approval Queue (Visible to Admin with Approve/Reject, and to Caretaker as Status Tracker) */}
      {(pendingSubs.length > 0 || submissions.length > 0) && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Clock className="h-4 w-4 text-amber-600" />
              {role === "admin"
                ? `Caretaker M-Pesa Approval Queue (${pendingSubs.length} pending)`
                : `My M-Pesa Submissions (${submissions.length})`}
            </h3>
          </div>

          <div className="divide-y divide-slate-100">
            {submissions.slice(0, 12).map((sub) => (
              <div
                key={sub.id}
                className="flex flex-col justify-between gap-3 p-4 text-xs sm:flex-row sm:items-center"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-numeric rounded bg-emerald-50 px-2 py-0.5 font-extrabold text-emerald-900">
                      {sub.mpesaCode}
                    </span>
                    <span className="font-numeric font-extrabold text-slate-900">
                      {formatKES(sub.parsedAmount, currency)}
                    </span>
                    <span className="font-semibold text-slate-700">
                      {sub.tenantName} ({sub.plotName} · {sub.unitNumber})
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                        sub.status === "approved"
                          ? "bg-emerald-100 text-emerald-900"
                          : sub.status === "rejected"
                          ? "bg-red-100 text-red-700"
                          : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {sub.status.replace("_", " ")}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-[11px] text-slate-500">
                    {sub.rawMessage}
                  </p>
                  <p className="text-[10px] text-slate-400">
                    Submitted by {sub.submittedByName} ({sub.submittedByRole}) ·{" "}
                    {formatShortDate(sub.createdAt)}
                  </p>
                </div>

                {role === "admin" && sub.status === "pending_approval" && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={reviewingId === sub.id}
                      onClick={() => void handleAdminReview(sub.id, "approve")}
                      className="inline-flex items-center gap-1 rounded-xl bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Approve & Post
                    </button>
                    <button
                      type="button"
                      disabled={reviewingId === sub.id}
                      onClick={() => void handleAdminReview(sub.id, "reject")}
                      className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
