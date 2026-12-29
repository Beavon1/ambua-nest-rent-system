"use client";

import React, { useCallback, useMemo, useState } from "react";
import {
  AlertCircle,
  Building2,
  CalendarClock,
  Check,
  CheckCircle2,
  Droplets,
  FileText,
  Gavel,
  Loader2,
  LogOut,
  MessageCircle,
  Plus,
  Printer,
  RefreshCw,
  Send,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";
import { CaretakerExpenses } from "./CaretakerExpenses";
import { PayoutStatements } from "./PayoutStatements";
import { PortalConditionPhotos } from "./PortalConditionPhotos";
import { formatKES, formatPeriodLabel, formatShortDate } from "@/lib/format";
import { ComplianceFooter } from "./ComplianceFooter";
import { FieldWork } from "./FieldWork";
import { CaretakerSubmissionsPanel } from "./CaretakerSubmissionsPanel";
import { LandlordApprovalsPanel } from "./LandlordApprovalsPanel";
import { LandlordBulkImportCard } from "./LandlordBulkImportCard";
import { PaymentVerificationList, type VerifiablePayment } from "./PaymentVerificationList";
import { SignatureVaultPanel } from "./SignatureVaultPanel";
import { MaintenancePhotos } from "./MaintenancePhotos";
import { repairCategoryLabel } from "@/lib/submission-meta";

interface RosterEntry {
  tenantId: string;
  unitNumber: string;
  fullName: string;
  phone: string;
  status: string;
  moveInDate: string;
  waterBillingMonth: string;
  currentWaterBill: number;
  waterArrears: number;
  waterDue: number;
  monthlyRent?: number;
  arrearsBroughtForward?: number;
}

interface PaymentEntry extends VerifiablePayment {
  paymentMethod: string;
  mpesaCode: string;
}

interface PlotSummary {
  /** "5th" */
  rentDueDay: string;
  payTo: string;
  plotId: string;
  name: string;
  code: string;
  location: string;
  landlordName: string;
  caretakerName: string;
  caretakerPhone: string;
  totalUnits: number;
  occupiedUnits: number;
  vacantUnits: number;
  occupancyRate: number;
  roster: RosterEntry[];
  financials?: {
    billingPeriod: string;
    rentDue: number;
    rentCollected: number;
    rentArrears: number;
    waterDue: number;
    payments: PaymentEntry[];
  };
}

interface EvictionEntry {
  noticeRef: string;
  tenantName: string;
  unitNumber: string;
  breachCategory: string;
  issueDate: string;
  vacateDate: string;
  status: string;
  arrearsSnapshot: number;
}

interface MaintenanceEntry {
  id: string;
  title: string;
  description: string;
  priority: string;
  status: string;
  unitNumber: string;
  reportedByName: string;
  createdAt: string;
  resolvedAt: string;
  category?: string;
  photoCount?: number;
  photoIds?: string[];
  landlordApprovalStatus?: string;
  landlordApprovalLabel?: string;
  settlementMode?: string;
  settlementLabel?: string;
  canDecide?: boolean;
  vendorName?: string;
  estimatedCostKes?: number | null;
  actualCostKes?: number | null;
  rentCollectionLabel?: string;
  effectiveSettlementLabel?: string;
}

interface VacateNoticeEntry {
  id: string;
  reference: string;
  tenantName: string;
  unitNumber: string;
  plotName: string;
  noticeDate: string;
  vacateDate: string;
  reason: string;
  refundMpesaNumber: string;
  status: string;
  initiatedBy: string;
  arrearsSnapshot: number;
  checklist: {
    keysReturned: string;
    inspection: string;
    finalWater: string;
    refundStatus: string;
  };
}

export interface PortalPayloadView {
  role: "caretaker" | "landlord";
  permissions: Record<string, boolean>;
  recipient: { name: string; phone: string };
  agency: {
    id: string;
    name: string;
    displayName: string;
    phone: string;
    email: string;
    address: string;
    paybillNumber: string;
    businessRegNo: string;
    kraPin: string;
    contactEmail: string;
    registeredAddress: string;
    accountingYearEnd: string;
    showPoweredBy: boolean;
  };
  billingPeriod: string;
  generatedAt: string;
  accessCount: number;
  lastAccessedAt: string;
  plots: PlotSummary[];
  totals: {
    totalUnits: number;
    occupiedUnits: number;
    vacantUnits: number;
    occupancyRate: number;
    rentDue: number;
    rentCollected: number;
    rentArrears: number;
    waterDue: number;
  };
  activeEvictions: EvictionEntry[];
  activeVacateNotices?: VacateNoticeEntry[];
  openMaintenance: MaintenanceEntry[];
  maintenance: MaintenanceEntry[];
}

interface PortalTokenWorkspaceProps {
  token: string;
  initial: PortalPayloadView;
}

const PRIORITY_STYLES: Record<string, string> = {
  high: "bg-rose-100 text-rose-700",
  medium: "bg-amber-100 text-amber-800",
  low: "bg-slate-100 text-slate-600",
};

function Stat({
  label,
  value,
  hint,
  tone = "slate",
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "slate" | "emerald" | "rose" | "amber";
}) {
  const tones: Record<string, string> = {
    slate: "border-slate-200 bg-white text-slate-900",
    emerald: "border-emerald-200 bg-emerald-50 text-emerald-900",
    rose: "border-rose-200 bg-rose-50 text-rose-900",
    amber: "border-amber-200 bg-amber-50 text-amber-900",
  };
  return (
    <div className={`rounded-2xl border p-3 shadow-sm ${tones[tone]}`}>
      <p className="text-[10px] font-bold uppercase tracking-wide opacity-70">{label}</p>
      <p className="font-numeric mt-0.5 text-base font-black">{value}</p>
      {hint && <p className="mt-0.5 text-[10px] opacity-70">{hint}</p>}
    </div>
  );
}

/**
 * Caretaker & landlord portal (token-authenticated, no app session).
 *
 * Same component for both roles; everything financial is rendered only when the
 * payload actually carries it (caretaker links never do).
 */
export function PortalTokenWorkspace({ token, initial }: PortalTokenWorkspaceProps) {
  const [payload, setPayload] = useState<PortalPayloadView>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isLandlord = payload.role === "landlord";
  const canWater = Boolean(payload.permissions.water_bills);
  const canMaintenance = Boolean(payload.permissions.maintenance);

  const roster = useMemo(
    () => payload.plots.flatMap((plot) => plot.roster.map((entry) => ({ ...entry, plotId: plot.plotId, plotName: plot.name }))),
    [payload.plots]
  );

  const [billTenantId, setBillTenantId] = useState("");
  const [billMonth, setBillMonth] = useState(payload.billingPeriod);
  const [billAmount, setBillAmount] = useState("");
  const [savingBill, setSavingBill] = useState(false);

  const [ticketTitle, setTicketTitle] = useState("");
  const [ticketDescription, setTicketDescription] = useState("");
  const [ticketPriority, setTicketPriority] = useState<"low" | "medium" | "high">("medium");
  const [ticketTenantId, setTicketTenantId] = useState("");
  const [savingTicket, setSavingTicket] = useState(false);
  const [showTicketForm, setShowTicketForm] = useState(false);

  const flash = (text: string) => {
    setNotice(text);
    setTimeout(() => setNotice(null), 3500);
  };

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const res = await fetch(`/api/portal/${encodeURIComponent(token)}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not refresh.");
      setPayload(json as PortalPayloadView);
      flash("Refreshed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh.");
    } finally {
      setRefreshing(false);
    }
  }, [token]);

  const submitBill = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!billTenantId) {
      setError("Choose the unit this bill belongs to.");
      return;
    }
    const amount = Number(billAmount);
    if (!Number.isFinite(amount) || amount < 0) {
      setError("Enter a valid water bill amount.");
      return;
    }
    setSavingBill(true);
    try {
      const res = await fetch(
        `/api/portal/${encodeURIComponent(token)}/water-bills`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: billTenantId,
            billingMonth: billMonth,
            amount,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not save the water bill.");
      flash(json.message || "Water bill saved.");
      setBillAmount("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the water bill.");
    } finally {
      setSavingBill(false);
    }
  };

  const submitTicket = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (ticketTitle.trim().length < 3) {
      setError("Describe the issue in a few words.");
      return;
    }
    setSavingTicket(true);
    try {
      const res = await fetch(
        `/api/portal/${encodeURIComponent(token)}/maintenance`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: ticketTitle.trim(),
            description: ticketDescription.trim(),
            priority: ticketPriority,
            tenantId: ticketTenantId,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not raise the ticket.");
      flash("Maintenance ticket raised.");
      setTicketTitle("");
      setTicketDescription("");
      setTicketPriority("medium");
      setTicketTenantId("");
      setShowTicketForm(false);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not raise the ticket.");
    } finally {
      setSavingTicket(false);
    }
  };

  const [decidingTicket, setDecidingTicket] = useState<string | null>(null);
  const decideRepair = async (
    ticketId: string,
    decision: "approve_agency_fundi" | "landlord_self_handling"
  ) => {
    setError(null);
    setDecidingTicket(`${ticketId}:${decision}`);
    try {
      const res = await fetch(
        `/api/portal/${encodeURIComponent(token)}/maintenance/${encodeURIComponent(ticketId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision }),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not record your decision.");
      flash(
        decision === "approve_agency_fundi"
          ? "Agency fundi approved. The provider has been told."
          : "Noted — you will send your own fundi. Nothing will be deducted."
      );
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record your decision.");
    } finally {
      setDecidingTicket(null);
    }
  };

  const printStatement = () => {
    window.print();
  };

  // Contact the agency that shared the link — never the platform.
  const agencyContact = (payload.agency.phone || "").replace(/[^\d]/g, "");
  const whatsappLink = agencyContact
    ? `https://wa.me/${agencyContact}?text=${encodeURIComponent(
        `Hello ${payload.agency.name}, this is ${payload.recipient.name || "a portal user"} for ${payload.plots
          .map((plot) => plot.name)
          .join(", ")}.`
      )}`
    : "";

  return (
    <div className="mx-auto max-w-5xl space-y-3 px-3 py-4 sm:px-5 sm:py-6">
      {notice && (
        <div className="no-print fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-forest px-4 py-2 text-xs font-bold text-white shadow-lg">
          {notice}
        </div>
      )}

      {/* Header */}
      <header className="rounded-3xl bg-forest p-4 text-white shadow-xl sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/20 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-amber-200">
              {isLandlord ? <Building2 className="h-3 w-3" /> : <ShieldCheck className="h-3 w-3" />}
              {isLandlord ? "Landlord portal" : "Caretaker portal"}
            </p>
            <h1 className="mt-2 text-lg font-black leading-tight sm:text-xl">
              {payload.plots.map((plot) => plot.name).join(" · ") || "Portal"}
            </h1>
            <p className="mt-0.5 text-[11px] text-emerald-100/80">
              {payload.agency.name}
              {payload.recipient.name ? ` · ${payload.recipient.name}` : ""} ·{" "}
              {formatPeriodLabel(payload.billingPeriod)}
            </p>
          </div>
          <div className="no-print flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void refresh()}
              className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-bold transition hover:bg-white/20"
            >
              {refreshing ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              Refresh
            </button>
            {whatsappLink && (
              <a
                href={whatsappLink}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-bold transition hover:bg-white/20"
              >
                <MessageCircle className="h-3 w-3" /> Agency
              </a>
            )}
            <a
              href="/login"
              className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-bold transition hover:bg-white/20"
            >
              <LogOut className="h-3 w-3" /> Sign in
            </a>
          </div>
        </div>
      </header>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Headline numbers */}
      <section className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat
          label="Occupancy"
          value={`${payload.totals.occupancyRate}%`}
          hint={`${payload.totals.occupiedUnits} of ${payload.totals.totalUnits} units`}
          tone="emerald"
        />
        {isLandlord && payload.permissions.financials ? (
          <>
            <Stat
              label="Rent collected"
              value={formatKES(payload.totals.rentCollected)}
              hint={`Due ${formatKES(payload.totals.rentDue)}`}
            />
            <Stat
              label="Rent arrears"
              value={formatKES(payload.totals.rentArrears)}
              tone={payload.totals.rentArrears > 0 ? "rose" : "emerald"}
            />
          </>
        ) : (
          <Stat
            label="Vacant units"
            value={String(payload.totals.vacantUnits)}
            hint="Ready to let"
          />
        )}
        <Stat
          label="Water due"
          value={formatKES(payload.totals.waterDue)}
          hint="Current bill + arrears"
          tone={payload.totals.waterDue > 0 ? "amber" : "emerald"}
        />
      </section>

      {/* Landlord approval queue (3-stage chain: caretaker → admin → landlord) */}
      {isLandlord && <LandlordApprovalsPanel token={token} />}

      {/* Mixed-account bulk SMS import (HFCB-style accounts that mix shop
          inflows with rent across several plots). */}
      {isLandlord && payload.permissions.financials && (
        <LandlordBulkImportCard
          token={token}
          plots={payload.plots.map((plot) => ({
            plotId: plot.plotId,
            name: plot.name,
            roster: plot.roster.map((entry) => ({
              tenantId: entry.tenantId,
              unitNumber: entry.unitNumber,
              fullName: entry.fullName,
              status: entry.status,
            })),
          }))}
          onImported={refresh}
          onToast={(_type, text) => flash(text)}
        />
      )}

      {/* Landlord signature & custom stamp (used on management agreements and
          Stage-3 receipt sign-off, e.g. BENOM ENTERPRISES). */}
      {isLandlord && (
        <SignatureVaultPanel
          mode="landlord"
          portalToken={token}
          defaultTitle="Landlord"
        />
      )}

      {/* Caretaker submission hub: M-Pesa, repairs, vacate, meter, checklist */}
      {!isLandlord && (
        <CaretakerSubmissionsPanel
          token={token}
          defaultMonth={payload.billingPeriod}
          canUseMaintenance={canMaintenance}
          canUseWater={canWater}
          units={roster.map((entry) => ({
            tenantId: entry.tenantId,
            unitNumber: entry.unitNumber,
            fullName: entry.fullName,
          }))}
        />
      )}

      {/* Plot cards */}
      {payload.plots.map((plot) => (
        <section
          key={plot.plotId}
          className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
                <Building2 className="h-3.5 w-3.5 text-forest" /> {plot.name}
              </p>
              <p className="text-[10.5px] text-slate-500">
                {plot.location || "Eldoret"}
                {plot.code ? ` · ${plot.code}` : ""} · {plot.occupiedUnits}/
                {plot.totalUnits} units occupied
                {plot.caretakerName ? ` · caretaker ${plot.caretakerName}` : ""}
              </p>
            </div>
            {plot.financials && (
              <div className="no-print flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={printStatement}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[10px] font-bold text-slate-600"
                >
                  <Printer className="h-3 w-3" /> Print statement
                </button>
              </div>
            )}
          </div>

          {plot.financials && (
            <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              <div className="rounded-lg bg-slate-50 px-2 py-1.5">
                <p className="text-[9.5px] uppercase tracking-wide text-slate-400">Rent due on the {plot.rentDueDay}</p>
                <p className="font-numeric text-[12px] font-bold text-slate-800">
                  {formatKES(plot.financials.rentDue)}
                </p>
              </div>
              <div className="rounded-lg bg-emerald-50 px-2 py-1.5">
                <p className="text-[9.5px] uppercase tracking-wide text-emerald-600">Collected</p>
                <p className="font-numeric text-[12px] font-bold text-emerald-800">
                  {formatKES(plot.financials.rentCollected)}
                </p>
              </div>
              <div className="rounded-lg bg-rose-50 px-2 py-1.5">
                <p className="text-[9.5px] uppercase tracking-wide text-rose-500">Rent arrears</p>
                <p className="font-numeric text-[12px] font-bold text-rose-800">
                  {formatKES(plot.financials.rentArrears)}
                </p>
              </div>
              <div className="rounded-lg bg-amber-50 px-2 py-1.5">
                <p className="text-[9.5px] uppercase tracking-wide text-amber-600">Water due</p>
                <p className="font-numeric text-[12px] font-bold text-amber-800">
                  {formatKES(plot.financials.waterDue)}
                </p>
              </div>
            </div>
          )}

          {/* Roster */}
          <div className="mt-2.5 overflow-x-auto">
            <table className="w-full min-w-[34rem] text-left text-[11px]">
              <thead className="bg-slate-50 text-[9.5px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-2 py-1.5">Unit</th>
                  <th className="px-2 py-1.5">Tenant</th>
                  <th className="px-2 py-1.5">Phone</th>
                  <th className="px-2 py-1.5">Status</th>
                  {isLandlord && plot.financials && (
                    <th className="px-2 py-1.5 text-right">Rent</th>
                  )}
                  <th className="px-2 py-1.5 text-right">Water due</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {plot.roster.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-2 py-3 text-center text-[11px] text-slate-400">
                      No units recorded on this property yet.
                    </td>
                  </tr>
                ) : (
                  plot.roster.map((entry) => (
                    <tr key={entry.tenantId}>
                      <td className="px-2 py-1.5 font-bold text-slate-800">
                        {entry.unitNumber}
                      </td>
                      <td className="px-2 py-1.5">
                        <p className="font-semibold text-slate-900">{entry.fullName}</p>
                        {entry.moveInDate && (
                          <p className="text-[9.5px] text-slate-400">
                            since {formatShortDate(entry.moveInDate)}
                          </p>
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-slate-600">{entry.phone || "—"}</td>
                      <td className="px-2 py-1.5">
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                            entry.status === "active"
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {entry.status}
                        </span>
                      </td>
                      {isLandlord && plot.financials && (
                        <td className="font-numeric px-2 py-1.5 text-right text-slate-700">
                          {formatKES(entry.monthlyRent ?? 0)}
                        </td>
                      )}
                      <td className="font-numeric px-2 py-1.5 text-right font-semibold text-slate-800">
                        {formatKES(entry.waterDue)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {plot.financials && plot.financials.payments.length > 0 && (
            <PaymentVerificationList
              token={token}
              payments={plot.financials.payments}
              onChanged={refresh}
            />
          )}
        </section>
      ))}

      {isLandlord ? (
        <PayoutStatements
          token={token}
          readOnly
          period={payload.billingPeriod}
          plots={payload.plots.map((plot) => ({
            id: plot.plotId,
            name: plot.name,
            landlordName: plot.landlordName,
          }))}
        />
      ) : (
        <CaretakerExpenses
          token={token}
          period={payload.billingPeriod}
          plots={payload.plots.map((plot) => ({ id: plot.plotId, name: plot.name }))}
          units={roster.map((entry) => ({
            id: entry.tenantId,
            plotId: entry.plotId,
            label: entry.fullName ? `${entry.unitNumber} · ${entry.fullName}` : entry.unitNumber,
          }))}
        />
      )}

      <PortalConditionPhotos
        token={token}
        role={isLandlord ? "landlord" : "caretaker"}
        units={roster
          .filter((entry) => entry.status === "active" || entry.status === "notice")
          .map((entry) => ({
            tenantId: entry.tenantId,
            label: `Unit ${entry.unitNumber} · ${entry.fullName}`,
          }))}
      />

      {!isLandlord && canWater ? <FieldWork token={token} onChanged={() => void refresh()} /> : null}

      {/* Caretaker: a bill figure without a meter reading */}
      {canWater && (
        <section className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <p className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
            <Droplets className="h-4 w-4 text-sky-600" /> Water bill without a reading
          </p>
          <p className="mt-0.5 text-[10.5px] text-slate-500">
            Enter the bill for the current month. A bill for an earlier month is
            carried into the tenant&apos;s arrears automatically.
          </p>
          <form onSubmit={submitBill} className="mt-2 grid gap-2 sm:grid-cols-4">
            <select
              value={billTenantId}
              onChange={(event) => setBillTenantId(event.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-800 focus:border-emerald-600 focus:outline-none"
            >
              <option value="">Choose unit</option>
              {roster.map((entry) => (
                <option key={entry.tenantId} value={entry.tenantId}>
                  {entry.unitNumber} — {entry.fullName}
                </option>
              ))}
            </select>
            <input
              type="month"
              value={billMonth}
              onChange={(event) => setBillMonth(event.target.value)}
              className="rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] text-slate-800 focus:border-emerald-600 focus:outline-none"
            />
            <input
              value={billAmount}
              onChange={(event) => setBillAmount(event.target.value)}
              placeholder="Amount (KES)"
              inputMode="decimal"
              className="rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] text-slate-800 focus:border-emerald-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingBill}
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-forest px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-forest-deep disabled:opacity-60"
            >
              {savingBill ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Send className="h-3 w-3" />
              )}
              Save bill
            </button>
          </form>
        </section>
      )}

      {/* Maintenance */}
      {canMaintenance && (
        <section className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
                <Wrench className="h-4 w-4 text-amber-600" /> Maintenance tickets
              </p>
              <p className="text-[10.5px] text-slate-500">
                {payload.openMaintenance.length} open · {payload.maintenance.length} total
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowTicketForm((value) => !value)}
              className="inline-flex items-center gap-1 rounded-lg bg-forest px-2.5 py-1.5 text-[11px] font-bold text-white"
            >
              <Plus className="h-3 w-3" />
              {showTicketForm ? "Close" : "Raise ticket"}
            </button>
          </div>

          {showTicketForm && (
            <form onSubmit={submitTicket} className="mt-2 grid gap-2 sm:grid-cols-2">
              <input
                value={ticketTitle}
                onChange={(event) => setTicketTitle(event.target.value)}
                placeholder="Issue, e.g. Burst pipe in unit 4"
                className="rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] focus:border-emerald-600 focus:outline-none sm:col-span-2"
              />
              <textarea
                value={ticketDescription}
                onChange={(event) => setTicketDescription(event.target.value)}
                placeholder="Details (optional)"
                rows={2}
                className="rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] focus:border-emerald-600 focus:outline-none sm:col-span-2"
              />
              <select
                value={ticketPriority}
                onChange={(event) =>
                  setTicketPriority(event.target.value as "low" | "medium" | "high")
                }
                className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px]"
              >
                <option value="low">Low priority</option>
                <option value="medium">Medium priority</option>
                <option value="high">High priority</option>
              </select>
              <select
                value={ticketTenantId}
                onChange={(event) => setTicketTenantId(event.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px]"
              >
                <option value="">Whole property</option>
                {roster.map((entry) => (
                  <option key={entry.tenantId} value={entry.tenantId}>
                    {entry.unitNumber} — {entry.fullName}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={savingTicket}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-forest px-2.5 py-2 text-[11px] font-bold text-white disabled:opacity-60 sm:col-span-2"
              >
                {savingTicket ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Plus className="h-3 w-3" />
                )}
                Submit ticket
              </button>
            </form>
          )}

          {payload.maintenance.length === 0 ? (
            <p className="mt-2 text-[11px] text-slate-400">
              No tickets yet. Raise one when something needs fixing.
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100">
              {payload.maintenance.slice(0, 12).map((ticket) => (
                <li key={ticket.id} className="py-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <p className="text-[11px] font-bold text-slate-800">
                      {ticket.title}
                      {ticket.unitNumber ? ` · Unit ${ticket.unitNumber}` : ""}
                    </p>
                    <div className="flex items-center gap-1">
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase ${PRIORITY_STYLES[ticket.priority] ?? "bg-slate-100 text-slate-600"}`}
                      >
                        {ticket.priority}
                      </span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                          ticket.status === "resolved"
                            ? "bg-emerald-100 text-emerald-700"
                            : ticket.status === "in_progress"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {ticket.status.replace("_", " ")}
                      </span>
                    </div>
                  </div>
                  {ticket.description && (
                    <p className="mt-0.5 text-[10.5px] text-slate-500">{ticket.description}</p>
                  )}
                  {(ticket.category || (ticket.photoCount ?? 0) > 0) && (
                    <p className="mt-0.5 text-[9.5px] font-semibold text-slate-500">
                      {ticket.category ? repairCategoryLabel(ticket.category) : ""}
                      {(ticket.photoCount ?? 0) > 0
                        ? ` · ${ticket.photoCount} photo${ticket.photoCount === 1 ? "" : "s"}`
                        : ""}
                    </p>
                  )}
                  <MaintenancePhotos
                    token={token}
                    ticketId={ticket.id}
                    photoIds={ticket.photoIds ?? []}
                  />
                  {isLandlord && ticket.settlementLabel ? (
                    <p className="mt-0.5 text-[9.5px] font-semibold text-slate-500">
                      {ticket.settlementLabel}
                      {ticket.vendorName ? ` · ${ticket.vendorName}` : ""}
                      {ticket.estimatedCostKes
                        ? ` · quote KSh ${ticket.estimatedCostKes.toLocaleString()}`
                        : ""}
                      {ticket.landlordApprovalStatus !== "pending"
                        ? ` · ${ticket.landlordApprovalLabel ?? ticket.landlordApprovalStatus}`
                        : ""}
                    </p>
                  ) : null}
                  {isLandlord && ticket.canDecide ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={decidingTicket !== null}
                        onClick={() => void decideRepair(ticket.id, "approve_agency_fundi")}
                        className="inline-flex items-center gap-1 rounded-lg bg-forest px-2 py-1 text-[10px] font-bold text-white disabled:opacity-60"
                      >
                        {decidingTicket === `${ticket.id}:approve_agency_fundi` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Check className="h-3 w-3" />
                        )}
                        Approve Agency Fundi
                      </button>
                      {ticket.settlementMode === "landlord_direct" ? (
                        <button
                          type="button"
                          disabled={decidingTicket !== null}
                          onClick={() =>
                            void decideRepair(ticket.id, "landlord_self_handling")
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-bold text-slate-700 disabled:opacity-60"
                        >
                          {decidingTicket === `${ticket.id}:landlord_self_handling` ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Wrench className="h-3 w-3" />
                          )}
                          I Will Send My Own Fundi
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  <p className="text-[9.5px] text-slate-400">
                    Raised {formatShortDate(ticket.createdAt)} by{" "}
                    {ticket.reportedByName || "portal user"}
                    {ticket.resolvedAt ? ` · resolved ${formatShortDate(ticket.resolvedAt)}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Landlord: notices */}
      {isLandlord &&
        (payload.permissions.evictions || (payload.activeVacateNotices?.length ?? 0) > 0) && (
        <section className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <p className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
            <Gavel className="h-4 w-4 text-rose-600" /> Active notices to vacate
          </p>
          {(payload.activeVacateNotices?.length ?? 0) > 0 && (
            <div className="mt-2 space-y-2">
              {payload.activeVacateNotices!.map((notice) => (
                <div
                  key={notice.id}
                  className="rounded-xl border border-rose-100 bg-rose-50/50 px-3 py-2.5 text-[11px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <p className="font-extrabold text-slate-900">
                      {notice.reference || "Notice to Vacate"}
                      <span className="font-semibold text-slate-600">
                        {" "}
                        · {notice.tenantName} · Unit {notice.unitNumber}
                        {notice.plotName ? ` · ${notice.plotName}` : ""}
                      </span>
                    </p>
                    <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-amber-800">
                      {notice.status.replace("_", " ")}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-600">
                    Vacate by <strong className="text-slate-900">{formatShortDate(notice.vacateDate)}</strong>
                    {notice.reason ? ` — ${notice.reason}` : ""}
                  </p>
                  <p className="mt-1 text-[10.5px] text-slate-500">
                    Deposit refund checklist — Keys:{" "}
                    <strong>{notice.checklist.keysReturned}</strong> · Inspection:{" "}
                    <strong>{notice.checklist.inspection}</strong> · Final water:{" "}
                    <strong>{notice.checklist.finalWater}</strong> · Refund:{" "}
                    <strong>{notice.checklist.refundStatus}</strong>
                    {notice.refundMpesaNumber
                      ? ` · Refund to M-Pesa ${notice.refundMpesaNumber}`
                      : ""}
                    {notice.arrearsSnapshot > 0
                      ? ` · Arrears snapshot ${formatKES(notice.arrearsSnapshot)}`
                      : ""}
                  </p>
                </div>
              ))}
            </div>
          )}
          {payload.activeEvictions.length === 0 ? (
            (payload.activeVacateNotices?.length ?? 0) === 0 ? (
              <p className="mt-1.5 text-[11px] text-slate-400">
                No active notices. All tenancies on your property are in good
                standing.
              </p>
            ) : null
          ) : (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[32rem] text-left text-[11px]">
                <thead className="bg-slate-50 text-[9.5px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-2 py-1.5">Ref</th>
                    <th className="px-2 py-1.5">Tenant</th>
                    <th className="px-2 py-1.5">Unit</th>
                    <th className="px-2 py-1.5">Issued</th>
                    <th className="px-2 py-1.5">Vacate by</th>
                    <th className="px-2 py-1.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payload.activeEvictions.map((notice) => (
                    <tr key={notice.noticeRef}>
                      <td className="px-2 py-1.5 font-mono text-[10px] text-slate-700">
                        {notice.noticeRef}
                      </td>
                      <td className="px-2 py-1.5 text-slate-800">{notice.tenantName}</td>
                      <td className="px-2 py-1.5 text-slate-600">{notice.unitNumber}</td>
                      <td className="px-2 py-1.5 text-slate-600">
                        {formatShortDate(notice.issueDate)}
                      </td>
                      <td className="px-2 py-1.5 text-slate-600">
                        {formatShortDate(notice.vacateDate)}
                      </td>
                      <td className="px-2 py-1.5">
                        <span className="rounded-full bg-rose-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-rose-700">
                          {notice.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Footer / persistence note */}
      <footer className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-2 text-[10.5px] text-slate-500">
          <div>
            <p className="flex items-center gap-1 font-bold text-slate-700">
              <FileText className="h-3 w-3" /> Your access
            </p>
            <p className="mt-0.5">
              Private {payload.role} link · opened {payload.accessCount} time
              {payload.accessCount === 1 ? "" : "s"}
              {payload.lastAccessedAt
                ? ` · last ${formatShortDate(payload.lastAccessedAt)}`
                : ""}
            </p>
            <p className="mt-0.5">
              Shared with you by {payload.agency.name}
              {payload.plots?.[0]?.payTo ? ` · Rent is paid to ${payload.plots[0].payTo}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-[10px]">
            <CalendarClock className="h-3 w-3 text-slate-400" />
            Data as at {formatShortDate(payload.generatedAt)}
          </div>
        </div>
        <ComplianceFooter
          agency={{
            name: payload.agency.name,
            businessRegNo: payload.agency.businessRegNo,
            kraPin: payload.agency.kraPin,
            contactEmail: payload.agency.contactEmail,
            email: payload.agency.email,
            registeredAddress: payload.agency.registeredAddress,
            address: payload.agency.address,
            phone: payload.agency.phone,
            accountingYearEnd: payload.agency.accountingYearEnd,
          }}
        />
        <p className="mt-1.5 flex items-center justify-center gap-1 text-[9.5px] text-slate-400">
          <CheckCircle2 className="h-3 w-3 text-emerald-500" />
          View only unless the agency enabled water bills or maintenance.
        </p>
      </footer>
    </div>
  );
}

export default PortalTokenWorkspace;
