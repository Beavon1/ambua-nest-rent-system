"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { complianceFooterText, poweredByText } from "./ComplianceFooter";
import {
  AlertTriangle,
  Ban,
  Copy,
  Droplets,
  FileWarning,
  Gavel,
  Loader2,
  MessageCircle,
  Printer,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Undo2,
} from "lucide-react";
import {
  BREACH_CATEGORIES,
  NOTICE_DAY_PRESETS,
  buildEvictionNoticeBody,
  computeVacateDate,
  getBreachCategory,
  isShortResidentialNotice,
  noticeCountdown,
  statusLabel,
} from "@/lib/evictions";
import { formatKES, formatPlotName, getTodayISO } from "@/lib/format";
import { copyTextToClipboard } from "./WaterBillingQuickActions";

export interface EvictionTenantOption {
  id: string;
  fullName: string;
  unitNumber: string;
  plotId: string;
  plotName: string;
  phone: string;
  status: string;
  monthlyRent: number;
  arrearsBroughtForward: number;
  balanceForPeriod: number;
  waterArrears: number;
}

interface AgencyLetterhead {
  name: string;
  displayName?: string;
  phone?: string;
  paybillNumber?: string;
}

interface EvictionNoticeItem {
  id: string;
  noticeRef: string;
  tenantId: string;
  tenantName: string;
  tenantPhone: string;
  unitNumber: string;
  plotName: string;
  breachCategory: string;
  noticeDays: number;
  issueDate: string;
  vacateDate: string;
  status: string;
  statusLabel: string;
  deliveryChannel: string;
  arrearsSnapshot: number;
  waterArrearsSnapshot: number;
  createdAt: string;
}

interface ToastFn {
  (type: "success" | "error" | "info", message: string): void;
}

type DeliveryAction = "copied" | "printed" | "whatsapp";

const STATUS_STYLES: Record<string, string> = {
  draft: "bg-amber-50 text-amber-800 border-amber-200",
  sent: "bg-sky-50 text-sky-800 border-sky-200",
  remedied: "bg-emerald-50 text-emerald-800 border-emerald-200",
  vacated: "bg-slate-100 text-slate-700 border-slate-200",
  escalated: "bg-red-50 text-red-800 border-red-200",
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Opens a print-ready window (Print / Save as PDF) for the notice text. */
function printNotice(
  noticeRef: string,
  body: string,
  agency?: {
    name?: string;
    businessRegNo?: string;
    kraPin?: string;
    contactEmail?: string;
    email?: string;
    registeredAddress?: string;
    address?: string;
    phone?: string;
  } | null
): void {
  const win = window.open("", "_blank", "width=820,height=1000");
  if (!win) return;
  win.document.write(`<!doctype html><html><head><title>${escapeHtml(
    noticeRef
  )}</title><style>
    @page { size: A4; margin: 18mm; }
    body { font-family: "Times New Roman", Georgia, serif; font-size: 12pt; line-height: 1.5; color: #111; }
    pre { font-family: inherit; white-space: pre-wrap; margin: 0; }
    footer { margin-top: 24px; font-size: 9pt; color: #555; border-top: 1px solid #ddd; padding-top: 6px; }
  </style></head><body><pre>${escapeHtml(body)}</pre>
  <footer>${escapeHtml(complianceFooterText(agency))}<br />Notice reference: ${escapeHtml(noticeRef)}<br /><span style="font-size:8.5pt;">${escapeHtml(poweredByText())}</span></footer>
  </body></html>`);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 250);
}

export function EvictionNoticesTab({
  tenants,
  agency,
  onToast,
  onChanged,
}: {
  tenants: EvictionTenantOption[];
  agency: AgencyLetterhead;
  onToast: ToastFn;
  onChanged?: () => void | Promise<void>;
}) {
  const [tenantId, setTenantId] = useState("");
  const [breachCategory, setBreachCategory] = useState<string>("non_payment");
  const [breachDetails, setBreachDetails] = useState("");
  const [noticeDays, setNoticeDays] = useState(30);
  const [customDays, setCustomDays] = useState("");
  const [issueDate, setIssueDate] = useState(getTodayISO());
  const [editedBody, setEditedBody] = useState<string | null>(null);
  const [notices, setNotices] = useState<EvictionNoticeItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState<DeliveryAction | null>(null);
  const [busyId, setBusyId] = useState("");

  const tenant = useMemo(
    () => tenants.find((item) => item.id === tenantId) ?? null,
    [tenants, tenantId]
  );
  const category = getBreachCategory(breachCategory);
  const vacateDate = computeVacateDate(issueDate, noticeDays);

  const rentArrears = tenant ? Math.max(0, tenant.balanceForPeriod) : 0;
  const waterArrears = tenant ? Math.max(0, tenant.waterArrears) : 0;

  const generatedBody = useMemo(() => {
    if (!tenant) return "";
    return buildEvictionNoticeBody({
      noticeRef: `ANR/NTV/${issueDate.slice(0, 4)}-###`,
      tenantName: tenant.fullName,
      unitNumber: tenant.unitNumber,
      plotName: tenant.plotName,
      breachCategory,
      breachDetails: breachDetails || category.clause,
      noticeDays,
      issueDate,
      vacateDate,
      rentArrears,
      waterArrears,
      agencyName: agency.displayName || agency.name,
      agentPhone: agency.phone,
    });
  }, [
    tenant,
    issueDate,
    breachCategory,
    breachDetails,
    category.clause,
    noticeDays,
    vacateDate,
    rentArrears,
    waterArrears,
    agency.displayName,
    agency.name,
    agency.phone,
  ]);

  const previewBody = editedBody ?? generatedBody;

  const loadNotices = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/evictions", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as { notices?: EvictionNoticeItem[] };
      setNotices(data.notices ?? []);
    } catch {
      // Keep the last known list; the toast on send already reports problems.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadNotices();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadNotices]);

  const resetCustomisation = useCallback(() => setEditedBody(null), []);

  const refreshEverything = useCallback(async () => {
    await loadNotices();
    if (onChanged) await onChanged();
  }, [loadNotices, onChanged]);

  const issueNotice = useCallback(
    async (delivery: DeliveryAction) => {
      if (!tenant) {
        onToast("error", "Select a tenant first.");
        return;
      }
      setWorking(delivery);
      try {
        const response = await fetch("/api/evictions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: tenant.id,
            breachCategory,
            breachDetails: breachDetails || category.clause,
            noticeDays,
            issueDate,
            deliveryChannel: delivery,
            sendWhatsApp: delivery === "whatsapp",
            noticeBody: previewBody,
          }),
        });
        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
          warning?: string;
          notice?: EvictionNoticeItem & { noticeBody?: string };
          whatsapp?: {
            ok: boolean;
            status: string;
            channel: string;
            fallbackReason: string;
            waLinkTo: string;
            error: string;
          } | null;
        };

        if (!response.ok) {
          onToast("error", data.error || "Could not issue the notice.");
          return;
        }

        const notice = data.notice;
        const bodyToUse = notice?.noticeBody || previewBody;

        if (delivery === "copied") {
          const copied = await copyTextToClipboard(bodyToUse);
          onToast(
            copied ? "success" : "info",
            copied
              ? `Notice ${notice?.noticeRef ?? ""} copied to the clipboard and recorded.`
              : `Notice ${notice?.noticeRef ?? ""} recorded, but the clipboard was blocked — copy the preview manually.`
          );
        } else if (delivery === "printed") {
          printNotice(notice?.noticeRef ?? "Notice to Vacate", bodyToUse, agency);
          onToast("success", `Notice ${notice?.noticeRef ?? ""} opened for printing.`);
        } else if (data.whatsapp?.status === "sent") {
          onToast(
            "success",
            `Notice ${notice?.noticeRef ?? ""} sent to ${tenant.fullName} via WhatsApp (${data.whatsapp.channel}).`
          );
        } else if (data.whatsapp?.status === "queued") {
          onToast(
            "info",
            "Notice recorded and queued — open the WhatsApp link to deliver it."
          );
          if (data.whatsapp.waLinkTo) {
            window.open(
              `https://wa.me/${data.whatsapp.waLinkTo}?text=${encodeURIComponent(bodyToUse)}`,
              "_blank",
              "noopener,noreferrer"
            );
          }
        } else {
          onToast(
            "error",
            data.whatsapp?.error || data.warning || "WhatsApp delivery failed."
          );
        }

        if (data.warning && data.whatsapp?.status === "sent") {
          onToast("info", data.warning);
        }
        await refreshEverything();
      } catch {
        onToast("error", "Network error while issuing the notice.");
      } finally {
        setWorking(null);
      }
    },
    [
      tenant,
      breachCategory,
      breachDetails,
      category.clause,
      noticeDays,
      issueDate,
      previewBody,
      onToast,
      refreshEverything,
    ]
  );

  const patchNotice = useCallback(
    async (id: string, payload: { status?: string; resend?: boolean }) => {
      setBusyId(id);
      try {
        const response = await fetch(`/api/evictions/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
          whatsapp?: { status: string; channel: string } | null;
        };
        if (!response.ok) {
          onToast("error", data.error || "Could not update the notice.");
          return;
        }
        if (payload.resend) {
          onToast(
            data.whatsapp?.status === "sent" ? "success" : "info",
            data.whatsapp?.status === "sent"
              ? `Notice re-sent via WhatsApp (${data.whatsapp?.channel}).`
              : "Notice re-queued for WhatsApp delivery."
          );
        } else if (payload.status) {
          onToast("success", `Notice marked ${statusLabel(payload.status)}.`);
        }
        await refreshEverything();
      } catch {
        onToast("error", "Network error while updating the notice.");
      } finally {
        setBusyId("");
      }
    },
    [onToast, refreshEverything]
  );

  const shortNotice = isShortResidentialNotice(noticeDays);

  return (
    <div className="space-y-5">
      {/* ---------- composer ---------- */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
              <Gavel className="h-4 w-4 text-[#064E3B]" />
              Notice to Vacate / Breach Notice
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Formal Kenyan tenancy notice — copies, prints or sends straight to the
              tenant&apos;s WhatsApp and is recorded in the register.
            </p>
          </div>
          <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-[11px] font-bold text-slate-600">
            Reference series ANR/NTV/{issueDate.slice(0, 4)}-###
          </span>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            <label className="block">
              <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                Tenant
              </span>
              <select
                value={tenantId}
                onChange={(event) => {
                  setTenantId(event.target.value);
                  resetCustomisation();
                }}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 focus:outline-none"
              >
                <option value="">Select a tenant…</option>
                {tenants.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.unitNumber} — {item.fullName} ({formatPlotName(item.plotName)})
                  </option>
                ))}
              </select>
            </label>

            {tenant && (
              <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px]">
                <div>
                  <span className="block font-bold tracking-wide text-slate-500 uppercase">
                    Unit / Property
                  </span>
                  <span className="font-semibold text-slate-800">
                    {tenant.unitNumber} · {formatPlotName(tenant.plotName)}
                  </span>
                </div>
                <div>
                  <span className="block font-bold tracking-wide text-slate-500 uppercase">
                    Phone
                  </span>
                  <span className="font-numeric font-semibold text-slate-800">
                    {tenant.phone || "Not on file"}
                  </span>
                </div>
                <div>
                  <span className="block font-bold tracking-wide text-slate-500 uppercase">
                    Rent arrears
                  </span>
                  <span className="font-numeric font-bold text-red-700">
                    {formatKES(rentArrears)}
                  </span>
                </div>
                <div>
                  <span className="block font-bold tracking-wide text-slate-500 uppercase">
                    Water arrears
                  </span>
                  <span className="font-numeric font-bold text-sky-700">
                    {formatKES(waterArrears)}
                  </span>
                </div>
              </div>
            )}

            <label className="block">
              <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                Breach reason
              </span>
              <select
                value={breachCategory}
                onChange={(event) => {
                  const next = event.target.value;
                  setBreachCategory(next);
                  setNoticeDays(getBreachCategory(next).defaultNoticeDays);
                  setCustomDays("");
                  resetCustomisation();
                }}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 focus:outline-none"
              >
                {BREACH_CATEGORIES.map((item, index) => (
                  <option key={item.id} value={item.id}>
                    {index + 1}. {item.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block">
              <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                Particulars (pre-filled clause — edit freely)
              </span>
              <textarea
                value={breachDetails || category.clause}
                onChange={(event) => {
                  setBreachDetails(event.target.value);
                  resetCustomisation();
                }}
                rows={4}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-[11px] leading-relaxed text-slate-800 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 focus:outline-none"
              />
            </label>

            <div>
              <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                Notice period
              </span>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {NOTICE_DAY_PRESETS.map((preset) => (
                  <button
                    key={preset.days}
                    type="button"
                    onClick={() => {
                      setNoticeDays(preset.days);
                      setCustomDays("");
                      resetCustomisation();
                    }}
                    className={`rounded-full border px-3 py-1.5 text-[11px] font-bold transition ${
                      noticeDays === preset.days
                        ? "border-[#064E3B] bg-[#064E3B] text-white"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {preset.label} — {preset.hint}
                  </button>
                ))}
                <label className="inline-flex items-center gap-1.5">
                  <input
                    value={customDays}
                    onChange={(event) => {
                      const raw = event.target.value.replace(/[^0-9]/g, "");
                      setCustomDays(raw);
                      if (raw) setNoticeDays(Math.min(365, Math.max(1, Number(raw))));
                      resetCustomisation();
                    }}
                    placeholder="Custom"
                    inputMode="numeric"
                    className="font-numeric w-20 rounded-lg border border-slate-300 px-2 py-1.5 text-[11px] font-bold text-slate-800 focus:border-emerald-500 focus:outline-none"
                  />
                  <span className="text-[11px] font-semibold text-slate-500">days</span>
                </label>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                    Issue date
                  </span>
                  <input
                    type="date"
                    value={issueDate}
                    onChange={(event) => {
                      setIssueDate(event.target.value || getTodayISO());
                      resetCustomisation();
                    }}
                    className="font-numeric mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-emerald-500 focus:outline-none"
                  />
                </label>
                <div>
                  <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                    Vacate date (auto)
                  </span>
                  <div className="font-numeric mt-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-900">
                    {vacateDate}
                  </div>
                </div>
              </div>
            </div>

            {shortNotice && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  {noticeDays} day(s) is below the 30-day residential standard. Use a
                  short period only for a breach-cure notice, or where the tenancy
                  agreement expressly provides for it. The notice will still be
                  issued and recorded.
                </span>
              </div>
            )}
          </div>

          {/* ---------- live preview ---------- */}
          <div className="flex min-h-[420px] flex-col">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                Live notice preview (editable)
              </span>
              {editedBody !== null && (
                <button
                  type="button"
                  onClick={resetCustomisation}
                  className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500 hover:text-slate-800"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset to generated text
                </button>
              )}
            </div>
            <textarea
              value={previewBody}
              onChange={(event) => setEditedBody(event.target.value)}
              placeholder="Select a tenant to generate the notice."
              className="mt-1 flex-1 resize-none rounded-xl border border-slate-200 bg-white p-3 font-serif text-[11px] leading-relaxed text-slate-800 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 focus:outline-none"
            />
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => void issueNotice("copied")}
                disabled={!tenant || working !== null}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {working === "copied" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                Copy Notice
              </button>
              <button
                type="button"
                onClick={() => void issueNotice("printed")}
                disabled={!tenant || working !== null}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {working === "printed" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Printer className="h-3.5 w-3.5" />
                )}
                Print / PDF
              </button>
              <button
                type="button"
                onClick={() => void issueNotice("whatsapp")}
                disabled={!tenant || working !== null || !tenant?.phone}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#064E3B] px-3 py-2 text-[11px] font-bold text-white hover:bg-[#047857] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {working === "whatsapp" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Send via WhatsApp
              </button>
            </div>
            {tenant && !tenant.phone && (
              <p className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-amber-700">
                <AlertTriangle className="h-3.5 w-3.5" />
                No phone on file — use Copy or Print and serve it by hand.
              </p>
            )}
            <p className="mt-2 flex items-start gap-1.5 text-[10px] leading-relaxed text-slate-500">
              <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0 text-emerald-600" />
              The notice avoids threats of water/power disconnection or lockouts;
              possession is described as being recovered in accordance with the law.
            </p>
          </div>
        </div>
      </div>

      {/* ---------- register ---------- */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-5">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <FileWarning className="h-4 w-4 text-slate-600" />
              Active Notices ({notices.length})
            </h3>
            <p className="text-xs text-slate-500">
              Live countdown to each vacate date · mark remedied or re-serve
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadNotices()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </button>
        </div>

        {notices.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            {loading ? "Loading notices…" : "No notices issued yet."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                <tr>
                  <th className="px-5 py-2.5">Reference</th>
                  <th className="px-4 py-2.5">Tenant / Unit</th>
                  <th className="px-4 py-2.5">Breach</th>
                  <th className="px-4 py-2.5">Issued</th>
                  <th className="px-4 py-2.5">Vacate</th>
                  <th className="px-4 py-2.5">Countdown</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-5 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {notices.map((notice) => {
                  const countdown = noticeCountdown(notice.vacateDate, notice.status);
                  const closed =
                    notice.status === "remedied" || notice.status === "vacated";
                  return (
                    <tr key={notice.id} className="hover:bg-slate-50/70">
                      <td className="font-numeric px-5 py-3 font-bold text-slate-900">
                        {notice.noticeRef}
                      </td>
                      <td className="px-4 py-3">
                        <span className="block font-semibold text-slate-900">
                          {notice.tenantName}
                        </span>
                        <span className="font-numeric text-[11px] text-slate-500">
                          Unit {notice.unitNumber} · {formatPlotName(notice.plotName)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        {getBreachCategory(notice.breachCategory).shortLabel}
                        <span className="ml-1 text-[10px] text-slate-400">
                          {notice.noticeDays}d
                        </span>
                      </td>
                      <td className="font-numeric px-4 py-3 text-slate-600">
                        {notice.issueDate}
                      </td>
                      <td className="font-numeric px-4 py-3 font-semibold text-slate-800">
                        {notice.vacateDate}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-semibold ${
                            countdown.overdue
                              ? "text-red-700"
                              : countdown.daysRemaining <= 7
                              ? "text-amber-700"
                              : "text-slate-700"
                          }`}
                        >
                          {countdown.label}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                            STATUS_STYLES[notice.status] ?? "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {notice.statusLabel || statusLabel(notice.status)}
                        </span>
                      </td>
                      <td className="px-5 py-3">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {!closed && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void patchNotice(notice.id, { status: "remedied" })
                                }
                                disabled={busyId === notice.id || notice.status === "remedied"}
                                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                              >
                                <ShieldCheck className="h-3 w-3" />
                                Remedied
                              </button>
                              <button
                                type="button"
                                onClick={() => void patchNotice(notice.id, { resend: true })}
                                disabled={busyId === notice.id}
                                className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[10px] font-bold text-sky-800 hover:bg-sky-100 disabled:opacity-50"
                              >
                                {busyId === notice.id ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <MessageCircle className="h-3 w-3" />
                                )}
                                Resend
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void patchNotice(notice.id, { status: "escalated" })
                                }
                                disabled={busyId === notice.id || notice.status === "escalated"}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-[10px] font-bold text-red-800 hover:bg-red-100 disabled:opacity-50"
                              >
                                <Ban className="h-3 w-3" />
                                Escalate
                              </button>
                            </>
                          )}
                          {notice.status === "sent" && (
                            <button
                              type="button"
                              onClick={() =>
                                void patchNotice(notice.id, { status: "vacated" })
                              }
                              disabled={busyId === notice.id}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              <Undo2 className="h-3 w-3" />
                              Mark Vacated
                            </button>
                          )}
                          {closed && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-400">
                              <Droplets className="h-3 w-3" />
                              Closed
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
