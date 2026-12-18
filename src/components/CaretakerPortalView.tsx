"use client";

import React, { useMemo, useState } from "react";
import {
  Wrench,
  Building2,
  Smartphone,
  FileSignature,
  FileText,
  Bell,
  CheckCircle2,
  Phone,
  MessageSquare,
  Camera,
  Bot,
  ShieldCheck,
} from "lucide-react";
import type {
  AgreementItem,
  TenantLedgerItem,
  WorkspacePayload,
} from "@/lib/types";
import { formatKES, formatPeriodLabel, formatShortDate } from "@/lib/format";
import { buildApiHeaders } from "@/lib/role-headers";
import { MpesaPasteCard } from "./MpesaPasteCard";
import { NoticesSection } from "./NoticesSection";
import { InspectionSection } from "./InspectionSection";
import { WhatsAppAiSection } from "./WhatsAppAiSection";

type CaretakerTab =
  | "rooms"
  | "mpesa"
  | "notices"
  | "agreements"
  | "inspections"
  | "ai"
  | "alerts";

interface CaretakerPortalViewProps {
  workspace: WorkspacePayload;
  billingPeriod: string;
  onRefresh: () => Promise<void>;
  onOpenAgreement: (agreement: AgreementItem) => void;
  onMessageTenant: (tenant: TenantLedgerItem) => void;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

export function CaretakerPortalView({
  workspace,
  billingPeriod,
  onRefresh,
  onOpenAgreement,
  onMessageTenant,
  onToast,
}: CaretakerPortalViewProps) {
  const [tab, setTab] = useState<CaretakerTab>("rooms");

  // Only plots with a Plot-Level Caretaker assigned are visible in Caretaker View
  const assignedCaretakerNames = useMemo(
    () =>
      Array.from(
        new Set(
          workspace.plots
            .map((p) => (p.caretakerName || "").trim())
            .filter(Boolean)
        )
      ),
    [workspace.plots]
  );

  const [pickedCaretaker, setPickedCaretaker] = useState<string>(
    assignedCaretakerNames[0] ?? ""
  );
  const activeCaretaker = assignedCaretakerNames.includes(pickedCaretaker)
    ? pickedCaretaker
    : assignedCaretakerNames[0] ?? "";

  const caretakerPlots = useMemo(
    () =>
      activeCaretaker
        ? workspace.plots.filter(
            (p) =>
              p.caretakerName.trim().toLowerCase() ===
              activeCaretaker.toLowerCase()
          )
        : [],
    [workspace.plots, activeCaretaker]
  );

  const [selectedPlotId, setSelectedPlotId] = useState<string>("all");

  const filteredPlots = useMemo(
    () =>
      selectedPlotId === "all" ||
      !caretakerPlots.some((p) => p.id === selectedPlotId)
        ? caretakerPlots
        : caretakerPlots.filter((p) => p.id === selectedPlotId),
    [caretakerPlots, selectedPlotId]
  );

  const assignedPlotIdSet = useMemo(
    () => new Set(caretakerPlots.map((p) => p.id)),
    [caretakerPlots]
  );

  const assignedTenants = useMemo(
    () => workspace.tenants.filter((t) => assignedPlotIdSet.has(t.plotId)),
    [workspace.tenants, assignedPlotIdSet]
  );

  const assignedAgreements = useMemo(
    () => workspace.agreements.filter((a) => assignedPlotIdSet.has(a.plotId)),
    [workspace.agreements, assignedPlotIdSet]
  );

  const assignedInspections = useMemo(
    () => workspace.inspections.filter((i) => assignedPlotIdSet.has(i.plotId)),
    [workspace.inspections, assignedPlotIdSet]
  );

  const assignedNotices = useMemo(
    () => workspace.notices.filter((n) => assignedPlotIdSet.has(n.plotId)),
    [workspace.notices, assignedPlotIdSet]
  );

  const assignedMpesaSubs = useMemo(
    () =>
      workspace.mpesaSubmissions.filter((s) => assignedPlotIdSet.has(s.plotId)),
    [workspace.mpesaSubmissions, assignedPlotIdSet]
  );

  const caretakerNotifications = useMemo(
    () =>
      workspace.notifications.filter((n) => n.recipientRole === "caretaker"),
    [workspace.notifications]
  );

  const unreadAlerts = caretakerNotifications.filter((n) => !n.isRead).length;
  const pendingAgreements = assignedAgreements.filter(
    (a) => a.requiresCaretakerApproval && !a.caretakerApprovedAt
  );

  const handleMarkAlertsRead = async () => {
    await fetch("/api/notifications", {
      method: "PATCH",
      headers: buildApiHeaders({
        role: "caretaker",
        agencyId: workspace.agency.id,
        caretakerName: activeCaretaker,
      }),
      body: JSON.stringify({
        agencyId: workspace.agency.id,
        recipientRole: "caretaker",
        markAll: true,
      }),
    });
    await onRefresh();
  };

  const handleOperationalStatusChange = async (
    tenant: TenantLedgerItem,
    nextStatus: "active" | "notice" | "vacated" | "vacant"
  ) => {
    const res = await fetch(`/api/tenants/${encodeURIComponent(tenant.id)}`, {
      method: "PATCH",
      headers: buildApiHeaders({
        role: "caretaker",
        agencyId: workspace.agency.id,
        caretakerName: activeCaretaker,
      }),
      body: JSON.stringify({ status: nextStatus }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      onToast("error", json.error || "Could not update unit status.");
      return;
    }
    onToast(
      "success",
      `Updated Unit ${tenant.unitNumber} operational status to "${nextStatus}".`
    );
    await onRefresh();
  };

  return (
    <div className="space-y-6">
      {/* Caretaker Context Banner — Zero plot editing, zero commission or landlord payout exposure */}
      <div className="rounded-2xl border border-emerald-900/15 bg-gradient-to-r from-[#064E3B] via-[#065F46] to-[#047857] p-5 text-white shadow-sm">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase">
              <Wrench className="h-3.5 w-3.5 text-amber-300" />
              Plot-Level Caretaker Operations Console
            </span>
            <h2 className="mt-2 text-xl font-extrabold tracking-tight">
              {activeCaretaker || "No Caretaker Assigned"} —{" "}
              {formatPeriodLabel(billingPeriod)}
            </h2>
            <p className="mt-0.5 text-xs text-emerald-100/90">
              Scoped strictly to your assigned plot(s) for Move-In/Move-Out
              photo inspections, unit status updates, M-Pesa submissions to
              Admin, 30-day notice dispatch & Step 1 lease approvals.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {assignedCaretakerNames.length > 0 && (
              <div className="min-w-[180px]">
                <label className="mb-1 block text-[10px] font-bold tracking-wider text-emerald-200 uppercase">
                  Caretaker Profile
                </label>
                <select
                  value={activeCaretaker}
                  onChange={(e) => {
                    setPickedCaretaker(e.target.value);
                    setSelectedPlotId("all");
                  }}
                  className="w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs font-bold text-white backdrop-blur-xs focus:outline-none"
                >
                  {assignedCaretakerNames.map((name) => (
                    <option key={name} value={name} className="text-slate-900">
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="min-w-[180px]">
              <label className="mb-1 block text-[10px] font-bold tracking-wider text-emerald-200 uppercase">
                Assigned Plot Filter
              </label>
              <select
                value={selectedPlotId}
                onChange={(e) => setSelectedPlotId(e.target.value)}
                className="w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs font-bold text-white backdrop-blur-xs focus:outline-none"
              >
                <option value="all" className="text-slate-900">
                  All Assigned Plots ({caretakerPlots.length})
                </option>
                {caretakerPlots.map((p) => (
                  <option key={p.id} value={p.id} className="text-slate-900">
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>

      {caretakerPlots.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500">
          <ShieldCheck className="mx-auto h-8 w-8 text-emerald-700" />
          <p className="mt-2 text-sm font-bold text-slate-900">
            No Plots Currently Assigned to a Caretaker
          </p>
          <p className="mt-1">
            All plots in <strong>{workspace.agency.name}</strong> are currently
            under Direct Agency Management (no plot-level caretaker assigned).
            Admins can assign a caretaker per plot in Admin View → Plots &
            Landlords.
          </p>
        </div>
      ) : (
        <>
          {/* Caretaker Navigation Tabs */}
          <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
            {(
              [
                {
                  id: "rooms" as const,
                  label: "Assigned Units",
                  icon: Building2,
                  count: assignedTenants.length,
                },
                {
                  id: "mpesa" as const,
                  label: "Paste M-Pesa (To Admin)",
                  icon: Smartphone,
                  count: assignedMpesaSubs.filter(
                    (s) => s.status === "pending_approval"
                  ).length,
                },
                {
                  id: "inspections" as const,
                  label: "Move-In / Out Photos",
                  icon: Camera,
                  count: assignedInspections.reduce(
                    (s, i) => s + i.photos.length,
                    0
                  ),
                },
                {
                  id: "agreements" as const,
                  label: "Approve Agreements",
                  icon: FileText,
                  count: pendingAgreements.length,
                },
                {
                  id: "notices" as const,
                  label: "30-Day Notices",
                  icon: FileSignature,
                  count: assignedNotices.length,
                },
                {
                  id: "ai" as const,
                  label: "WhatsApp AI",
                  icon: Bot,
                  count: 0,
                },
                {
                  id: "alerts" as const,
                  label: "Alerts",
                  icon: Bell,
                  count: unreadAlerts,
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`inline-flex shrink-0 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                    active
                      ? "border-[#064E3B] bg-[#064E3B] text-white shadow-xs"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{item.label}</span>
                  {item.count > 0 && (
                    <span
                      className={`font-numeric rounded-full px-1.5 py-0.5 text-[10px] ${
                        active
                          ? "bg-white/20 text-white"
                          : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* TAB 1: Rooms Grouped Per Assigned Plot in Natural Order */}
          {tab === "rooms" && (
            <div className="space-y-5">
              {filteredPlots.map((plot) => {
                const plotTenants = assignedTenants.filter(
                  (t) => t.plotId === plot.id
                );
                return (
                  <section
                    key={plot.id}
                    className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/80 px-5 py-3.5">
                      <div>
                        <h3 className="text-sm font-extrabold text-slate-900">
                          {plot.name}
                        </h3>
                        <p className="text-[11px] text-slate-500">
                          {plot.location || "Assigned Property"} ·{" "}
                          {plotTenants.length} units in natural room order ·
                          Caretaker: <strong>{plot.caretakerName}</strong>
                        </p>
                      </div>
                      <span className="rounded-full bg-emerald-100 px-3 py-1 text-[11px] font-bold text-emerald-900">
                        {plot.activeTenants} Occupied · Read-Only Plot Details
                      </span>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-100 bg-white text-[10px] font-bold text-slate-400 uppercase">
                          <tr>
                            <th className="px-5 py-2.5">Room / Unit</th>
                            <th className="px-4 py-2.5">Tenant & Contact</th>
                            <th className="px-4 py-2.5 text-right">Rent</th>
                            <th className="px-4 py-2.5 text-right">Balance</th>
                            <th className="px-4 py-2.5">Operational Status</th>
                            <th className="px-5 py-2.5 text-right">
                              Quick Action
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {plotTenants.map((t) => (
                            <tr key={t.id} className="hover:bg-slate-50/70">
                              <td className="font-numeric px-5 py-3 font-extrabold text-slate-900">
                                {t.unitNumber}
                              </td>
                              <td className="px-4 py-3">
                                <p className="font-semibold text-slate-900">
                                  {t.fullName}
                                </p>
                                {t.phone && (
                                  <a
                                    href={`tel:${t.phone.replace(/\s+/g, "")}`}
                                    className="font-numeric inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-emerald-700"
                                  >
                                    <Phone className="h-3 w-3" />
                                    {t.phone}
                                  </a>
                                )}
                              </td>
                              <td className="font-numeric px-4 py-3 text-right font-semibold text-slate-700">
                                {formatKES(
                                  t.monthlyRent,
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
                              <td className="px-4 py-3">
                                <select
                                  value={t.status}
                                  onChange={(e) =>
                                    void handleOperationalStatusChange(
                                      t,
                                      e.target.value as
                                        | "active"
                                        | "notice"
                                        | "vacated"
                                        | "vacant"
                                    )
                                  }
                                  aria-label={`Operational status for Unit ${t.unitNumber}`}
                                  className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-800"
                                >
                                  <option value="active">Active</option>
                                  <option value="notice">On Notice</option>
                                  <option value="vacant">Vacant</option>
                                  <option value="vacated">Vacated</option>
                                </select>
                              </td>
                              <td className="px-5 py-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => onMessageTenant(t)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                                >
                                  <MessageSquare className="h-3 w-3" />
                                  Message
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                );
              })}
            </div>
          )}

          {/* TAB 2: M-Pesa Paste to Admin Approval */}
          {tab === "mpesa" && (
            <MpesaPasteCard
              role="caretaker"
              tenants={assignedTenants}
              submissions={assignedMpesaSubs}
              billingPeriod={billingPeriod}
              currency={workspace.agency.currency}
              onRefresh={onRefresh}
              onToast={onToast}
            />
          )}

          {/* TAB 3: Move-In / Move-Out House Inspection Photos */}
          {tab === "inspections" && (
            <InspectionSection
              agency={workspace.agency}
              tenants={assignedTenants}
              agreements={assignedAgreements}
              inspections={assignedInspections}
              activeRole="caretaker"
              onRefresh={onRefresh}
              onToast={onToast}
            />
          )}

          {/* TAB 4: Tenancy Agreements Step 1 Approval */}
          {tab === "agreements" && (
            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
              <div className="border-b border-slate-200 px-5 py-4">
                <h3 className="text-base font-bold text-slate-900">
                  Tenancy Agreements — Caretaker Approval & Copies (
                  {assignedAgreements.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Review unit readiness and click Step 1: Approve as Caretaker
                  so the Agent and Landlord can stamp the lease.
                </p>
              </div>
              <div className="divide-y divide-slate-100">
                {assignedAgreements.map((agr) => {
                  const needsApproval =
                    agr.requiresCaretakerApproval && !agr.caretakerApprovedAt;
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
                          <span className="text-emerald-800">
                            · {agr.plotName}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                              needsApproval
                                ? "bg-amber-100 text-amber-900"
                                : "bg-emerald-50 text-emerald-800"
                            }`}
                          >
                            {needsApproval
                              ? "Needs Caretaker Approval"
                              : agr.workflowStage.replace("_", " ")}
                          </span>
                        </div>
                        <p className="mt-1 text-slate-500">
                          Start: {formatShortDate(agr.startDate)} · Rent:{" "}
                          {formatKES(agr.monthlyRent, workspace.agency.currency)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenAgreement(agr)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#047857]"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {needsApproval ? "Review & Approve" : "View / Print"}
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* TAB 5: 30-Day Vacate Notices Dispatch */}
          {tab === "notices" && (
            <NoticesSection
              agency={workspace.agency}
              tenants={assignedTenants}
              notices={assignedNotices}
              activeRole="caretaker"
              onRefresh={onRefresh}
              onToast={onToast}
            />
          )}

          {/* TAB 6: Role-Scoped WhatsApp AI Assistant */}
          {tab === "ai" && (
            <WhatsAppAiSection
              workspace={workspace}
              billingPeriod={billingPeriod}
              activeRole="caretaker"
              lockedCaretakerName={activeCaretaker}
              onRefresh={onRefresh}
              onToast={onToast}
            />
          )}

          {/* TAB 7: Caretaker Notifications Inbox */}
          {tab === "alerts" && (
            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Caretaker Notifications ({caretakerNotifications.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Includes Landlord Bank Alert verification notices, M-Pesa
                    approval outcomes, and signed 30-day notices.
                  </p>
                </div>
                {unreadAlerts > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleMarkAlertsRead()}
                    className="rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
                  >
                    Mark All Read
                  </button>
                )}
              </div>
              <div className="divide-y divide-slate-100">
                {caretakerNotifications.length === 0 ? (
                  <p className="p-8 text-center text-xs text-slate-400">
                    No notifications for Caretaker yet.
                  </p>
                ) : (
                  caretakerNotifications.map((n) => (
                    <div
                      key={n.id}
                      className={`p-4 text-xs ${
                        n.isRead ? "bg-white" : "bg-emerald-50/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900">
                          {n.title}
                        </span>
                        <span className="text-[10px] text-slate-400">
                          {formatShortDate(n.createdAt)}
                        </span>
                      </div>
                      <p className="mt-1 text-slate-600">{n.message}</p>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
