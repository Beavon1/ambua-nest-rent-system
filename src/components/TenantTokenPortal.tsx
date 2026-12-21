"use client";

import React, { useCallback, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Droplets,
  Home,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Wrench,
} from "lucide-react";
import type { PortalPayload } from "@/lib/portal-link-server";
import { formatKES, formatPlotName } from "@/lib/format";

interface TenantTokenPortalProps {
  token: string;
  initial: PortalPayload;
}

function statusPill(status: string): { label: string; className: string } {
  const s = (status || "").toLowerCase();
  if (s === "approved" || s === "final_approved") {
    return {
      label: s === "final_approved" ? "Final Approved" : "Verified",
      className: "bg-emerald-50 text-emerald-800 border-emerald-200",
    };
  }
  if (s === "agency_reviewed") {
    return {
      label: "Agency Reviewed",
      className: "bg-sky-50 text-sky-800 border-sky-200",
    };
  }
  if (s === "rejected" || s === "voided") {
    return {
      label: s === "voided" ? "Voided" : "Rejected",
      className: "bg-rose-50 text-rose-700 border-rose-200",
    };
  }
  return {
    label: "Pending Agency Verification",
    className: "bg-amber-50 text-amber-800 border-amber-200",
  };
}

export function TenantTokenPortal({ token, initial }: TenantTokenPortalProps) {
  const [data, setData] = useState<PortalPayload>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [rawSms, setRawSms] = useState("");
  const [overrideCode, setOverrideCode] = useState("");
  const [submittingPay, setSubmittingPay] = useState(false);

  const [ticketTitle, setTicketTitle] = useState("");
  const [ticketDesc, setTicketDesc] = useState("");
  const [ticketPriority, setTicketPriority] = useState<"low" | "medium" | "high">("medium");
  const [submittingTicket, setSubmittingTicket] = useState(false);

  const plot = data.plots[0];
  const tenancy = plot?.roster[0];
  const financials = plot?.financials;
  const pendingPayments = data.pendingPayments ?? [];

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch(`/api/portal/${encodeURIComponent(token)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as PortalPayload;
      setData(json);
    } finally {
      setRefreshing(false);
    }
  }, [token]);

  const submitMpesa = async (event: React.FormEvent) => {
    event.preventDefault();
    setBanner(null);
    if (rawSms.trim().length < 10) {
      setBanner({ type: "err", text: "Paste the full M-Pesa confirmation SMS." });
      return;
    }
    setSubmittingPay(true);
    try {
      const res = await fetch(
        `/api/portal/${encodeURIComponent(token)}/mpesa-paste`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rawMessage: rawSms.trim(),
            overrideCode: overrideCode.trim(),
          }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({
          type: "err",
          text: json.error || "Could not submit payment reference.",
        });
        return;
      }
      setRawSms("");
      setOverrideCode("");
      setBanner({
        type: "ok",
        text:
          json.message ||
          "Payment reference submitted for Pending Agency Verification.",
      });
      await refresh();
    } catch {
      setBanner({ type: "err", text: "Network error while submitting payment." });
    } finally {
      setSubmittingPay(false);
    }
  };

  const submitTicket = async (event: React.FormEvent) => {
    event.preventDefault();
    setBanner(null);
    if (ticketTitle.trim().length < 3) {
      setBanner({ type: "err", text: "Enter a short title for the issue." });
      return;
    }
    setSubmittingTicket(true);
    try {
      const res = await fetch(
        `/api/portal/${encodeURIComponent(token)}/maintenance`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: ticketTitle.trim(),
            description: ticketDesc.trim(),
            priority: ticketPriority,
          }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({
          type: "err",
          text: json.error || "Could not submit maintenance ticket.",
        });
        return;
      }
      setTicketTitle("");
      setTicketDesc("");
      setBanner({ type: "ok", text: "Maintenance request sent to the agency." });
      await refresh();
    } catch {
      setBanner({ type: "err", text: "Network error while sending request." });
    } finally {
      setSubmittingTicket(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-6">
      <header className="flex flex-wrap items-start justify-between gap-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-50 text-[#064E3B]">
            <Home className="h-5 w-5" />
          </span>
          <div>
            <p className="text-[10px] font-bold tracking-wider text-emerald-700 uppercase">
              {data.agency.displayName || data.agency.name} · Tenant Portal
            </p>
            <h1 className="text-lg font-extrabold text-slate-900">
              {tenancy?.fullName || data.recipient.name || "Tenant"}
            </h1>
            <p className="text-xs text-slate-500">
              {plot ? `${formatPlotName(plot.name)} · Unit ${tenancy?.unitNumber ?? ""}` : ""}
              {data.agency.paybillNumber ? ` · Paybill ${data.agency.paybillNumber}` : ""}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 transition hover:bg-slate-50"
        >
          {refreshing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          Refresh
        </button>
      </header>

      {banner && (
        <div
          className={`flex items-start gap-2 rounded-2xl border px-4 py-3 text-xs font-medium ${
            banner.type === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {banner.type === "ok" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* Read-only balances */}
      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-semibold text-slate-500">Monthly Rent Due</p>
          <p className="font-numeric mt-1 text-xl font-extrabold text-slate-900">
            {formatKES(data.totals.rentDue)}
          </p>
          <p className="mt-0.5 text-[10px] text-slate-400">
            Period {data.billingPeriod}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-semibold text-slate-500">Verified Balance</p>
          <p className="font-numeric mt-1 text-xl font-extrabold text-amber-700">
            {formatKES(data.totals.rentArrears)}
          </p>
          <p className="mt-0.5 text-[10px] text-slate-400">
            Paid: {formatKES(data.totals.rentCollected)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="flex items-center gap-1 text-[11px] font-semibold text-slate-500">
            <Droplets className="h-3.5 w-3.5 text-sky-600" /> Water Balance
          </p>
          <p className="font-numeric mt-1 text-xl font-extrabold text-slate-900">
            {formatKES(data.totals.waterDue)}
          </p>
          <p className="mt-0.5 text-[10px] text-slate-400">Updated by agency</p>
        </div>
      </section>

      {/* Submit M-Pesa Reference */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-start gap-2.5 border-b border-slate-100 pb-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-[#064E3B]">
            <Smartphone className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">
              Submit M-Pesa Payment Reference
            </h2>
            <p className="text-[11px] text-slate-500">
              Submitted references enter{" "}
              <strong className="text-amber-800">Pending Agency Verification</strong>.
              Your balance updates only after the agency verifies the transaction.
            </p>
          </div>
        </div>
        <form onSubmit={submitMpesa} className="mt-3 space-y-2.5">
          <textarea
            value={rawSms}
            onChange={(e) => setRawSms(e.target.value)}
            rows={3}
            maxLength={2000}
            placeholder="Paste your full M-Pesa confirmation SMS here..."
            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-[#064E3B] focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={overrideCode}
              onChange={(e) => setOverrideCode(e.target.value)}
              maxLength={20}
              placeholder="Optional M-Pesa code (e.g. TD49K8M2PQ)"
              className="min-w-[200px] flex-1 rounded-xl border border-slate-200 px-3 py-2 text-xs uppercase focus:border-[#064E3B] focus:outline-none"
            />
            <button
              type="submit"
              disabled={submittingPay}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-4 py-2 text-xs font-bold text-white transition hover:bg-[#053c2e] disabled:opacity-50"
            >
              {submittingPay ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Submit for Verification
            </button>
          </div>
        </form>

        {pendingPayments.length > 0 && (
          <div className="mt-4 space-y-1.5 border-t border-slate-100 pt-3">
            <p className="text-[11px] font-bold text-slate-600">
              Your Submitted References
            </p>
            {pendingPayments.map((item) => {
              const badge = statusPill(item.status);
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs"
                >
                  <div>
                    <span className="font-mono font-bold text-slate-800">
                      {item.mpesaCode || "Ref"}
                    </span>{" "}
                    <span className="font-numeric text-slate-600">
                      · {formatKES(item.parsedAmount)}
                    </span>
                    {item.rejectionReason && (
                      <p className="mt-0.5 text-[10px] text-rose-600">
                        {item.rejectionReason}
                      </p>
                    )}
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.className}`}
                  >
                    <Clock className="h-2.5 w-2.5" />
                    {badge.label}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Verified Payment History */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <ShieldCheck className="h-4 w-4 text-emerald-700" />
          <h2 className="text-sm font-extrabold text-slate-900">Your Payment History</h2>
        </div>
        {!financials || financials.payments.length === 0 ? (
          <p className="py-5 text-center text-xs text-slate-400">
            No verified payments posted yet.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {financials.payments.map((pay) => {
              const badge = statusPill(pay.approvalStage || pay.approvalStatus);
              return (
                <li
                  key={pay.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                >
                  <div>
                    <p className="font-numeric font-bold text-slate-900">
                      {formatKES(pay.amount)}
                      {pay.mpesaCode ? (
                        <span className="ml-2 font-mono text-[11px] font-semibold text-slate-500">
                          {pay.mpesaCode}
                        </span>
                      ) : null}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {pay.paymentDate} · {pay.billingPeriod} · {pay.paymentMethod}
                    </p>
                  </div>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Maintenance Request */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <Wrench className="h-4 w-4 text-emerald-700" />
          <h2 className="text-sm font-extrabold text-slate-900">Maintenance Requests</h2>
        </div>
        <form onSubmit={submitTicket} className="mt-3 space-y-2.5">
          <div className="grid gap-2 sm:grid-cols-3">
            <input
              type="text"
              value={ticketTitle}
              onChange={(e) => setTicketTitle(e.target.value)}
              maxLength={150}
              placeholder="Issue summary (e.g. Leaking sink)"
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs sm:col-span-2 focus:border-[#064E3B] focus:outline-none"
            />
            <select
              value={ticketPriority}
              onChange={(e) =>
                setTicketPriority(e.target.value as "low" | "medium" | "high")
              }
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-[#064E3B] focus:outline-none"
            >
              <option value="low">Low priority</option>
              <option value="medium">Medium priority</option>
              <option value="high">High priority</option>
            </select>
          </div>
          <textarea
            value={ticketDesc}
            onChange={(e) => setTicketDesc(e.target.value)}
            rows={2}
            maxLength={1500}
            placeholder="Describe what needs attention..."
            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-[#064E3B] focus:outline-none"
          />
          <button
            type="submit"
            disabled={submittingTicket}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white transition hover:bg-slate-800 disabled:opacity-50"
          >
            {submittingTicket ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Wrench className="h-3.5 w-3.5" />
            )}
            Log Request
          </button>
        </form>

        {data.maintenance.length > 0 && (
          <ul className="mt-4 divide-y divide-slate-100 border-t border-slate-100 pt-2">
            {data.maintenance.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
              >
                <div>
                  <p className="font-bold text-slate-900">{item.title}</p>
                  <p className="text-[10px] text-slate-500">
                    {item.createdAt.slice(0, 10)} · {item.priority} priority
                  </p>
                </div>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600 uppercase">
                  {item.status.replace("_", " ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="pb-4 text-center text-[11px] text-slate-400">
        Keep this private link confidential — contact{" "}
        {data.agency.phone || data.agency.email || "the agency"} if you need it rotated.
        <p className="mt-0.5 font-semibold">Powered by Ambua Nest Realty</p>
      </footer>
    </div>
  );
}
