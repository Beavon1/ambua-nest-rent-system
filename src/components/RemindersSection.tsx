"use client";

import React, { useState } from "react";
import {
  BellRing,
  CalendarClock,
  CheckCircle2,
  Play,
  Eye,
  Save,
  MessageSquare,
  Smartphone,
  Clock,
  AlertCircle,
  PauseCircle,
} from "lucide-react";
import type {
  Agency,
  ReminderRunItem,
  ReminderScheduleItem,
  TenantLedgerItem,
} from "@/lib/types";
import {
  formatKES,
  formatPeriodLabel,
  formatShortDate,
} from "@/lib/format";
import { ReminderLadderCard } from "./ReminderLadderCard";
import {
  getScheduledReminderDates,
  type ReminderSlot,
} from "@/lib/reminders";

interface PreviewTenantItem {
  tenantId: string;
  plotName: string;
  unitNumber: string;
  fullName: string;
  phone: string;
  balanceForPeriod: number;
  body: string;
  whatsappUrl: string;
  smsUrl: string;
}

interface RemindersSectionProps {
  agency: Agency;
  billingPeriod: string;
  tenants: TenantLedgerItem[];
  schedule: ReminderScheduleItem;
  runs: ReminderRunItem[];
  canEditLadder: boolean;
  onRefresh: () => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

export function RemindersSection(props: RemindersSectionProps) {
  return (
    <div className="space-y-5">
      <ReminderLadderCard
        ladder={props.schedule.ladder}
        plansActive={
          props.tenants.filter(
            (tenant) => tenant.paymentPlanActive && (tenant.status === "active" || tenant.status === "notice")
          ).length
        }
        canEdit={props.canEditLadder}
        onSaved={props.onRefresh}
      />
      <RemindersSectionInner
        key={`${props.schedule.id}-${props.schedule.lastRunAt}`}
        {...props}
      />
    </div>
  );
}

function RemindersSectionInner({
  agency,
  billingPeriod,
  tenants,
  schedule,
  runs,
  onRefresh,
  onToast,
}: RemindersSectionProps) {
  const [form, setForm] = useState<ReminderScheduleItem>(schedule);
  const [selectedSlot, setSelectedSlot] = useState<ReminderSlot>("day_5");
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [previews, setPreviews] = useState<PreviewTenantItem[] | null>(null);
  const [previewSlotLabel, setPreviewSlotLabel] = useState<string>("");

  const dates = getScheduledReminderDates(billingPeriod);
  const activeTenants = tenants.filter(
    (t) => t.status === "active" || t.status === "notice"
  );
  const dueTenants = activeTenants.filter((t) => t.balanceForPeriod > 0);
  const paidTenants = activeTenants.filter((t) => t.balanceForPeriod <= 0);

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/reminders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agencyId: agency.id,
          enabled: form.enabled,
          sendLastDay: form.sendLastDay,
          sendDay5: form.sendDay5,
          sendDay10: form.sendDay10,
          stopWhenPaid: form.stopWhenPaid,
          defaultChannel: form.defaultChannel,
          templateLastDay: form.templateLastDay,
          templateDay5: form.templateDay5,
          templateDay10: form.templateDay10,
        }),
      });
      if (!res.ok) throw new Error("Failed to save schedule.");
      onToast(
        "success",
        "Automated rent reminder schedule saved (Last Day, 5th & 10th until paid)."
      );
      await onRefresh();
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const handleRunOrPreview = async (dryRun: boolean) => {
    setRunning(true);
    try {
      const res = await fetch("/api/reminders/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agencyId: agency.id,
          billingPeriod,
          scheduleSlot: selectedSlot,
          triggerMode: dryRun ? "preview" : "manual",
          dryRun,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Reminder execution failed");
      setPreviews(json.previews || []);
      setPreviewSlotLabel(
        selectedSlot === "last_day"
          ? "Last Day of Month"
          : selectedSlot === "day_5"
          ? "5th of Month"
          : "10th of Month"
      );
      if (dryRun) {
        onToast(
          "info",
          `Preview ready: ${json.tenantsDue} tenants due · ${json.tenantsSkippedPaid} paid tenants skipped.`
        );
      } else {
        onToast(
          "success",
          `Reminder batch logged for ${json.previews?.length ?? 0} due tenants! Paid tenants stopped automatically.`
        );
        await onRefresh();
      }
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "Execution failed");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="rounded-2xl border border-emerald-900/15 bg-gradient-to-r from-forest via-accent to-collected p-5 text-white shadow-sm">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase">
              <BellRing className="h-3.5 w-3.5 text-amber-300" />
              Automated Monthly Reminder Engine
            </span>
            <h2 className="mt-2 text-xl font-extrabold tracking-tight">
              Rent Reminders — Last Day, 5th & 10th Until Paid
            </h2>
            <p className="mt-0.5 text-xs text-emerald-100/90">
              Period: <strong>{formatPeriodLabel(billingPeriod)}</strong> ·
              Next Scheduled Window: <strong>{dates.nextScheduledLabel}</strong>{" "}
              · Automatically stops once tenant balance hits KES 0.
            </p>
          </div>

          <div className="flex flex-wrap gap-2 text-xs">
            <div className="rounded-xl bg-white/15 px-3.5 py-2 backdrop-blur-xs">
              <p className="text-[10px] font-bold text-amber-200 uppercase">
                Due (Active)
              </p>
              <p className="font-numeric text-lg font-extrabold">
                {dueTenants.length}
              </p>
            </div>
            <div className="rounded-xl bg-white/15 px-3.5 py-2 backdrop-blur-xs">
              <p className="text-[10px] font-bold text-emerald-200 uppercase">
                Paid (Stopped)
              </p>
              <p className="font-numeric text-lg font-extrabold">
                {paidTenants.length}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* 3 Scheduled Checkpoints + Manual Trigger / Dry-Run Controls */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {(
          [
            {
              slot: "last_day" as const,
              title: "1. Last Day of Month",
              date: dates.lastDayOfMonth,
              enabled: form.sendLastDay,
              desc: "Gentle end-of-month rent opening notice before cycle begins.",
            },
            {
              slot: "day_5" as const,
              title: "2. 5th of Every Month",
              date: dates.day5OfMonth,
              enabled: form.sendDay5,
              desc: "Sent to tenants with a balance whose plot's due day has come.",
            },
            {
              slot: "day_10" as const,
              title: "3. 10th of Every Month",
              date: dates.day10OfMonth,
              enabled: form.sendDay10,
              desc: "Follow-up for unpaid rent. Plots with a later due day are left out.",
            },
          ] as const
        ).map((card) => {
          const isSelected = selectedSlot === card.slot;
          return (
            <button
              key={card.slot}
              type="button"
              onClick={() => setSelectedSlot(card.slot)}
              className={`rounded-2xl border p-4 text-left transition ${
                isSelected
                  ? "border-forest bg-emerald-50/60 ring-2 ring-forest/20"
                  : "border-slate-200 bg-white hover:border-emerald-300"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                  <CalendarClock className="h-4 w-4 text-emerald-700" />
                  {card.title}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                    card.enabled
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {card.enabled ? "Active" : "Paused"}
                </span>
              </div>
              <p className="font-numeric mt-2 text-xs font-bold text-emerald-800">
                Scheduled: {formatShortDate(card.date)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">{card.desc}</p>
            </button>
          );
        })}
      </div>

      {/* Test / Preview & Manual Run Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
        <div className="text-xs text-amber-950">
          <p className="font-extrabold">
            Manual Trigger & Preview Controls (Selected:{" "}
            {selectedSlot === "last_day"
              ? "Last Day of Month"
              : selectedSlot === "day_5"
              ? "5th of Month"
              : "10th of Month"}
            )
          </p>
          <p className="mt-0.5 text-amber-900/80">
            Will evaluate <strong>{activeTenants.length}</strong> active
            tenants, target <strong>{dueTenants.length}</strong> due tenant
            {dueTenants.length === 1 ? "" : "s"}, and skip{" "}
            <strong>{paidTenants.length}</strong> already paid.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunOrPreview(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-white px-4 py-2 text-xs font-bold text-amber-900 hover:bg-amber-50 disabled:opacity-50"
          >
            <Eye className="h-3.5 w-3.5" />
            Dry-Run Preview
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunOrPreview(false)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-forest px-4 py-2 text-xs font-bold text-white hover:bg-collected disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {running ? "Running…" : "Trigger & Log Reminder Batch"}
          </button>
        </div>
      </div>

      {/* Live Preview Results with Quick WhatsApp / SMS Launch */}
      {previews && (
        <section className="overflow-hidden rounded-2xl border border-emerald-200 bg-white shadow-xs">
          <div className="flex items-center justify-between border-b border-emerald-100 bg-emerald-50/70 px-5 py-3">
            <h3 className="text-xs font-extrabold text-emerald-950 uppercase">
              Reminder Dispatch Queue — {previewSlotLabel} ({previews.length}{" "}
              Due Tenants)
            </h3>
            <button
              type="button"
              onClick={() => setPreviews(null)}
              className="text-xs font-semibold text-emerald-800 hover:underline"
            >
              Hide Preview
            </button>
          </div>
          {previews.length === 0 ? (
            <div className="flex items-center justify-center gap-2 p-6 text-xs font-semibold text-emerald-700">
              <CheckCircle2 className="h-4 w-4" />
              All active tenants have cleared their rent for{" "}
              {formatPeriodLabel(billingPeriod)}! Zero reminders needed.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {previews.map((item) => (
                <div
                  key={item.tenantId}
                  className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-numeric rounded bg-slate-100 px-2 py-0.5 font-bold text-slate-800">
                        {item.unitNumber}
                      </span>
                      <span className="font-bold text-slate-900">
                        {item.fullName}
                      </span>
                      <span className="text-slate-500">· {item.plotName}</span>
                      <span className="font-numeric font-extrabold text-red-600">
                        Due: {formatKES(item.balanceForPeriod, agency.currency)}
                      </span>
                    </div>
                    <p className="text-[11px] leading-relaxed text-slate-600">
                      {item.body}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <a
                      href={item.whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      WhatsApp
                    </a>
                    <a
                      href={item.smsUrl}
                      className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
                    >
                      <Smartphone className="h-3.5 w-3.5" />
                      SMS
                    </a>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Tenant Due vs Paid Reminder Status Matrix */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h3 className="text-sm font-bold text-slate-900">
            Tenant Reminder Eligibility — {formatPeriodLabel(billingPeriod)}
          </h3>
          <p className="text-xs text-slate-500">
            Tenants with balance &gt; 0 remain scheduled on Last Day / 5th /
            10th. Paid tenants automatically switch to{" "}
            <strong>Reminders Stopped</strong>.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold text-slate-500 uppercase">
              <tr>
                <th className="px-5 py-2.5">Plot & Unit</th>
                <th className="px-4 py-2.5">Tenant</th>
                <th className="px-4 py-2.5 text-right">Balance</th>
                <th className="px-4 py-2.5">Reminder Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {activeTenants.map((t) => {
                const isDue = t.balanceForPeriod > 0;
                return (
                  <tr key={t.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-2.5">
                      <span className="font-numeric font-bold text-slate-900">
                        {t.unitNumber}
                      </span>
                      <span className="ml-2 text-slate-500">{t.plotName}</span>
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-slate-800">
                      {t.fullName}
                    </td>
                    <td
                      className={`font-numeric px-4 py-2.5 text-right font-bold ${
                        isDue ? "text-red-600" : "text-emerald-700"
                      }`}
                    >
                      {formatKES(Math.max(0, t.balanceForPeriod), agency.currency)}
                    </td>
                    <td className="px-4 py-2.5">
                      {isDue ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-900 ring-1 ring-amber-200">
                          <AlertCircle className="h-3 w-3 text-amber-600" />
                          Due — Scheduled (Last Day / 5th / 10th)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 ring-1 ring-emerald-200">
                          <PauseCircle className="h-3 w-3 text-emerald-600" />
                          Paid — Reminders Stopped
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Schedule Settings & Run Logs */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <form
          onSubmit={handleSaveSchedule}
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">
              Schedule Rules & Message Templates
            </h3>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-forest px-3.5 py-1.5 text-xs font-bold text-white hover:bg-collected"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? "Saving…" : "Save Rules"}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <label className="flex items-center gap-2 rounded-xl bg-slate-50 p-2.5 font-semibold">
              <input
                type="checkbox"
                checked={form.sendLastDay}
                onChange={(e) =>
                  setForm({ ...form, sendLastDay: e.target.checked })
                }
                className="accent-forest"
              />
              Last Day of Month
            </label>
            <label className="flex items-center gap-2 rounded-xl bg-slate-50 p-2.5 font-semibold">
              <input
                type="checkbox"
                checked={form.sendDay5}
                onChange={(e) =>
                  setForm({ ...form, sendDay5: e.target.checked })
                }
                className="accent-forest"
              />
              5th of Month
            </label>
            <label className="flex items-center gap-2 rounded-xl bg-slate-50 p-2.5 font-semibold">
              <input
                type="checkbox"
                checked={form.sendDay10}
                onChange={(e) =>
                  setForm({ ...form, sendDay10: e.target.checked })
                }
                className="accent-forest"
              />
              10th of Month
            </label>
            <label className="flex items-center gap-2 rounded-xl bg-emerald-50 p-2.5 font-semibold text-emerald-900">
              <input
                type="checkbox"
                checked={form.stopWhenPaid}
                onChange={(e) =>
                  setForm({ ...form, stopWhenPaid: e.target.checked })
                }
                className="accent-forest"
              />
              Auto-Stop Once Paid
            </label>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-600">
              Last Day Template
            </label>
            <textarea
              rows={2}
              value={form.templateLastDay}
              onChange={(e) =>
                setForm({ ...form, templateLastDay: e.target.value })
              }
              className="w-full rounded-xl border border-slate-300 p-2.5 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-600">
              5th of Month Template
            </label>
            <textarea
              rows={2}
              value={form.templateDay5}
              onChange={(e) =>
                setForm({ ...form, templateDay5: e.target.value })
              }
              className="w-full rounded-xl border border-slate-300 p-2.5 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-600">
              10th of Month Template
            </label>
            <textarea
              rows={2}
              value={form.templateDay10}
              onChange={(e) =>
                setForm({ ...form, templateDay10: e.target.value })
              }
              className="w-full rounded-xl border border-slate-300 p-2.5 text-xs"
            />
          </div>
        </form>

        {/* Reminder Execution Logs */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Clock className="h-4 w-4 text-slate-400" />
            Reminder Execution Audit Log ({runs.length})
          </h3>
          <div className="mt-4 divide-y divide-slate-100">
            {runs.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-400">
                No reminder batches triggered yet. Use &ldquo;Trigger & Log
                Reminder Batch&rdquo; above to test.
              </p>
            ) : (
              runs.map((run) => (
                <div key={run.id} className="space-y-1 py-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900 uppercase">
                        {run.scheduleSlot.replace("_", " ")}
                      </span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 uppercase">
                        {run.triggerMode}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-400">
                      {formatShortDate(run.createdAt)}
                    </span>
                  </div>
                  <p className="text-slate-700">{run.summary}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
