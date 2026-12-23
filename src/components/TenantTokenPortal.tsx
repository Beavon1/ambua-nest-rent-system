"use client";

import React, { useCallback, useState } from "react";
import {
  AlertCircle,
  CalendarDays,
  Camera,
  CheckCircle2,
  Clock,
  Download,
  Droplets,
  Home,
  KeyRound,
  Loader2,
  LogOut,
  Phone,
  RefreshCw,
  ScanSearch,
  Send,
  ShieldCheck,
  Smartphone,
  Wallet,
  Wrench,
  X,
} from "lucide-react";
import { PortalConditionPhotos } from "./PortalConditionPhotos";
import type { PortalPayload } from "@/lib/portal-link-server";
import { formatKES, formatPlotName } from "@/lib/format";
import { compressPhotos, type CompressedPhoto } from "@/lib/compress-image";
import { repairCategoryLabel } from "@/lib/submission-meta";
import { MaintenancePhotos } from "./MaintenancePhotos";
import { PwaInstallButton } from "./PwaInstallButton";

interface TenantTokenPortalProps {
  token: string;
  initial: PortalPayload;
}

const APK_URL = process.env.NEXT_PUBLIC_ANDROID_APK_URL?.trim() ?? "";

const TICKET_TAGS: { id: string; label: string }[] = [
  { id: "door_lock", label: "Door / Lock" },
  { id: "plumbing", label: "Plumbing" },
  { id: "electrical", label: "Electrical" },
  { id: "leak", label: "Leak" },
  { id: "window", label: "Window" },
  { id: "other", label: "Other" },
];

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

function checklistStateLabel(value: string): string {
  const v = (value || "").toLowerCase();
  if (v === "done") return "Done";
  if (v === "waived") return "Waived";
  if (v === "approved") return "Approved";
  if (v === "paid") return "Paid";
  if (v === "deducted") return "Deducted";
  return "Pending";
}

export function TenantTokenPortal({ token, initial }: TenantTokenPortalProps) {
  const [data, setData] = useState<PortalPayload>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [rawSms, setRawSms] = useState("");
  const [overrideCode, setOverrideCode] = useState("");
  const [submittingPay, setSubmittingPay] = useState(false);

  const [ticketTitle, setTicketTitle] = useState("");
  const [ticketCategory, setTicketCategory] = useState("other");
  const [ticketDesc, setTicketDesc] = useState("");
  const [ticketPriority, setTicketPriority] = useState<"low" | "medium" | "high">("medium");
  const [ticketPhotos, setTicketPhotos] = useState<CompressedPhoto[]>([]);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [submittingTicket, setSubmittingTicket] = useState(false);

  const [vacateDate, setVacateDate] = useState("");
  const [vacateReason, setVacateReason] = useState("");
  const [vacateRefundPhone, setVacateRefundPhone] = useState("");
  const [submittingVacate, setSubmittingVacate] = useState(false);

  const plot = data.plots[0];
  const tenancy = plot?.roster[0];
  const financials = plot?.financials;
  const pendingPayments = data.pendingPayments ?? [];
  const vacateNotices = data.activeVacateNotices ?? [];
  const noticePeriodDays = data.noticePeriodDays ?? 30;
  const caretakerPhoneDigits = (plot?.caretakerPhone ?? "").replace(/[^\d+]/g, "");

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

  const addTicketPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    const room = Math.max(0, 3 - ticketPhotos.length);
    if (!room) {
      setBanner({ type: "err", text: "At most 3 photos per ticket." });
      return;
    }
    setPhotoBusy(true);
    try {
      const added = await compressPhotos(Array.from(files).slice(0, room));
      setTicketPhotos((current) => [...current, ...added].slice(0, 3));
    } catch (error) {
      setBanner({
        type: "err",
        text: error instanceof Error ? error.message : "Could not read that photo.",
      });
    } finally {
      setPhotoBusy(false);
    }
  };

  const submitTicket = async (event: React.FormEvent) => {
    event.preventDefault();
    setBanner(null);
    if (ticketDesc.trim().length < 3 && ticketPhotos.length === 0) {
      setBanner({
        type: "err",
        text: "Describe the issue or attach at least one photo of the broken item.",
      });
      return;
    }
    const tagLabel = repairCategoryLabel(ticketCategory);
    const title =
      ticketTitle.trim().length >= 3
        ? ticketTitle.trim()
        : `${tagLabel}${ticketDesc.trim() ? ` — ${ticketDesc.trim().slice(0, 80)}` : " issue"}`;
    setSubmittingTicket(true);
    try {
      const res = await fetch(
        `/api/portal/${encodeURIComponent(token)}/maintenance`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title,
            description: ticketDesc.trim(),
            priority: ticketPriority,
            category: ticketCategory,
            photos: ticketPhotos.map((photo) => ({
              id: photo.id,
              dataUrl: photo.dataUrl,
              name: photo.name,
            })),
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
      setTicketPhotos([]);
      setTicketCategory("other");
      setBanner({ type: "ok", text: "Maintenance request sent to the agency." });
      await refresh();
    } catch {
      setBanner({ type: "err", text: "Network error while sending request." });
    } finally {
      setSubmittingTicket(false);
    }
  };

  const submitVacate = async (event: React.FormEvent) => {
    event.preventDefault();
    setBanner(null);
    if (!vacateDate) {
      setBanner({ type: "err", text: "Pick the date the unit will be free." });
      return;
    }
    if (vacateReason.trim().length < 3) {
      setBanner({ type: "err", text: "Give a short reason for leaving." });
      return;
    }
    if (vacateRefundPhone.replace(/\D/g, "").length < 9) {
      setBanner({
        type: "err",
        text: "Enter the M-Pesa number for your deposit refund.",
      });
      return;
    }
    setSubmittingVacate(true);
    try {
      const res = await fetch(`/api/portal/${encodeURIComponent(token)}/vacate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vacateDate,
          reason: vacateReason.trim(),
          refundMpesaNumber: vacateRefundPhone.trim(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({
          type: "err",
          text:
            json.error ||
            `Your agreement requires ${noticePeriodDays} days' notice. Pick a later date.`,
        });
        return;
      }
      const reference = json.submission?.reference || "";
      setVacateDate("");
      setVacateReason("");
      setVacateRefundPhone("");
      setBanner({
        type: "ok",
        text:
          json.message ||
          `Notice ${reference} submitted. The agency has been notified.`,
      });
      await refresh();
    } catch {
      setBanner({ type: "err", text: "Network error while submitting your notice." });
    } finally {
      setSubmittingVacate(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-6">
      {/* App-access header: web portal now, Android app / PWA whenever ready */}
      <header className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3 bg-[#064E3B] p-5 text-white">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-white/10 text-white">
              <Home className="h-5 w-5" />
            </span>
            <div>
              <p className="text-[10px] font-bold tracking-wider text-emerald-200 uppercase">
                {data.agency.displayName || data.agency.name} · Tenant Portal
              </p>
              <h1 className="text-lg font-extrabold">
                {tenancy?.fullName || data.recipient.name || "Tenant"}
              </h1>
              <p className="text-xs text-emerald-100/90">
                {plot ? `${formatPlotName(plot.name)} · Unit ${tenancy?.unitNumber ?? ""}` : ""}
                {data.agency.paybillNumber ? ` · Paybill ${data.agency.paybillNumber}` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-bold text-white transition hover:bg-white/20"
          >
            {refreshing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3">
          <a
            href={APK_URL || "/download"}
            download={APK_URL ? true : undefined}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-extrabold text-white shadow-sm transition hover:bg-amber-600"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Download Android App (.apk)
          </a>
          <PwaInstallButton />
          <span className="text-[11px] text-slate-500">
            You are in the web portal now — the app keeps your balance &amp; receipts one tap away.
          </span>
        </div>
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

      {/* Lease summary, house rules & plot contacts */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <KeyRound className="h-4 w-4 text-emerald-700" />
          <h2 className="text-sm font-extrabold text-slate-900">Lease Summary</h2>
        </div>
        <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-3">
          <div className="rounded-xl bg-slate-50 px-3 py-2.5">
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Tenancy start</dt>
            <dd className="mt-0.5 font-bold text-slate-900">{tenancy?.moveInDate || "—"}</dd>
          </div>
          <div className="rounded-xl bg-slate-50 px-3 py-2.5">
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Deposit on file</dt>
            <dd className="font-numeric mt-0.5 font-bold text-slate-900">
              {formatKES(tenancy?.depositAmount ?? 0)}
            </dd>
          </div>
          <div className="rounded-xl bg-slate-50 px-3 py-2.5">
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Monthly rent</dt>
            <dd className="font-numeric mt-0.5 font-bold text-slate-900">
              {formatKES(tenancy?.monthlyRent ?? 0)}
            </dd>
          </div>
        </dl>

        {plot?.announcements && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-xs text-amber-950">
            <p className="font-extrabold">Plot announcement</p>
            <p className="mt-1 whitespace-pre-line leading-relaxed">{plot.announcements}</p>
          </div>
        )}

        {plot?.houseRules && (
          <div className="mt-3">
            <p className="text-[11px] font-bold text-slate-600">House rules — {formatPlotName(plot.name)}</p>
            <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-slate-600">
              {plot.houseRules}
            </p>
          </div>
        )}

        {(plot?.caretakerName || plot?.caretakerPhone) && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-3">
            <p className="text-xs text-slate-600">
              <span className="font-bold text-slate-900">Plot caretaker:</span>{" "}
              {plot.caretakerName || "Caretaker"}
              {plot.caretakerPhone ? ` · ${plot.caretakerPhone}` : ""}
            </p>
            {caretakerPhoneDigits && (
              <div className="flex gap-2">
                <a
                  href={`tel:${caretakerPhoneDigits}`}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-3 py-1.5 text-[11px] font-bold text-white transition hover:bg-[#053c2e]"
                >
                  <Phone className="h-3 w-3" /> Call caretaker
                </a>
                <a
                  href={`https://wa.me/${caretakerPhoneDigits.replace(/^\+/, "")}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-[11px] font-bold text-emerald-800 transition hover:bg-emerald-50"
                >
                  WhatsApp caretaker
                </a>
              </div>
            )}
          </div>
        )}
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
              Paste your M-Pesa confirmation SMS — it enters{" "}
              <strong className="text-amber-800">Pending Agency Verification</strong> and your
              balance updates only after the agency verifies it.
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
              placeholder="M-Pesa code (auto-read from SMS)"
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

      <PortalConditionPhotos token={token} role="tenant" />

      {/* Verified Payment History + stamped receipts */}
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
              const isFinal = (pay.approvalStage || "").toLowerCase() === "final_approved";
              const splitParts: string[] = [];
              if ((pay.rentAmount ?? 0) > 0) splitParts.push(`Rent ${formatKES(pay.rentAmount)}`);
              if ((pay.waterAmount ?? 0) > 0) splitParts.push(`Water ${formatKES(pay.waterAmount)}`);
              if ((pay.powerAmount ?? 0) > 0) splitParts.push(`Power ${formatKES(pay.powerAmount)}`);
              if ((pay.depositAmount ?? 0) > 0) {
                splitParts.push(`Security Deposit ${formatKES(pay.depositAmount)}`);
              }
              return (
                <li
                  key={pay.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                >
                  <div className="min-w-0">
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
                      {splitParts.length ? ` · ${splitParts.join(" · ")}` : ""}
                    </p>
                    {isFinal && (
                      <a
                        href={`/api/portal/${encodeURIComponent(token)}/receipts/${encodeURIComponent(pay.id)}?download=1`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-800 transition hover:bg-emerald-100"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        Download stamped receipt
                      </a>
                    )}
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

      {/* Maintenance Request with broken-item photos */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <Wrench className="h-4 w-4 text-emerald-700" />
          <h2 className="text-sm font-extrabold text-slate-900">Raise a Maintenance Issue</h2>
        </div>
        <form onSubmit={submitTicket} className="mt-3 space-y-3">
          <div>
            <p className="text-[11px] font-bold text-slate-600">What is broken?</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Issue type">
              {TICKET_TAGS.map((tag) => {
                const active = ticketCategory === tag.id;
                return (
                  <button
                    key={tag.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setTicketCategory(tag.id)}
                    className={`rounded-full border px-3 py-1.5 text-[11px] font-bold transition ${
                      active
                        ? "border-[#064E3B] bg-[#064E3B] text-white"
                        : "border-slate-200 bg-white text-slate-600 hover:border-emerald-300 hover:text-emerald-800"
                    }`}
                  >
                    {tag.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <input
              type="text"
              value={ticketTitle}
              onChange={(e) => setTicketTitle(e.target.value)}
              maxLength={150}
              placeholder="Short title (optional)"
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-[#064E3B] focus:outline-none sm:col-span-2"
            />
            <select
              value={ticketPriority}
              onChange={(e) =>
                setTicketPriority(e.target.value as "low" | "medium" | "high")
              }
              aria-label="Urgency"
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-[#064E3B] focus:outline-none"
            >
              <option value="low">Low urgency</option>
              <option value="medium">Medium urgency</option>
              <option value="high">High urgency</option>
            </select>
          </div>

          <textarea
            value={ticketDesc}
            onChange={(e) => setTicketDesc(e.target.value)}
            rows={2}
            maxLength={1500}
            placeholder="Describe the problem… (or just add photos below)"
            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-[#064E3B] focus:outline-none"
          />

          <div>
            <p className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600">
              <Camera className="h-3.5 w-3.5 text-emerald-700" />
              Photos of the broken item (max 3 — camera or gallery)
            </p>
            {ticketPhotos.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {ticketPhotos.map((photo) => (
                  <div key={photo.id} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={photo.dataUrl}
                      alt={photo.name || "Broken item"}
                      className="h-16 w-16 rounded-xl border border-slate-200 object-cover"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setTicketPhotos((current) =>
                          current.filter((item) => item.id !== photo.id)
                        )
                      }
                      className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-white shadow"
                      aria-label="Remove photo"
                    >
                      <X className="h-3 w-3" />
                    </button>
                    <span className="mt-0.5 block text-center text-[9px] text-slate-400">
                      {photo.kb} KB
                    </span>
                  </div>
                ))}
              </div>
            )}
            {ticketPhotos.length < 3 && (
              <div className="mt-2 flex flex-wrap gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-dashed border-slate-300 px-3.5 py-2 text-xs font-bold text-slate-600 transition hover:border-emerald-400 hover:text-emerald-800">
                  {photoBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Camera className="h-3.5 w-3.5" />
                  )}
                  Take photo
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="sr-only"
                    onChange={(e) => {
                      void addTicketPhotos(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-dashed border-slate-300 px-3.5 py-2 text-xs font-bold text-slate-600 transition hover:border-emerald-400 hover:text-emerald-800">
                  {photoBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Smartphone className="h-3.5 w-3.5" />
                  )}
                  Choose from gallery
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    className="sr-only"
                    onChange={(e) => {
                      void addTicketPhotos(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </label>
                <span className="self-center text-[10px] text-slate-400">
                  Photos are compressed on your phone (EXIF location data removed).
                </span>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={submittingTicket || photoBusy}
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
              <li key={item.id} className="py-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-bold text-slate-900">{item.title}</p>
                    <p className="text-[10px] text-slate-500">
                      {item.createdAt.slice(0, 10)} · {item.priority} priority
                      {item.category ? ` · ${repairCategoryLabel(item.category)}` : ""}
                    </p>
                  </div>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600 uppercase">
                    {item.status.replace("_", " ")}
                  </span>
                </div>
                {item.description && (
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
                    {item.description}
                  </p>
                )}
                <MaintenancePhotos
                  token={token}
                  ticketId={item.id}
                  photoIds={item.photoIds ?? []}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Notice to Vacate + Deposit Refund Checklist */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <LogOut className="h-4 w-4 text-emerald-700" />
          <h2 className="text-sm font-extrabold text-slate-900">Notice to Vacate</h2>
        </div>

        {vacateNotices.length > 0 ? (
          <ul className="mt-3 space-y-3">
            {vacateNotices.map((notice) => (
              <li key={notice.id} className="rounded-2xl border border-slate-100 bg-slate-50/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-extrabold text-slate-900">
                    {notice.reference || "Notice to Vacate"}
                  </p>
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-800">
                    {notice.status.replace("_", " ")}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-600">
                  Vacating on <strong className="text-slate-900">{notice.vacateDate}</strong>
                  {notice.reason ? ` · ${notice.reason}` : ""}
                </p>
                <p className="mt-2 flex items-center gap-1.5 text-[11px] font-bold text-slate-700">
                  <Wallet className="h-3.5 w-3.5 text-emerald-700" /> Deposit Refund Checklist
                </p>
                <ul className="mt-1.5 grid gap-1.5 text-[11px] sm:grid-cols-2">
                  <li className="flex items-center justify-between rounded-lg bg-white px-2.5 py-1.5">
                    <span className="inline-flex items-center gap-1.5 text-slate-600">
                      <KeyRound className="h-3 w-3" /> Keys Returned
                    </span>
                    <span className="font-bold text-slate-800">{checklistStateLabel(notice.checklist.keysReturned)}</span>
                  </li>
                  <li className="flex items-center justify-between rounded-lg bg-white px-2.5 py-1.5">
                    <span className="inline-flex items-center gap-1.5 text-slate-600">
                      <ScanSearch className="h-3 w-3" /> Inspection
                    </span>
                    <span className="font-bold text-slate-800">{checklistStateLabel(notice.checklist.inspection)}</span>
                  </li>
                  <li className="flex items-center justify-between rounded-lg bg-white px-2.5 py-1.5">
                    <span className="inline-flex items-center gap-1.5 text-slate-600">
                      <Droplets className="h-3 w-3" /> Final Water
                    </span>
                    <span className="font-bold text-slate-800">{checklistStateLabel(notice.checklist.finalWater)}</span>
                  </li>
                  <li className="flex items-center justify-between rounded-lg bg-white px-2.5 py-1.5">
                    <span className="inline-flex items-center gap-1.5 text-slate-600">
                      <Wallet className="h-3 w-3" /> Refund Status
                    </span>
                    <span className="font-bold text-slate-800">{checklistStateLabel(notice.checklist.refundStatus)}</span>
                  </li>
                </ul>
                {notice.refundMpesaNumber && (
                  <p className="mt-2 text-[11px] text-slate-500">
                    Deposit refund M-Pesa:{" "}
                    <span className="font-mono font-bold text-slate-700">{notice.refundMpesaNumber}</span>
                  </p>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <form onSubmit={submitVacate} className="mt-3 space-y-2.5">
            <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-500">
              <CalendarDays className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" />
              Your agreement requires {noticePeriodDays} days&apos; notice. Pick a vacate date at
              least {noticePeriodDays} days from today — the agency is alerted on WhatsApp as soon
              as you submit.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="date"
                value={vacateDate}
                onChange={(e) => setVacateDate(e.target.value)}
                aria-label="Intended vacate date"
                className="rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-[#064E3B] focus:outline-none"
              />
              <input
                type="tel"
                value={vacateRefundPhone}
                onChange={(e) => setVacateRefundPhone(e.target.value)}
                maxLength={20}
                placeholder="M-Pesa number for deposit refund"
                aria-label="M-Pesa number for deposit refund"
                className="rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-[#064E3B] focus:outline-none"
              />
            </div>
            <textarea
              value={vacateReason}
              onChange={(e) => setVacateReason(e.target.value)}
              rows={2}
              maxLength={400}
              placeholder="Reason for leaving (e.g. Relocating for work)"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-[#064E3B] focus:outline-none"
            />
            <button
              type="submit"
              disabled={submittingVacate}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-4 py-2 text-xs font-bold text-white transition hover:bg-[#053c2e] disabled:opacity-50"
            >
              {submittingVacate ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Submit Notice to Vacate
            </button>
          </form>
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
