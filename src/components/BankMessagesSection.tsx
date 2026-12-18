"use client";

import React, { useState } from "react";
import {
  Landmark,
  CheckCircle2,
  AlertTriangle,
  HelpCircle,
  Bell,
  Sparkles,
  Trash2,
  Send,
} from "lucide-react";
import type {
  Agency,
  BankMessageItem,
  PlotSummary,
} from "@/lib/types";
import { formatKES, formatShortDate } from "@/lib/format";

interface BankMessagesSectionProps {
  agency: Agency;
  plots: PlotSummary[];
  bankMessages: BankMessageItem[];
  billingPeriod: string;
  landlordNameDefault?: string;
  canDelete?: boolean;
  onRefresh: () => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

export function BankMessagesSection({
  agency,
  plots,
  bankMessages,
  billingPeriod,
  landlordNameDefault = "Benedict Nyatangi",
  canDelete = false,
  onRefresh,
  onToast,
}: BankMessagesSectionProps) {
  const [plotId, setPlotId] = useState<string>("");
  const [landlordName, setLandlordName] = useState(landlordNameDefault);
  const [rawMessage, setRawMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!rawMessage.trim()) {
      setError("Please paste the bank SMS or credit alert message.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/bank-messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-ambua-role": canDelete ? "admin" : "landlord",
          "x-ambua-agency-id": agency.id,
          ...(!canDelete
            ? { "x-ambua-landlord": landlordName.trim() || landlordNameDefault }
            : {}),
        },
        body: JSON.stringify({
          agencyId: agency.id,
          plotId,
          landlordName: landlordName.trim() || landlordNameDefault,
          billingPeriod,
          rawMessage: rawMessage.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || "Could not verify bank message.");
        onToast("error", json.error || "Bank alert error");
        return;
      }

      setRawMessage("");
      const status = json.bankMessage?.matchStatus;
      onToast(
        status === "verified_match" ? "success" : "info",
        status === "verified_match"
          ? "Verified True Match found! Both Caretaker and Agent have been notified."
          : "Bank alert cross-checked & logged. Both Caretaker and Agent notified."
      );
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cross-check failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm("Remove this bank verification message?")) return;
    const res = await fetch(`/api/bank-messages/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      onToast("success", "Bank message deleted.");
      await onRefresh();
    }
  };

  const insertSampleAlert = () => {
    setRawMessage(
      `Equity Bank Alert: Confirmed. KES 8,500.00 credited to Benedict Nyatangi A/C 0140291822 Ref TD42K9M1PQ from GRACE WANJIKU on 03/04/2026. Available Bal: KES 148,500.00.`
    );
  };

  const verifiedCount = bankMessages.filter(
    (b) => b.matchStatus === "verified_match"
  ).length;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="rounded-2xl border border-emerald-900/15 bg-gradient-to-r from-[#064E3B] via-[#065F46] to-[#047857] p-5 text-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase">
              <Landmark className="h-3.5 w-3.5 text-amber-300" />
              Landlord Bank Alert Verification
            </span>
            <h2 className="mt-2 text-xl font-extrabold tracking-tight">
              Landlord Bank Messages & Cross-Check Engine
            </h2>
            <p className="mt-0.5 text-xs text-emerald-100/90">
              Paste bank SMS alerts (Equity, KCB, Co-op, NCBA, Absa, M-Pesa
              Paybill). Automatically cross-checks against recorded rent
              payments and notifies <strong>both Caretaker & Agent</strong>.
            </p>
          </div>
          <div className="rounded-xl bg-white/15 px-4 py-2.5 text-center backdrop-blur-xs">
            <p className="text-[10px] font-bold text-emerald-200 uppercase">
              Verified True Matches
            </p>
            <p className="font-numeric text-xl font-extrabold">
              {verifiedCount} / {bankMessages.length}
            </p>
          </div>
        </div>
      </div>

      {/* Paste Bank Message Form */}
      <form
        onSubmit={handleSubmit}
        className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900">
            Paste Bank Credit SMS / Alert for Automatic Cross-Check
          </h3>
          <button
            type="button"
            onClick={insertSampleAlert}
            className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
          >
            <Sparkles className="h-3 w-3" />
            Insert Sample Bank Alert
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Landlord Name
            </label>
            <input
              type="text"
              value={landlordName}
              onChange={(e) => setLandlordName(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-semibold text-slate-900"
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Target Plot (Optional — auto-matches across all plots if blank)
            </label>
            <select
              value={plotId}
              onChange={(e) => setPlotId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-900"
            >
              <option value="">All Plots (Auto-Detect Match)</option>
              {plots.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-700">
            Bank SMS / Credit Notification Message
          </label>
          <textarea
            rows={3}
            value={rawMessage}
            onChange={(e) => setRawMessage(e.target.value)}
            placeholder="Paste bank credit alert here, e.g. Equity Bank: Confirmed KES 8,500.00 credited Ref TD42K9M1PQ..."
            className="w-full rounded-xl border border-slate-300 bg-slate-50/60 p-3 text-xs text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none"
            required
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-800">
            <Bell className="h-3.5 w-3.5" />
            Automatically sends & logs verification alerts to both{" "}
            <strong>Caretaker</strong> and <strong>Agent</strong>.
          </p>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-5 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-[#047857] disabled:opacity-60"
          >
            <Send className="h-3.5 w-3.5" />
            {submitting
              ? "Cross-Checking Ledger…"
              : "Cross-Check & Notify Caretaker + Agent"}
          </button>
        </div>
      </form>

      {/* Bank Messages History & Match Results */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h3 className="text-sm font-bold text-slate-900">
            Bank Verification Log ({bankMessages.length})
          </h3>
        </div>

        {bankMessages.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-400">
            No bank messages posted yet. Paste a bank alert above to cross-check
            against recorded rent payments.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {bankMessages.map((msg) => (
              <div
                key={msg.id}
                className="flex flex-col justify-between gap-3 p-4 text-xs sm:flex-row sm:items-start sm:px-5"
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 font-bold text-slate-800">
                      {msg.bankName || "Bank"}
                    </span>
                    <span className="font-numeric font-extrabold text-slate-900">
                      {formatKES(msg.extractedAmount, agency.currency)}
                    </span>
                    {msg.extractedRef && (
                      <span className="font-numeric rounded bg-emerald-50 px-2 py-0.5 font-bold text-emerald-900">
                        Ref: {msg.extractedRef}
                      </span>
                    )}

                    {msg.matchStatus === "verified_match" ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-extrabold text-emerald-900 uppercase">
                        <CheckCircle2 className="h-3 w-3" />
                        Verified True Match
                      </span>
                    ) : msg.matchStatus === "partial_match" ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-extrabold text-amber-900 uppercase">
                        <AlertTriangle className="h-3 w-3" />
                        Partial Match
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2.5 py-0.5 text-[10px] font-extrabold text-red-700 uppercase">
                        <HelpCircle className="h-3 w-3" />
                        Unmatched
                      </span>
                    )}
                  </div>

                  <p className="font-semibold text-emerald-900">
                    {msg.matchedSummary}
                  </p>
                  <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                    &ldquo;{msg.rawMessage}&rdquo;
                  </p>

                  <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                    <span>
                      Landlord: <strong>{msg.landlordName}</strong>
                    </span>
                    <span>·</span>
                    <span>{formatShortDate(msg.createdAt)}</span>
                    {msg.caretakerNotified && (
                      <span className="rounded bg-emerald-50 px-2 py-0.5 font-bold text-emerald-800">
                        ✓ Caretaker Notified
                      </span>
                    )}
                    {msg.agentNotified && (
                      <span className="rounded bg-emerald-50 px-2 py-0.5 font-bold text-emerald-800">
                        ✓ Agent Notified
                      </span>
                    )}
                  </div>
                </div>

                {canDelete && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(msg.id)}
                    className="self-end rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 sm:self-start"
                    aria-label="Delete bank alert"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
