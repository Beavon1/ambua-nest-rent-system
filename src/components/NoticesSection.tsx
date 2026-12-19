"use client";

import React, { useEffect, useState } from "react";
import {
  FileSignature,
  Send,
  Copy,
  Check,
  Printer,
  ExternalLink,
  CheckCircle2,
  Trash2,
  Plus,
  X,
  MessageSquare,
  Calendar,
} from "lucide-react";
import type {
  Agency,
  TenantLedgerItem,
  VacateNoticeItem,
  ViewRole,
} from "@/lib/types";
import {
  addDaysToISO,
  buildWhatsAppLink,
  formatKES,
  formatShortDate,
  getTodayISO,
} from "@/lib/format";
import { BrandLogo } from "./BrandLogo";
import { OfficialStamp } from "./OfficialStamp";
import { ComplianceFooter } from "./ComplianceFooter";

interface NoticesSectionProps {
  agency: Agency;
  tenants: TenantLedgerItem[];
  notices: VacateNoticeItem[];
  activeRole: ViewRole;
  lockedTenantId?: string;
  onRefresh: () => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

export function NoticesSection({
  agency,
  tenants,
  notices,
  activeRole,
  lockedTenantId,
  onRefresh,
  onToast,
}: NoticesSectionProps) {
  const [showCreate, setShowCreate] = useState(false);
  const [pickedTenantId, setTenantId] = useState(
    lockedTenantId || tenants[0]?.id || ""
  );
  const tenantId =
    lockedTenantId ||
    (tenants.some((t) => t.id === pickedTenantId)
      ? pickedTenantId
      : tenants[0]?.id || "");
  const [noticeDate, setNoticeDate] = useState(getTodayISO());
  const [vacateDate, setVacateDate] = useState(addDaysToISO(getTodayISO(), 30));
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [viewingNotice, setViewingNotice] = useState<VacateNoticeItem | null>(
    null
  );

  useEffect(() => {
    const cleanup = () => document.body.classList.remove("printing-document");
    window.addEventListener("afterprint", cleanup);
    return () => {
      cleanup();
      window.removeEventListener("afterprint", cleanup);
    };
  }, []);

  const visibleNotices = lockedTenantId
    ? notices.filter((n) => n.tenantId === lockedTenantId)
    : notices;

  const selectedTenant = tenants.find((t) => t.id === tenantId);

  const handleDateChange = (nextDate: string) => {
    setNoticeDate(nextDate);
    if (/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      setVacateDate(addDaysToISO(nextDate, 30));
    }
  };

  const handleCreateNotice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenant) {
      onToast("error", "Please select a tenant.");
      return;
    }
    setSubmitting(true);
    try {
      const initiatedBy =
        activeRole === "tenant"
          ? "tenant"
          : activeRole === "caretaker"
          ? "caretaker"
          : "admin";

      const res = await fetch("/api/notices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: selectedTenant.id,
          noticeDate,
          vacateDate,
          reason: reason.trim(),
          arrearsSnapshot: Math.max(0, selectedTenant.balanceForPeriod),
          initiatedBy,
          dispatchImmediately:
            activeRole === "caretaker" || activeRole === "admin",
          caretakerName: selectedTenant.caretakerName || "Assigned Caretaker",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not create notice.");
      onToast(
        "success",
        activeRole === "tenant"
          ? "30-Day Vacate Notice drafted & submitted! Caretaker notified to dispatch signing link."
          : "30-Day Vacate Notice drafted & dispatched with unique signing link!"
      );
      setShowCreate(false);
      setReason("");
      await onRefresh();
    } catch (err) {
      onToast(
        "error",
        err instanceof Error ? err.message : "Failed to create notice"
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDispatchNotice = async (notice: VacateNoticeItem) => {
    const res = await fetch(`/api/notices/${encodeURIComponent(notice.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "dispatch",
        caretakerName: notice.caretakerName || "Caretaker",
      }),
    });
    if (res.ok) {
      onToast(
        "success",
        `30-Day Notice dispatched to ${notice.tenantName}! Signing link ready.`
      );
      await onRefresh();
    } else {
      onToast("error", "Could not dispatch notice.");
    }
  };

  const handleDeleteNotice = async (id: string) => {
    if (!window.confirm("Delete this 30-day vacate notice?")) return;
    const res = await fetch(`/api/notices/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      onToast("success", "Vacate notice deleted.");
      await onRefresh();
    }
  };

  const getSignUrl = (token: string) =>
    typeof window !== "undefined"
      ? `${window.location.origin}/sign/notice/${token}`
      : `/sign/notice/${token}`;

  const handleCopyLink = async (notice: VacateNoticeItem) => {
    const url = getSignUrl(notice.signToken);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(notice.id);
      setTimeout(() => setCopiedId(null), 2000);
      onToast("info", "Unique online signing link copied to clipboard.");
    } catch {
      // ignore
    }
  };

  const handlePrintNotice = () => {
    document.body.classList.add("printing-document");
    window.print();
    setTimeout(() => document.body.classList.remove("printing-document"), 500);
  };

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-extrabold tracking-tight text-slate-900">
            30-Day Vacate Notices ({visibleNotices.length})
          </h2>
          <p className="text-xs text-slate-500">
            Ready-drafted 30-day notice generator, Caretaker dispatch, unique
            online signing links, and printable copies for Caretaker, Agent,
            Landlord & Tenant
          </p>
        </div>

        {activeRole !== "landlord" && (
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#064E3B] px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-[#047857]"
          >
            <Plus className="h-4 w-4" />
            {activeRole === "tenant"
              ? "Submit 30-Day Notice to Vacate"
              : "Draft & Dispatch 30-Day Notice"}
          </button>
        )}
      </div>

      {/* Create / Trigger 30-Day Notice Form */}
      {showCreate && (
        <form
          onSubmit={handleCreateNotice}
          className="space-y-4 rounded-2xl border border-emerald-200 bg-white p-5 shadow-xs"
        >
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-extrabold text-emerald-950">
              <FileSignature className="h-4 w-4 text-emerald-700" />
              Auto-Draft Ready-to-Use 30-Day Notice to Vacate
            </h3>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-1">
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Tenant & Unit
              </label>
              <select
                value={tenantId}
                onChange={(e) => setTenantId(e.target.value)}
                disabled={Boolean(lockedTenantId)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 disabled:bg-slate-100"
                required
              >
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    [{t.plotName}] {t.unitNumber} — {t.fullName}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Notice Date
              </label>
              <input
                type="date"
                value={noticeDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                30-Day Effective Vacate Date
              </label>
              <input
                type="date"
                value={vacateDate}
                onChange={(e) => setVacateDate(e.target.value)}
                className="w-full rounded-xl border border-emerald-300 bg-emerald-50/40 px-3 py-2 text-xs font-bold text-emerald-950"
                required
              />
            </div>
          </div>

          {selectedTenant && (
            <div className="flex flex-wrap gap-3 rounded-xl bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
              <span>
                Deposit Held:{" "}
                <strong className="font-numeric text-slate-900">
                  {formatKES(
                    selectedTenant.depositAmount || selectedTenant.monthlyRent,
                    agency.currency
                  )}
                </strong>
              </span>
              <span>·</span>
              <span>
                Current Balance / Arrears:{" "}
                <strong
                  className={`font-numeric ${
                    selectedTenant.balanceForPeriod > 0
                      ? "text-red-600"
                      : "text-emerald-700"
                  }`}
                >
                  {formatKES(
                    Math.max(0, selectedTenant.balanceForPeriod),
                    agency.currency
                  )}
                </strong>
              </span>
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Reason for Vacating (Optional)
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Work relocation / upgrading to bigger unit"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-5 py-2 text-xs font-bold text-white hover:bg-[#047857] disabled:opacity-60"
            >
              <Send className="h-3.5 w-3.5" />
              {submitting
                ? "Generating Notice…"
                : activeRole === "tenant"
                ? "Submit Ready-Drafted Notice"
                : "Generate & Dispatch Signing Link"}
            </button>
          </div>
        </form>
      )}

      {/* Notices List */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        {visibleNotices.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-400">
            No 30-day vacate notices recorded yet. Use the button above to draft
            and dispatch a ready-to-sign notice.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {visibleNotices.map((notice) => {
              const signUrl = getSignUrl(notice.signToken);
              const isSigned =
                notice.status === "signed" || notice.status === "completed";
              return (
                <div
                  key={notice.id}
                  className="flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center sm:px-5"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-numeric rounded-md bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-800">
                        {notice.unitNumber}
                      </span>
                      <span className="text-sm font-bold text-slate-900">
                        {notice.tenantName}
                      </span>
                      <span className="text-xs font-semibold text-emerald-800">
                        · {notice.plotName}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                          isSigned
                            ? "bg-emerald-100 text-emerald-900"
                            : notice.status === "dispatched"
                            ? "bg-amber-100 text-amber-900"
                            : "bg-blue-50 text-blue-800"
                        }`}
                      >
                        {notice.status}
                      </span>
                    </div>
                    <p className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="h-3.5 w-3.5" />
                        Notice: <strong>{formatShortDate(notice.noticeDate)}</strong>
                      </span>
                      <span>→</span>
                      <span className="text-red-700">
                        Vacate by:{" "}
                        <strong>{formatShortDate(notice.vacateDate)}</strong>
                      </span>
                      {notice.tenantSignedAt && (
                        <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                          · <CheckCircle2 className="h-3.5 w-3.5" /> Signed{" "}
                          {formatShortDate(notice.tenantSignedAt)}
                        </span>
                      )}
                    </p>
                    {notice.reason && (
                      <p className="text-[11px] text-slate-500">
                        Reason: {notice.reason}
                      </p>
                    )}
                  </div>

                  {/* Role-aware actions */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(activeRole === "caretaker" || activeRole === "admin") &&
                      notice.status === "requested" && (
                        <button
                          type="button"
                          onClick={() => void handleDispatchNotice(notice)}
                          className="inline-flex items-center gap-1 rounded-xl bg-amber-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-700"
                        >
                          <Send className="h-3.5 w-3.5" />
                          Caretaker Dispatch
                        </button>
                      )}

                    {!isSigned && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleCopyLink(notice)}
                          className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          {copiedId === notice.id ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              Sign Link
                            </>
                          )}
                        </button>

                        {(activeRole === "caretaker" ||
                          activeRole === "admin") && (
                          <a
                            href={buildWhatsAppLink(
                              notice.tenantPhone,
                              `Hello ${notice.tenantName}, here is your ready-drafted 30-Day Notice to Vacate for ${notice.plotName} (Unit ${notice.unitNumber}, effective ${formatShortDate(notice.vacateDate)}). Please review and sign online here:\n${signUrl}\n— ${agency.name}`
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                            Send Link
                          </a>
                        )}

                        <a
                          href={`/sign/notice/${notice.signToken}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-xl bg-[#064E3B] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#047857]"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          {activeRole === "tenant" ? "Sign Online" : "Open Link"}
                        </a>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => setViewingNotice(notice)}
                      className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      {isSigned ? "Signed Copy" : "Inspect / Print"}
                    </button>

                    {activeRole === "admin" && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteNotice(notice.id)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                        aria-label="Delete notice"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Printable / Downloadable Notice Copy Modal */}
      {viewingNotice && (
        <div
          className="print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px] sm:p-6"
          role="dialog"
          aria-modal="true"
        >
          <div className="print-modal-card max-h-[94vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
            <div className="no-print flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div className="flex items-center gap-2">
                <FileSignature className="h-5 w-5 text-emerald-800" />
                <h3 className="text-sm font-bold text-slate-900">
                  30-Day Vacate Notice Copy (Caretaker · Agent · Landlord ·
                  Tenant)
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrintNotice}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-4 py-2 text-xs font-bold text-white hover:bg-[#047857]"
                >
                  <Printer className="h-4 w-4" />
                  Print / Save PDF
                </button>
                <button
                  type="button"
                  onClick={() => setViewingNotice(null)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="printable-sheet space-y-5 p-6 sm:p-9">
              <div className="flex flex-col justify-between gap-4 border-b-2 border-[#064E3B] pb-4 sm:flex-row">
                <div className="flex items-center gap-3">
                  <BrandLogo agency={agency} baseSizePx={50} />
                  <div>
                    <h4 className="text-lg font-extrabold text-[#064E3B]">
                      {agency.name}
                    </h4>
                    <p className="text-xs font-bold text-amber-700">
                      {agency.displayName}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {agency.address} · {agency.phone}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {agency.email || "eldorethousefinder.helpdesk@gmail.com"}
                    </p>
                  </div>
                </div>
                <div className="text-left sm:text-right">
                  <span className="inline-block rounded-full bg-[#064E3B] px-3 py-1 text-[10px] font-bold text-white uppercase">
                    30-DAY NOTICE TO VACATE
                  </span>
                  <p className="mt-1 text-xs font-bold text-slate-800">
                    {viewingNotice.plotName} — Unit {viewingNotice.unitNumber}
                  </p>
                  <p className="text-xs text-slate-500">
                    Effective Vacate:{" "}
                    <strong>{formatShortDate(viewingNotice.vacateDate)}</strong>
                  </p>
                  <p className="text-xs text-slate-500">
                    Notice Date:{" "}
                    <strong>{formatShortDate(viewingNotice.noticeDate)}</strong>
                  </p>
                  <p className="num text-[11px] text-slate-500">
                    Ref: NTV-{(viewingNotice.plotName || "PLOT").toString().replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toUpperCase()}-{viewingNotice.unitNumber.replace(/[^A-Za-z0-9]/g, "")}
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <pre className="font-sans text-xs leading-relaxed whitespace-pre-wrap text-slate-800">
                  {viewingNotice.noticeBody}
                </pre>
              </div>

              <div className="flex flex-col justify-between gap-6 border-t border-slate-200 pt-5 sm:flex-row sm:items-end">
                <div className="space-y-1 text-xs">
                  <p className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                    Tenant Execution
                  </p>
                  {viewingNotice.tenantSignatureData && (
                    <img
                      src={viewingNotice.tenantSignatureData}
                      alt="Tenant Signature"
                      className="h-14 max-w-[200px] rounded border border-slate-200 object-contain p-1"
                    />
                  )}
                  <p className="font-bold text-slate-900">
                    {viewingNotice.tenantSignatureName ||
                      viewingNotice.tenantName}
                  </p>
                  <p className="text-slate-500">
                    {viewingNotice.tenantSignedAt
                      ? `Signed online on ${formatShortDate(viewingNotice.tenantSignedAt)}`
                      : "Pending tenant signature"}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Dispatched by:{" "}
                    {viewingNotice.caretakerName || "Caretaker"} · Landlord:{" "}
                    {viewingNotice.landlordName}
                  </p>
                </div>

                <OfficialStamp
                  config={agency}
                  overrideFooter={
                    viewingNotice.tenantSignedAt
                      ? "30-DAY NOTICE SIGNED"
                      : "30-DAY NOTICE DRAFT"
                  }
                  dateText={formatShortDate(
                    viewingNotice.tenantSignedAt || viewingNotice.noticeDate
                  )}
                  compact
                />
              </div>

              <ComplianceFooter agency={agency} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
