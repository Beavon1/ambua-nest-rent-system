"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  CreditCard,
  Droplets,
  Loader2,
  MessageCircle,
  Pencil,
  Save,
  Send,
  X,
} from "lucide-react";
import {
  buildWaterReminderMessage,
  billingMonthLabel,
  formatAmount,
  money,
  resolveWaterPaybill,
  selectWaterReminderCandidates,
  waterTemplateName,
  waterTotalDue,
  type WaterReminderType,
} from "@/lib/water-billing";
import { formatKES, getCurrentPeriod } from "@/lib/format";

export interface WaterTenantSummary {
  id: string;
  fullName: string;
  unitNumber: string;
  plotId: string;
  plotName: string;
  phone: string;
  status: string;
  currentWaterBill: number;
  waterArrears: number;
  /** Unit-level water account override; blank = use the plot default. */
  waterAccountNo: string;
  /** The owning plot's water Paybill settings. */
  plotWaterPaybillBusinessNo: string;
  plotWaterPaybillAccountNo: string;
}

export interface WaterAgencyContact {
  name: string;
  displayName?: string;
  phone?: string;
  paybillNumber?: string;
}

interface ToastFn {
  (type: "success" | "error" | "info", message: string): void;
}

interface WindowStateResponse {
  withinWindow: boolean;
  channel: "text" | "template";
  reason: string;
  expiresAt: string;
  templates?: { waterReminder?: string };
}

interface ReminderResultRow {
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  plotName: string;
  reminderId: string;
  delivery: "sent" | "queued" | "failed";
  fallbackReason: string;
  waLinkTo: string;
  error: string;
  message: string;
  totalWaterDue: number;
}

/** Clipboard write with a legacy fallback for non-secure contexts. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the textarea path
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function agencyLabel(agency: WaterAgencyContact): string {
  return agency.displayName?.trim()
    ? `${agency.name} (${agency.displayName})`
    : agency.name;
}

const PAYBILL_SOURCE_LABELS: Record<string, string> = {
  tenant: "unit override",
  plot: "plot default",
  agency: "agency paybill",
  unit: "unit number fallback",
  none: "not set",
};

function parseAmount(value: string): number {
  const cleaned = (value ?? "").replace(/[^0-9.]/g, "");
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100) / 100;
}

/* ------------------------------------------------------------------------- */
/* Row / card quick action                                                    */
/* ------------------------------------------------------------------------- */

/**
 * The per-tenant "Water Bill / Arrears" action. The badge only appears when
 * money is actually owed, so a clean account stays quiet.
 */
export function WaterBillButton({
  tenant,
  onOpen,
}: {
  tenant: WaterTenantSummary;
  onOpen: (tenant: WaterTenantSummary) => void;
}) {
  const total = waterTotalDue(tenant.currentWaterBill, tenant.waterArrears);
  const owing = total > 0;

  return (
    <button
      type="button"
      onClick={() => onOpen(tenant)}
      title={
        owing
          ? `Water due ${money(total)} (bill ${money(tenant.currentWaterBill)} + arrears ${money(tenant.waterArrears)})`
          : "Enter this tenant's water bill"
      }
      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition ${
        owing
          ? "border-sky-200 bg-sky-50 text-sky-900 hover:bg-sky-100"
          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
      }`}
    >
      <Droplets className="h-3.5 w-3.5" />
      {owing ? `Water Due: ${formatKES(total)}` : "Water Bill"}
      {tenant.waterArrears > 0 && (
        <span className="rounded-full bg-amber-200 px-1.5 text-[10px] font-extrabold text-amber-900">
          Arrears
        </span>
      )}
    </button>
  );
}

/* ------------------------------------------------------------------------- */
/* Per-tenant drawer                                                          */
/* ------------------------------------------------------------------------- */

export function WaterBillingModal({
  tenant,
  agency,
  onClose,
  onSaved,
  onToast,
  canEditPlotPaybill = true,
}: {
  tenant: WaterTenantSummary;
  agency: WaterAgencyContact;
  onClose: () => void;
  onSaved?: () => void | Promise<void>;
  onToast: ToastFn;
  /** Plot-level Paybill edits are admin-only; unit overrides are not. */
  canEditPlotPaybill?: boolean;
}) {
  const [currentBill, setCurrentBill] = useState(String(tenant.currentWaterBill || 0));
  const [arrears, setArrears] = useState(String(tenant.waterArrears || 0));
  const [mode, setMode] = useState<WaterReminderType>(
    tenant.waterArrears > 0 ? "unsettled_arrears" : "new_bill"
  );
  const [billingMonth, setBillingMonth] = useState(getCurrentPeriod());
  const [dueDate, setDueDate] = useState("");
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState<"whatsapp" | "copied" | null>(null);
  const [windowInfo, setWindowInfo] = useState<WindowStateResponse | null>(null);
  // Live Paybill values: editable in place so the agent can tweak the account
  // before copying or sending, without leaving the drawer.
  const [businessNo, setBusinessNo] = useState(tenant.plotWaterPaybillBusinessNo || "");
  const [plotAccountNo, setPlotAccountNo] = useState(
    tenant.plotWaterPaybillAccountNo || ""
  );
  const [tenantAccountNo, setTenantAccountNo] = useState(tenant.waterAccountNo || "");
  const [editingPaybill, setEditingPaybill] = useState(false);
  const [savingPaybill, setSavingPaybill] = useState(false);

  const currentBillValue = parseAmount(currentBill);
  const arrearsValue = parseAmount(arrears);
  const total = waterTotalDue(currentBillValue, arrearsValue);

  const paybill = useMemo(
    () =>
      resolveWaterPaybill({
        plotBusinessNo: businessNo || agency.paybillNumber,
        plotAccountNo,
        tenantAccountNo,
        fallbackAccountLabel: tenant.unitNumber || tenant.fullName,
      }),
    [
      businessNo,
      plotAccountNo,
      tenantAccountNo,
      agency.paybillNumber,
      tenant.unitNumber,
      tenant.fullName,
    ]
  );

  const paybillDirty =
    (businessNo || "").trim() !== (tenant.plotWaterPaybillBusinessNo || "").trim() ||
    (plotAccountNo || "").trim() !== (tenant.plotWaterPaybillAccountNo || "").trim() ||
    (tenantAccountNo || "").trim() !== (tenant.waterAccountNo || "").trim();

  const message = useMemo(
    () =>
      buildWaterReminderMessage({
        reminderType: mode,
        tenantName: tenant.fullName,
        unitNumber: tenant.unitNumber,
        plotName: tenant.plotName,
        billingMonth,
        currentBill: currentBillValue,
        arrears: arrearsValue,
        dueDate,
        paybillBusinessNo: businessNo,
        paybillAccountNo: plotAccountNo,
        tenantAccountNo,
        paybillNumber: agency.paybillNumber,
        agencyName: agency.name,
        agencyPhone: agency.phone,
      }),
    [
      mode,
      tenant.fullName,
      tenant.unitNumber,
      tenant.plotName,
      billingMonth,
      currentBillValue,
      arrearsValue,
      dueDate,
      businessNo,
      plotAccountNo,
      tenantAccountNo,
      agency.paybillNumber,
      agency.name,
      agency.phone,
    ]
  );

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch(
          `/api/whatsapp/window?tenantId=${encodeURIComponent(tenant.id)}`,
          { cache: "no-store" }
        );
        if (!response.ok) return;
        const data = (await response.json()) as WindowStateResponse;
        if (!cancelled) setWindowInfo(data);
      } catch {
        if (!cancelled) setWindowInfo(null);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [tenant.id]);

  const refreshWorkspace = useCallback(async () => {
    if (onSaved) await onSaved();
  }, [onSaved]);

  /** Saves the tenant account override and/or the plot's Paybill defaults. */
  const persistPaybillEdits = useCallback(async (): Promise<boolean> => {
    setSavingPaybill(true);
    try {
      const tenantAccountChanged =
        (tenantAccountNo || "").trim() !== (tenant.waterAccountNo || "").trim();
      const plotChanged =
        (businessNo || "").trim() !==
          (tenant.plotWaterPaybillBusinessNo || "").trim() ||
        (plotAccountNo || "").trim() !==
          (tenant.plotWaterPaybillAccountNo || "").trim();

      if (tenantAccountChanged) {
        const response = await fetch(
          `/api/tenants/${encodeURIComponent(tenant.id)}/water-balance`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ waterAccountNo: tenantAccountNo }),
          }
        );
        if (!response.ok) {
          const data = (await response.json().catch(() => ({}))) as { error?: string };
          onToast("error", data.error || "Could not save the tenant water account.");
          return false;
        }
      }

      if (plotChanged && canEditPlotPaybill) {
        const response = await fetch(
          `/api/properties/${encodeURIComponent(tenant.plotId)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              waterPaybillBusinessNo: businessNo,
              waterPaybillAccountNo: plotAccountNo,
            }),
          }
        );
        if (!response.ok) {
          const data = (await response.json().catch(() => ({}))) as { error?: string };
          onToast("error", data.error || "Could not save the water Paybill settings.");
          return false;
        }
      }

      onToast(
        "success",
        `Water Paybill saved — business ${paybill.businessNo || "—"} / account ${
          paybill.accountNo || "—"
        }.`
      );
      setEditingPaybill(false);
      if (onSaved) await onSaved();
      return true;
    } catch {
      onToast("error", "Network error while saving the water Paybill.");
      return false;
    } finally {
      setSavingPaybill(false);
    }
  }, [
    tenant.id,
    tenant.plotId,
    tenant.waterAccountNo,
    tenant.plotWaterPaybillBusinessNo,
    tenant.plotWaterPaybillAccountNo,
    tenantAccountNo,
    businessNo,
    plotAccountNo,
    canEditPlotPaybill,
    paybill.businessNo,
    paybill.accountNo,
    onToast,
    onSaved,
  ]);

  const saveBalances = useCallback(async () => {
    setSaving(true);
    try {
      const response = await fetch(
        `/api/tenants/${encodeURIComponent(tenant.id)}/water-balance`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            currentWaterBill: currentBillValue,
            waterArrears: arrearsValue,
            billingMonth,
            waterAccountNo: tenantAccountNo,
          }),
        }
      );
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        settledReminders?: number;
      };
      if (!response.ok) {
        onToast("error", data.error || "Could not save the water balance.");
        return;
      }
      onToast(
        "success",
        data.settledReminders && data.settledReminders > 0
          ? `Water balance saved. ${data.settledReminders} reminder(s) marked settled.`
          : `Water balance saved — total due ${money(total)}.`
      );
      await refreshWorkspace();
    } catch {
      onToast("error", "Network error while saving the water balance.");
    } finally {
      setSaving(false);
    }
  }, [
    tenant.id,
    currentBillValue,
    arrearsValue,
    billingMonth,
    tenantAccountNo,
    total,
    onToast,
    refreshWorkspace,
  ]);

  const dispatchReminder = useCallback(
    async (channel: "whatsapp" | "copied") => {
      // Never send a reminder whose Paybill differs from the saved settings.
      if (paybillDirty && !(await persistPaybillEdits())) return;
      setSending(channel);
      try {
        const response = await fetch("/api/water-reminders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "single",
            reminderType: mode,
            tenantId: tenant.id,
            billingMonth,
            dueDate,
            currentBillAmount: currentBillValue,
            arrearsAmount: arrearsValue,
            deliveryChannel: channel,
            sendWhatsApp: channel === "whatsapp",
          }),
        });
        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
          results?: ReminderResultRow[];
        };
        if (!response.ok) {
          onToast("error", data.error || "Could not send the water reminder.");
          return;
        }
        const row = data.results?.[0];
        if (!row) {
          onToast("error", "The reminder was not recorded. Please retry.");
          return;
        }

        if (channel === "copied") {
          const copied = await copyTextToClipboard(row.message);
          onToast(
            copied ? "success" : "info",
            copied
              ? "Reminder copied and logged as delivered by copy."
              : "Reminder logged, but the clipboard was blocked — select the preview text and copy manually."
          );
        } else if (row.delivery === "sent") {
          onToast("success", `WhatsApp reminder sent to ${tenant.fullName}.`);
        } else if (row.delivery === "queued") {
          onToast(
            "info",
            "Message logged and queued — open the WhatsApp link to deliver it."
          );
          if (row.waLinkTo) {
            window.open(
              `https://wa.me/${row.waLinkTo}?text=${encodeURIComponent(row.message)}`,
              "_blank",
              "noopener,noreferrer"
            );
          }
        } else {
          onToast("error", row.error || "WhatsApp delivery failed.");
        }
        await refreshWorkspace();
      } catch {
        onToast("error", "Network error while sending the water reminder.");
      } finally {
        setSending(null);
      }
    },
    [
      mode,
      tenant.id,
      tenant.fullName,
      billingMonth,
      dueDate,
      currentBillValue,
      arrearsValue,
      paybillDirty,
      persistPaybillEdits,
      onToast,
      refreshWorkspace,
    ]
  );

  const channelHint = windowInfo
    ? windowInfo.withinWindow
      ? "Tenant replied in the last 24 hours — the full message is sent as free-form text."
      : `Outside the 24-hour window — Meta requires the approved template “${windowInfo.templates?.waterReminder ?? waterTemplateName()}”.`
    : "Checking the 24-hour reply window…";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50/80 p-5">
          <div>
            <h3 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
              <Droplets className="h-4 w-4 text-sky-600" />
              Water Bill &amp; Arrears — {tenant.fullName}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Unit {tenant.unitNumber} · {tenant.plotName} ·{" "}
              {tenant.phone || "no phone on file"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
            aria-label="Close water billing panel"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid flex-1 gap-5 overflow-y-auto p-5 lg:grid-cols-2">
          {/* ---------- inputs ---------- */}
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                  Current month water bill (KES)
                </span>
                <input
                  value={currentBill}
                  onChange={(event) => setCurrentBill(event.target.value)}
                  inputMode="decimal"
                  className="font-numeric mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 focus:outline-none"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                  Unsettled water arrears (KES)
                </span>
                <input
                  value={arrears}
                  onChange={(event) => setArrears(event.target.value)}
                  inputMode="decimal"
                  className="font-numeric mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 focus:outline-none"
                />
              </label>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-sky-200 bg-sky-50 px-3 py-2">
              <span className="text-xs font-bold tracking-wide text-sky-900 uppercase">
                Total water due
              </span>
              <span className="font-numeric text-lg font-extrabold text-sky-900">
                {money(total)}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                  Billing month
                </span>
                <input
                  type="month"
                  value={billingMonth}
                  onChange={(event) => setBillingMonth(event.target.value)}
                  className="font-numeric mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 focus:outline-none"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                  Due date (blank = month end)
                </span>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(event) => setDueDate(event.target.value)}
                  className="font-numeric mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 focus:outline-none"
                />
              </label>
            </div>

            <div>
              <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                Reminder type
              </span>
              <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setMode("new_bill")}
                  className={`rounded-xl border px-3 py-2 text-left text-xs font-bold transition ${
                    mode === "new_bill"
                      ? "border-emerald-500 bg-emerald-50 text-emerald-900"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  Pay Current Water Bill
                  <span className="mt-0.5 block text-[10px] font-medium text-slate-500">
                    Bill + carried-forward arrears
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode("unsettled_arrears")}
                  className={`rounded-xl border px-3 py-2 text-left text-xs font-bold transition ${
                    mode === "unsettled_arrears"
                      ? "border-amber-500 bg-amber-50 text-amber-900"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  Unsettled Water Arrears
                  <span className="mt-0.5 block text-[10px] font-medium text-slate-500">
                    Urgent: highlights the arrears
                  </span>
                </button>
              </div>
            </div>

            {/* Paybill the tenant will actually pay into */}
            <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1 text-[10px] font-bold tracking-wide text-sky-800 uppercase">
                    <CreditCard className="h-3 w-3" />
                    Water Paybill
                  </p>
                  <p className="font-numeric mt-0.5 text-xs font-extrabold text-slate-900">
                    Business {paybill.businessNo || "—"} · Account{" "}
                    {paybill.accountNo || "—"}
                  </p>
                  <p className="text-[10px] text-slate-500">
                    Business: {PAYBILL_SOURCE_LABELS[paybill.businessSource] ?? "—"} ·
                    Account: {PAYBILL_SOURCE_LABELS[paybill.accountSource] ?? "—"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingPaybill((value) => !value)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-sky-200 bg-white px-2 py-1 text-[10px] font-bold text-sky-900 hover:bg-sky-100"
                >
                  <Pencil className="h-3 w-3" />
                  {editingPaybill ? "Close" : "Edit Account / Paybill"}
                </button>
              </div>

              {editingPaybill && (
                <div className="mt-2 space-y-2">
                  <div className="grid gap-2 sm:grid-cols-3">
                    <label className="block">
                      <span className="text-[9px] font-bold tracking-wide text-slate-500 uppercase">
                        Tenant account override
                      </span>
                      <input
                        value={tenantAccountNo}
                        onChange={(event) =>
                          setTenantAccountNo(event.target.value.slice(0, 100))
                        }
                        placeholder="blank = plot default"
                        className="font-numeric mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-bold text-slate-900 focus:border-sky-500 focus:outline-none"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[9px] font-bold tracking-wide text-slate-500 uppercase">
                        Plot business no
                      </span>
                      <input
                        value={businessNo}
                        onChange={(event) =>
                          setBusinessNo(event.target.value.slice(0, 50))
                        }
                        placeholder={agency.paybillNumber || "Agency Paybill number"}
                        disabled={!canEditPlotPaybill}
                        inputMode="numeric"
                        className="font-numeric mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-bold text-slate-900 focus:border-sky-500 focus:outline-none"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[9px] font-bold tracking-wide text-slate-500 uppercase">
                        Plot default account
                      </span>
                      <input
                        value={plotAccountNo}
                        onChange={(event) =>
                          setPlotAccountNo(event.target.value.slice(0, 100))
                        }
                        placeholder="tenant unit if blank"
                        disabled={!canEditPlotPaybill}
                        className="font-numeric mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-bold text-slate-900 focus:border-sky-500 focus:outline-none"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[10px] text-slate-500">
                      {canEditPlotPaybill
                        ? "Saved to the plot's Paybill settings (and this unit's account). Sending saves automatically."
                        : "Only the agency admin can change the plot Paybill; the unit account override above is yours to edit. Sending saves automatically."}
                    </p>
                    <button
                      type="button"
                      onClick={() => void persistPaybillEdits()}
                      disabled={savingPaybill || !paybillDirty}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#064E3B] px-2.5 py-1 text-[10px] font-bold text-white hover:bg-[#047857] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {savingPaybill ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Save className="h-3 w-3" />
                      )}
                      Save Paybill
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600">
              {channelHint}
              {windowInfo?.expiresAt && windowInfo.withinWindow && (
                <span className="mt-1 block text-slate-500">
                  Window closes{" "}
                  {new Date(windowInfo.expiresAt).toLocaleString("en-KE")}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => void saveBalances()}
              disabled={saving || sending !== null}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              Save Water Balances
            </button>
          </div>

          {/* ---------- preview ---------- */}
          <div className="flex min-h-0 flex-col">
            <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
              Message preview
            </span>
            <pre className="mt-1 flex-1 overflow-auto rounded-xl border border-slate-200 bg-white p-3 text-[11px] leading-relaxed whitespace-pre-wrap text-slate-800">
{message}
            </pre>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => void dispatchReminder("copied")}
                disabled={sending !== null}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {sending === "copied" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                Copy Reminder
              </button>
              <button
                type="button"
                onClick={() => void dispatchReminder("whatsapp")}
                disabled={sending !== null || !tenant.phone}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#064E3B] px-3 py-2 text-xs font-bold text-white hover:bg-[#047857] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {sending === "whatsapp" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Send via WhatsApp
              </button>
            </div>
            {!tenant.phone && (
              <p className="mt-2 flex items-start gap-1.5 text-[11px] font-semibold text-amber-700">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5" />
                No phone number on file — add one under Tenants, or deliver the
                copy by hand.
              </p>
            )}
            {total > 0 && (
              <p className="mt-2 text-[11px] text-slate-500">
                Billing month: {billingMonthLabel(billingMonth)} · Bill{" "}
                {formatKES(currentBillValue)} · Arrears {formatKES(arrearsValue)}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Bulk panel                                                                 */
/* ------------------------------------------------------------------------- */

export function BulkWaterRemindersPanel({
  tenants,
  plots,
  agency,
  onToast,
  onChanged,
}: {
  tenants: WaterTenantSummary[];
  plots: {
    id: string;
    name: string;
    waterPaybillBusinessNo?: string;
    waterPaybillAccountNo?: string;
  }[];
  agency: WaterAgencyContact;
  onToast: ToastFn;
  onChanged?: () => void | Promise<void>;
}) {
  const [plotId, setPlotId] = useState("");
  const [mode, setMode] = useState<WaterReminderType>("unsettled_arrears");
  const [billingMonth, setBillingMonth] = useState(getCurrentPeriod());
  const [dueDate, setDueDate] = useState("");
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<ReminderResultRow[]>([]);

  const candidates = useMemo(() => {
    const scoped = plotId
      ? tenants.filter((tenant) => tenant.plotId === plotId)
      : tenants;
    return selectWaterReminderCandidates(scoped);
  }, [tenants, plotId]);

  const totalOutstanding = candidates.reduce(
    (sum, tenant) => sum + waterTotalDue(tenant.currentWaterBill, tenant.waterArrears),
    0
  );

  const selectedPlotName =
    plots.find((plot) => plot.id === plotId)?.name ?? "All properties";

  const sendBulk = useCallback(async () => {
    setSending(true);
    setResults([]);
    try {
      const response = await fetch("/api/water-reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "bulk",
          reminderType: mode,
          plotId,
          billingMonth,
          dueDate,
          deliveryChannel: "whatsapp",
          sendWhatsApp: true,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        summary?: { total: number; sent: number; queued: number; failed: number };
        results?: ReminderResultRow[];
      };
      if (!response.ok) {
        onToast("error", data.error || "Bulk water reminders failed.");
        return;
      }
      setResults(data.results ?? []);
      const summary = data.summary;
      if (summary) {
        onToast(
          summary.failed > 0 ? "info" : "success",
          `Water reminders — ${summary.total} tenant(s): ${summary.sent} delivered, ${summary.queued} queued, ${summary.failed} failed.`
        );
      }
      if (onChanged) await onChanged();
    } catch {
      onToast("error", "Network error while sending bulk water reminders.");
    } finally {
      setSending(false);
    }
  }, [mode, plotId, billingMonth, dueDate, onToast, onChanged]);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <Droplets className="h-4 w-4 text-sky-600" />
              Send Bulk Water Reminders
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              {agencyLabel(agency)} · reminds every tenant with a water balance in
              the chosen property
            </p>
          </div>
          <span className="font-numeric rounded-full bg-sky-50 px-3 py-1 text-xs font-bold text-sky-900">
            {candidates.length} tenant(s) · {formatKES(totalOutstanding)}
          </span>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block">
            <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
              Property
            </span>
            <select
              value={plotId}
              onChange={(event) => setPlotId(event.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 focus:outline-none"
            >
              <option value="">All properties in scope</option>
              {plots.map((plot) => (
                <option key={plot.id} value={plot.id}>
                  {plot.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
              Reminder type
            </span>
            <select
              value={mode}
              onChange={(event) => setMode(event.target.value as WaterReminderType)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 focus:outline-none"
            >
              <option value="unsettled_arrears">Unsettled water arrears</option>
              <option value="new_bill">New water bill</option>
            </select>
          </label>

          <label className="block">
            <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
              Billing month
            </span>
            <input
              type="month"
              value={billingMonth}
              onChange={(event) => setBillingMonth(event.target.value)}
              className="font-numeric mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 focus:outline-none"
            />
          </label>

          <label className="block">
            <span className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
              Due date (blank = month end)
            </span>
            <input
              type="date"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              className="font-numeric mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 focus:outline-none"
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void sendBulk()}
            disabled={sending || candidates.length === 0}
            className="inline-flex items-center gap-2 rounded-xl bg-[#064E3B] px-4 py-2 text-xs font-bold text-white hover:bg-[#047857] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {sending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            Send to {candidates.length} tenant(s) — {selectedPlotName}
          </button>
          <p className="text-[11px] text-slate-500">
            Paybill:{" "}
            <span className="font-numeric font-bold text-slate-700">
              {(plots.find((plot) => plot.id === plotId)?.waterPaybillBusinessNo ||
                agency.paybillNumber ||
                "not set")}
            </span>{" "}
            · Account:{" "}
            <span className="font-numeric font-bold text-slate-700">
              {plots.find((plot) => plot.id === plotId)?.waterPaybillAccountNo ||
                "each tenant's own / unit number"}
            </span>
            . Each message follows the 24-hour window rule: free-form text inside
            it, approved template outside it.
          </p>
        </div>
      </div>

      {candidates.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="border-b border-slate-200 px-5 py-3">
            <h4 className="text-xs font-extrabold tracking-wide text-slate-700 uppercase">
              Tenants who will be reminded — {selectedPlotName}
            </h4>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                <tr>
                  <th className="px-5 py-2.5">Unit</th>
                  <th className="px-4 py-2.5">Tenant</th>
                  <th className="px-4 py-2.5">Property</th>
                  <th className="px-4 py-2.5 text-right">Current bill</th>
                  <th className="px-4 py-2.5 text-right">Arrears</th>
                  <th className="px-5 py-2.5 text-right">Total due</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {candidates.map((tenant) => (
                  <tr key={tenant.id} className="hover:bg-slate-50/70">
                    <td className="font-numeric px-5 py-2.5 font-bold text-slate-900">
                      {tenant.unitNumber}
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-slate-800">
                      {tenant.fullName}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">{tenant.plotName}</td>
                    <td className="font-numeric px-4 py-2.5 text-right text-slate-700">
                      {formatKES(tenant.currentWaterBill)}
                    </td>
                    <td className="font-numeric px-4 py-2.5 text-right font-bold text-amber-700">
                      {tenant.waterArrears > 0 ? formatKES(tenant.waterArrears) : "—"}
                    </td>
                    <td className="font-numeric px-5 py-2.5 text-right font-extrabold text-slate-900">
                      {formatKES(
                        waterTotalDue(tenant.currentWaterBill, tenant.waterArrears)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {results.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="border-b border-slate-200 px-5 py-3">
            <h4 className="text-xs font-extrabold tracking-wide text-slate-700 uppercase">
              Last bulk send — {results.length} tenant(s)
            </h4>
          </div>
          <ul className="divide-y divide-slate-100">
            {results.map((row) => (
              <li
                key={`${row.reminderId}-${row.tenantId}`}
                className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-xs"
              >
                <span className="font-semibold text-slate-800">
                  {row.tenantName}{" "}
                  <span className="font-numeric text-slate-500">
                    (Unit {row.unitNumber})
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="font-numeric font-bold text-slate-700">
                    {formatKES(row.totalWaterDue)}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                      row.delivery === "sent"
                        ? "bg-emerald-50 text-emerald-700"
                        : row.delivery === "queued"
                        ? "bg-amber-50 text-amber-800"
                        : "bg-red-50 text-red-700"
                    }`}
                  >
                    {row.delivery}
                  </span>
                  {row.delivery === "queued" && row.waLinkTo && (
                    <a
                      href={`https://wa.me/${row.waLinkTo}?text=${encodeURIComponent(row.message)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800"
                    >
                      <MessageCircle className="h-3 w-3" />
                      Open WhatsApp
                    </a>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
