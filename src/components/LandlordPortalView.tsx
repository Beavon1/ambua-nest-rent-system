"use client";

import React, { useMemo, useState } from "react";
import {
  Building2,
  Printer,
  CheckCircle2,
  Stamp,
  Wallet,
  Percent,
  ArrowUpRight,
  AlertCircle,
  Landmark,
  FileText,
  FileSignature,
  Camera,
  Phone,
  MessageSquare,
  Bot,
  Receipt,
  ClipboardPaste,
} from "lucide-react";
import type {
  AgreementItem,
  PlotSummary,
  RemittanceItem,
  WorkspacePayload,
} from "@/lib/types";
import {
  buildWhatsAppLink,
  formatKES,
  formatKESDecimal,
  formatPeriodLabel,
  formatPlotName,
  formatShortDate,
} from "@/lib/format";
import { OfficialStamp } from "./OfficialStamp";
import { BankMessagesSection } from "./BankMessagesSection";
import { BulkPasteCard } from "./BulkPasteCard";
import { NoticesSection } from "./NoticesSection";
import { InspectionSection } from "./InspectionSection";
import { WhatsAppAiSection } from "./WhatsAppAiSection";
import type { PaymentItem } from "@/lib/types";

type LandlordSubTab =
  | "portfolio"
  | "bank"
  | "agreements"
  | "inspections"
  | "notices"
  | "bulk"
  | "ai";

interface LandlordPortalViewProps {
  workspace: WorkspacePayload;
  billingPeriod: string;
  onOpenStatement: (plot: PlotSummary) => void;
  onOpenAgreement: (agreement: AgreementItem) => void;
  onOpenReceipt?: (payment: PaymentItem) => void;
  onRefresh: () => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

export function LandlordPortalView({
  workspace,
  billingPeriod,
  onOpenStatement,
  onOpenAgreement,
  onOpenReceipt,
  onRefresh,
  onToast,
}: LandlordPortalViewProps) {
  const landlords = useMemo(() => {
    const names = Array.from(
      new Set(workspace.plots.map((p) => p.landlordName).filter(Boolean))
    );
    return names.length > 0 ? names : ["Benedict Nyatangi"];
  }, [workspace.plots]);

  const [subTab, setSubTab] = useState<LandlordSubTab>("portfolio");
  const [pickedLandlord, setSelectedLandlord] = useState<string>(
    landlords[0] ?? "Benedict Nyatangi"
  );
  const selectedLandlord = landlords.includes(pickedLandlord)
    ? pickedLandlord
    : landlords[0] ?? "Benedict Nyatangi";
  const [selectedPlotId, setSelectedPlotId] = useState<string>("all");

  const landlordPlots = useMemo(
    () => workspace.plots.filter((p) => p.landlordName === selectedLandlord),
    [workspace.plots, selectedLandlord]
  );

  const visiblePlots = useMemo(
    () =>
      selectedPlotId === "all"
        ? landlordPlots
        : landlordPlots.filter((p) => p.id === selectedPlotId),
    [landlordPlots, selectedPlotId]
  );

  const visiblePlotIds = useMemo(
    () => new Set(visiblePlots.map((p) => p.id)),
    [visiblePlots]
  );

  const visibleTenants = useMemo(
    () => workspace.tenants.filter((t) => visiblePlotIds.has(t.plotId)),
    [workspace.tenants, visiblePlotIds]
  );

  const visibleRemittances = useMemo(
    () => workspace.remittances.filter((r) => visiblePlotIds.has(r.plotId)),
    [workspace.remittances, visiblePlotIds]
  );

  const visibleAgreements = useMemo(
    () => workspace.agreements.filter((a) => visiblePlotIds.has(a.plotId)),
    [workspace.agreements, visiblePlotIds]
  );

  const visibleNotices = useMemo(
    () => workspace.notices.filter((n) => visiblePlotIds.has(n.plotId)),
    [workspace.notices, visiblePlotIds]
  );

  const pendingLandlordStamps = visibleAgreements.filter(
    (a) => Boolean(a.agentStampedAt) && !a.landlordStampedAt
  ).length;

  const summary = useMemo(() => {
    const expected = visiblePlots.reduce((s, p) => s + p.expectedRent, 0);
    const collected = visiblePlots.reduce((s, p) => s + p.collectedRent, 0);
    const arrears = Math.max(0, expected - collected);
    const commission = Number(
      visiblePlots.reduce((s, p) => s + p.commissionAmount, 0).toFixed(2)
    );
    const netPayout = Number(Math.max(0, collected - commission).toFixed(2));
    const rate =
      expected > 0
        ? Math.min(100, Math.round((collected / expected) * 100))
        : 0;
    return { expected, collected, arrears, commission, netPayout, rate };
  }, [visiblePlots]);

  return (
    <div className="space-y-6">
      {/* Landlord Context Selector Banner */}
      <div className="rounded-2xl border border-emerald-900/15 bg-gradient-to-r from-[#064E3B] via-[#065F46] to-[#047857] p-5 text-white shadow-sm">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold tracking-wider text-emerald-100 uppercase">
              <Building2 className="h-3.5 w-3.5" />
              Landlord Portal View
            </span>
            <h2 className="mt-2 text-xl font-extrabold tracking-tight">
              {selectedLandlord} — Portfolio Summary
            </h2>
            <p className="text-xs text-emerald-100/90">
              Rent collections, 5% management commission, bank message
              cross-checking & stamped statements for{" "}
              <strong>{formatPeriodLabel(billingPeriod)}</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div>
              <label className="mb-1 block text-[10px] font-bold tracking-wider text-emerald-200 uppercase">
                Landlord
              </label>
              <select
                value={selectedLandlord}
                onChange={(e) => {
                  setSelectedLandlord(e.target.value);
                  setSelectedPlotId("all");
                }}
                className="rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs font-bold text-white backdrop-blur-xs focus:outline-none"
              >
                {landlords.map((l) => (
                  <option key={l} value={l} className="text-slate-900">
                    {l}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-bold tracking-wider text-emerald-200 uppercase">
                Property / Plot
              </label>
              <select
                value={selectedPlotId}
                onChange={(e) => setSelectedPlotId(e.target.value)}
                className="rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs font-bold text-white backdrop-blur-xs focus:outline-none"
              >
                <option value="all" className="text-slate-900">
                  All Plots ({landlordPlots.length})
                </option>
                {landlordPlots.map((p) => (
                  <option key={p.id} value={p.id} className="text-slate-900">
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* Landlord Sub-Navigation */}
      <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
        {(
          [
            {
              id: "portfolio" as const,
              label: "Portfolio & Statements",
              icon: Building2,
              badge: visiblePlots.length,
            },
            {
              id: "bank" as const,
              label: "Bank Messages (Verify)",
              icon: Landmark,
              badge: workspace.bankMessages.length,
            },
            {
              id: "agreements" as const,
              label: "Stamp Agreements",
              icon: FileText,
              badge: pendingLandlordStamps || visibleAgreements.length,
            },
            {
              id: "inspections" as const,
              label: "Move-In / Out Photos",
              icon: Camera,
              badge: workspace.inspections
                .filter((i) => visiblePlotIds.has(i.plotId))
                .reduce((s, i) => s + i.photos.length, 0),
            },
            {
              id: "notices" as const,
              label: "30-Day Notices",
              icon: FileSignature,
              badge: visibleNotices.length,
            },
            {
              id: "bulk" as const,
              label: "Bulk Paste",
              icon: ClipboardPaste,
              badge: 0,
            },
            {
              id: "ai" as const,
              label: "WhatsApp AI",
              icon: Bot,
              badge: 0,
            },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = subTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSubTab(item.id)}
              className={`tap-target inline-flex shrink-0 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                active
                  ? "border-forest bg-forest text-white shadow-xs"
                  : "border-hairline bg-card text-slate-700 hover:bg-group"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
              {item.badge > 0 && (
                <span
                  className={`font-numeric rounded-full px-1.5 py-0.5 text-[10px] ${
                    active
                      ? "bg-white/20 text-white"
                      : "bg-emerald-50 text-emerald-800"
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* SUB-TAB 1: PORTFOLIO & STATEMENTS */}
      {subTab === "portfolio" && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-2xl border border-hairline border-t-4 border-t-forest bg-card p-5 shadow-card">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold text-slate-500 uppercase">
                  Gross Expected
                </p>
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-forest/8 text-forest">
                  <Wallet className="h-4 w-4" />
                </span>
              </div>
              <p className="num mt-2 text-2xl font-extrabold text-slate-900">
                {formatKES(summary.expected, workspace.agency.currency)}
              </p>
              <p className="num mt-2 text-xs text-slate-500">
                {visibleTenants.filter((t) => t.status !== "vacated").length}{" "}
                active units
              </p>
            </div>

            <div className="rounded-2xl border border-hairline border-t-4 border-t-collected bg-card p-5 shadow-card">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold text-collected uppercase">
                  Total Collected
                </p>
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-collected-soft text-collected">
                  <CheckCircle2 className="h-4 w-4" />
                </span>
              </div>
              <p className="num mt-2 text-2xl font-extrabold text-forest">
                {formatKES(summary.collected, workspace.agency.currency)}
              </p>
              <p className="num mt-2 text-xs font-bold text-slate-600">
                {summary.rate}% collected · Arrears:{" "}
                <span className="text-arrears">
                  {formatKES(summary.arrears, workspace.agency.currency)}
                </span>
              </p>
            </div>

            <div className="rounded-2xl border border-hairline border-t-4 border-t-gold bg-card p-5 shadow-card">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold text-gold uppercase">
                  Management Commission
                </p>
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gold-soft text-gold">
                  <Percent className="h-4 w-4" />
                </span>
              </div>
              <p className="num mt-2 text-2xl font-extrabold text-gold">
                {formatKESDecimal(
                  summary.commission,
                  workspace.agency.currency
                )}
              </p>
              <p className="mt-2 text-xs text-slate-500">
                {(selectedLandlord || "Portfolio") +
                  " · " +
                  (workspace.agency.defaultCommissionRate ?? 5)}
                % fee · managed by {workspace.agency.name}
              </p>
            </div>

            <div className="rounded-2xl border border-forest border-t-4 border-t-gold bg-forest p-5 text-white shadow-card">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold text-emerald-200 uppercase">
                  Net Remittance to Landlord
                </p>
                <ArrowUpRight className="h-4 w-4 text-gold" />
              </div>
              <p className="num mt-2 text-2xl font-extrabold">
                {formatKESDecimal(summary.netPayout, workspace.agency.currency)}
              </p>
              <p className="mt-2 text-xs text-emerald-200">
                Payable for {formatPeriodLabel(billingPeriod)}
              </p>
            </div>
          </div>

          {/* Commission vs net payout — the owner's bottom line, in one bar */}
          <div className="rounded-2xl border border-hairline bg-card p-4 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <p className="font-bold text-slate-700">
                Collected {formatKES(summary.collected, workspace.agency.currency)}
              </p>
              <div className="flex items-center gap-3 text-[11px] font-semibold">
                <span className="inline-flex items-center gap-1 text-gold">
                  <span className="h-2 w-2 rounded-full bg-gold" />
                  Commission{" "}
                  {formatKESDecimal(summary.commission, workspace.agency.currency)}
                </span>
                <span className="inline-flex items-center gap-1 text-forest">
                  <span className="h-2 w-2 rounded-full bg-forest" />
                  Net{" "}
                  {formatKESDecimal(summary.netPayout, workspace.agency.currency)}
                </span>
              </div>
            </div>
            <div className="mt-2 flex h-2.5 w-full overflow-hidden rounded-full bg-hairline">
              <span
                className="h-full bg-gold"
                style={{
                  width: `${
                    summary.collected > 0
                      ? Math.min(
                          100,
                          (summary.commission / summary.collected) * 100
                        )
                      : 0
                  }%`,
                }}
              />
              <span className="h-full flex-1 bg-forest" />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {visiblePlots.map((plot) => {
              const remitted = visibleRemittances.find(
                (r) =>
                  r.plotId === plot.id && r.billingPeriod === billingPeriod
              );
              return (
                <div
                  key={plot.id}
                  className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-base font-extrabold text-slate-900">
                          {formatPlotName(plot.name)}
                        </h3>
                        <p className="text-xs text-slate-500">
                          {plot.location}
                        </p>
                      </div>
                      {remitted ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-extrabold text-emerald-900 uppercase">
                          <Stamp className="h-3 w-3" />
                          Remitted
                        </span>
                      ) : (
                        <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[10px] font-bold text-amber-800 uppercase">
                          Pending Payout
                        </span>
                      )}
                    </div>

                    <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 text-xs">
                      <div>
                        <p className="text-[10px] font-semibold text-slate-500 uppercase">
                          Collected
                        </p>
                        <p className="font-numeric font-bold text-emerald-700">
                          {formatKES(
                            plot.collectedRent,
                            workspace.agency.currency
                          )}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-semibold text-slate-500 uppercase">
                          Fee ({plot.commissionRate}%)
                        </p>
                        <p className="font-numeric font-bold text-amber-800">
                          {formatKESDecimal(
                            plot.commissionAmount,
                            workspace.agency.currency
                          )}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-semibold text-slate-500 uppercase">
                          Arrears
                        </p>
                        <p className="font-numeric font-bold text-red-600">
                          {formatKES(
                            plot.balanceArrears,
                            workspace.agency.currency
                          )}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-semibold text-slate-500 uppercase">
                          Net Payout
                        </p>
                        <p className="font-numeric font-extrabold text-slate-900">
                          {formatKESDecimal(
                            plot.netLandlordPayable,
                            workspace.agency.currency
                          )}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Itemised units with M-Pesa references */}
                  <div className="mt-3 overflow-hidden rounded-xl border border-hairline">
                    <div className="flex items-center justify-between bg-group px-3 py-1.5 text-[10px] font-bold tracking-wider text-slate-500 uppercase">
                      <span>Unit · Tenant</span>
                      <span>Paid · M-Pesa ref</span>
                    </div>
                    <div className="divide-y divide-hairline">
                      {visibleTenants.filter((t) => t.plotId === plot.id)
                        .length === 0 ? (
                        <p className="px-3 py-2.5 text-[11px] text-slate-400">
                          No units recorded for this plot.
                        </p>
                      ) : (
                        visibleTenants
                          .filter((t) => t.plotId === plot.id)
                          .map((t) => (
                            <div
                              key={t.id}
                              className="flex items-center justify-between gap-2 px-3 py-2 text-[11px]"
                            >
                              <span className="min-w-0 truncate">
                                <span className="num font-bold text-forest">
                                  {t.unitNumber}
                                </span>
                                <span className="text-slate-500">
                                  {" "}
                                  · {t.fullName}
                                </span>
                              </span>
                              <span className="num shrink-0 text-right">
                                <span
                                  className={
                                    t.balanceForPeriod > 0
                                      ? "font-bold text-arrears"
                                      : "font-bold text-collected"
                                  }
                                >
                                  {formatKES(
                                    t.paidForPeriod,
                                    workspace.agency.currency
                                  )}
                                </span>
                                <span className="ml-1 text-[10px] text-slate-400">
                                  {t.lastMpesaCode || "—"}
                                </span>
                              </span>
                            </div>
                          ))
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onOpenStatement(plot)}
                    className="tap-target mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-forest px-4 py-2.5 text-xs font-bold text-white transition hover:bg-accent"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    Print / Save Statement
                  </button>
                </div>
              );
            })}
          </div>

          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 className="text-base font-bold text-slate-900">
                Stamped Landlord Remittance & Payout Records (
                {visibleRemittances.length})
              </h3>
            </div>
            {visibleRemittances.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 p-8 text-center text-xs text-slate-400">
                <AlertCircle className="h-5 w-5" />
                <p>No stamped remittance payouts recorded yet.</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {visibleRemittances.map((rem: RemittanceItem) => (
                  <div
                    key={rem.id}
                    className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md bg-emerald-100 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-900">
                          {formatPlotName(rem.plotName)}
                        </span>
                        <span className="text-xs font-bold text-slate-700">
                          {formatPeriodLabel(rem.billingPeriod)}
                        </span>
                        {rem.referenceCode && (
                          <span className="font-numeric rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                            Ref: {rem.referenceCode}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600">
                        Remitted{" "}
                        <strong>{formatShortDate(rem.remittanceDate)}</strong>{" "}
                        via <strong>{rem.paymentMethod}</strong> · Net Sent:{" "}
                        <span className="font-numeric font-extrabold text-emerald-800">
                          {formatKESDecimal(
                            rem.netRemitted,
                            workspace.agency.currency
                          )}
                        </span>
                      </p>
                    </div>
                    <OfficialStamp
                      config={workspace.agency}
                      overrideFooter={
                        rem.stampLabel || "COLLECTED & REMITTED TO LANDLORD"
                      }
                      dateText={formatShortDate(rem.remittanceDate)}
                      compact
                    />
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Landlord Unit Ledger & Tenant Contacts Breakdown (with Phone Numbers Clearly Visible) */}
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Units, Rent Ledger & Tenant Contacts —{" "}
                  {formatPeriodLabel(billingPeriod)}
                </h3>
                <p className="text-xs text-slate-500">
                  All {visibleTenants.length} unit
                  {visibleTenants.length === 1 ? "" : "s"} in natural room order
                  with direct tenant phone numbers for landlord follow-up
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                  <tr>
                    <th className="px-5 py-3">Plot & Unit</th>
                    <th className="px-4 py-3">Tenant Name</th>
                    <th className="px-4 py-3">Tenant Phone</th>
                    <th className="px-4 py-3 text-right">Expected</th>
                    <th className="px-4 py-3 text-right">Collected</th>
                    <th className="px-4 py-3 text-right">Balance</th>
                    <th className="px-4 py-3">M-Pesa Ref</th>
                    <th className="px-5 py-3 text-right">Contact</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleTenants.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="px-6 py-10 text-center text-slate-400"
                      >
                        No units recorded for the selected plot(s).
                      </td>
                    </tr>
                  ) : (
                    visibleTenants.map((t) => (
                      <tr key={t.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3">
                          <span className="font-numeric inline-flex rounded-md bg-slate-100 px-2 py-0.5 font-extrabold text-slate-900">
                            {t.unitNumber}
                          </span>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {formatPlotName(t.plotName)}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-bold text-slate-900">
                            {t.fullName}
                          </p>
                          <span className="text-[10px] font-semibold text-slate-500 uppercase">
                            {t.status}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {t.phone ? (
                            <a
                              href={`tel:${t.phone.replace(/\s+/g, "")}`}
                              className="font-numeric inline-flex items-center gap-1.5 font-bold text-emerald-900 hover:underline"
                            >
                              <Phone className="h-3.5 w-3.5 text-emerald-600" />
                              {t.phone}
                            </a>
                          ) : (
                            <span className="text-slate-400">No phone</span>
                          )}
                        </td>
                        <td className="font-numeric px-4 py-3 text-right text-slate-700">
                          {formatKES(
                            t.expectedForPeriod,
                            workspace.agency.currency
                          )}
                        </td>
                        <td className="font-numeric px-4 py-3 text-right font-bold text-emerald-700">
                          {formatKES(
                            t.paidForPeriod,
                            workspace.agency.currency
                          )}
                        </td>
                        <td
                          className={`font-numeric px-4 py-3 text-right font-bold ${
                            t.balanceForPeriod > 0
                              ? "text-red-600"
                              : "text-emerald-700"
                          }`}
                        >
                          {formatKES(
                            Math.max(0, t.balanceForPeriod),
                            workspace.agency.currency
                          )}
                        </td>
                        <td className="font-numeric px-4 py-3 text-slate-500">
                          <div className="flex items-center gap-1.5">
                            <span>{t.lastMpesaCode || "—"}</span>
                            {onOpenReceipt && t.paidForPeriod > 0 && (() => {
                              const latestPay = workspace.payments.find(
                                (p) =>
                                  p.tenantId === t.id &&
                                  p.billingPeriod === billingPeriod
                              );
                              return latestPay ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenReceipt(latestPay)}
                                  title="View Stamped Receipt"
                                  className="rounded border border-emerald-200 bg-emerald-50 p-1 text-emerald-800 hover:bg-emerald-100"
                                >
                                  <Receipt className="h-3 w-3" />
                                </button>
                              ) : null;
                            })()}
                          </div>
                        </td>
                        <td className="px-5 py-3 text-right">
                          {t.phone ? (
                            <div className="inline-flex items-center gap-1">
                              <a
                                href={`tel:${t.phone.replace(/\s+/g, "")}`}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                              >
                                <Phone className="h-3 w-3 text-emerald-700" />
                                Call
                              </a>
                              <a
                                href={buildWhatsAppLink(
                                  t.phone,
                                  `Hello ${t.fullName} (${t.plotName}, Unit ${t.unitNumber}), this is ${selectedLandlord}.`
                                )}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700"
                              >
                                <MessageSquare className="h-3 w-3" />
                                WA
                              </a>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {/* SUB-TAB 2: LANDLORD BANK MESSAGES */}
      {subTab === "bank" && (
        <BankMessagesSection
          agency={workspace.agency}
          plots={landlordPlots}
          bankMessages={workspace.bankMessages}
          billingPeriod={billingPeriod}
          landlordNameDefault={selectedLandlord}
          canDelete={false}
          onRefresh={onRefresh}
          onToast={onToast}
        />
      )}

      {/* Bulk paste: verify the SMS lines for this landlord's own plots */}
      {subTab === "bulk" && (
        <BulkPasteCard
          role="landlord"
          currency={workspace.agency.currency}
          onToast={onToast}
        />
      )}

      {/* SUB-TAB 3: TENANCY AGREEMENTS (STEP 3 LANDLORD STAMP) */}
      {subTab === "agreements" && (
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="border-b border-slate-200 px-5 py-4">
            <h3 className="text-base font-bold text-slate-900">
              Tenancy Agreements — Landlord Approval Stamp & Copies (
              {visibleAgreements.length})
            </h3>
            <p className="text-xs text-slate-500">
              Once Caretaker approves and Agent stamps an agreement, apply your{" "}
              <strong>Landlord Approved Stamp</strong> to release it for Tenant
              signing.
            </p>
          </div>
          <div className="divide-y divide-slate-100">
            {visibleAgreements.map((agr) => {
              const readyForLandlord =
                Boolean(agr.agentStampedAt) && !agr.landlordStampedAt;
              return (
                <div
                  key={agr.id}
                  className="flex flex-col justify-between gap-3 p-4 text-xs sm:flex-row sm:items-center sm:px-5"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-numeric rounded bg-slate-100 px-2 py-0.5 font-bold">
                        {agr.unitNumber}
                      </span>
                      <span className="font-bold text-slate-900">
                        {agr.tenantName}
                      </span>
                      <span className="text-emerald-800">· {formatPlotName(agr.plotName)}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          readyForLandlord
                            ? "bg-amber-100 text-amber-900"
                            : "bg-emerald-50 text-emerald-800"
                        }`}
                      >
                        {readyForLandlord
                          ? "Awaiting Landlord Stamp"
                          : agr.workflowStage.replace("_", " ")}
                      </span>
                    </div>
                    <p className="mt-1 text-slate-500">
                      Rent:{" "}
                      {formatKES(agr.monthlyRent, workspace.agency.currency)} ·
                      Deposit:{" "}
                      {formatKES(agr.depositAmount, workspace.agency.currency)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenAgreement(agr)}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white ${
                      readyForLandlord
                        ? "bg-amber-700 hover:bg-amber-800"
                        : "bg-slate-900 hover:bg-slate-800"
                    }`}
                  >
                    <Stamp className="h-3.5 w-3.5" />
                    {readyForLandlord
                      ? "Apply Landlord Stamp"
                      : "Inspect / Print Copy"}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* SUB-TAB 3b: MOVE-IN / MOVE-OUT PHOTO COMPARISON */}
      {subTab === "inspections" && (
        <InspectionSection
          agency={workspace.agency}
          tenants={visibleTenants}
          agreements={visibleAgreements}
          inspections={workspace.inspections.filter((i) =>
            visiblePlotIds.has(i.plotId)
          )}
          activeRole="landlord"
          onRefresh={onRefresh}
          onToast={onToast}
        />
      )}

      {/* SUB-TAB 4: 30-DAY VACATE NOTICES */}
      {subTab === "notices" && (
        <NoticesSection
          agency={workspace.agency}
          tenants={visibleTenants}
          notices={visibleNotices}
          activeRole="landlord"
          onRefresh={onRefresh}
          onToast={onToast}
        />
      )}

      {/* SUB-TAB 5: ROLE-SCOPED WHATSAPP AI ASSISTANT */}
      {subTab === "ai" && (
        <WhatsAppAiSection
          workspace={workspace}
          billingPeriod={billingPeriod}
          activeRole="landlord"
          lockedLandlordName={selectedLandlord}
          onRefresh={onRefresh}
          onToast={onToast}
        />
      )}
    </div>
  );
}
