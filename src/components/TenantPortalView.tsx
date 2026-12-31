"use client";

import React, { useMemo, useState } from "react";
import {
  User,
  Receipt,
  FileText,
  Phone,
  MessageSquare,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  HeartHandshake,
} from "lucide-react";
import { tenantPayTo } from "@/lib/pay-to";
import { ordinal } from "@/lib/plot-terms";
import type {
  AgreementItem,
  PaymentItem,
  TenantLedgerItem,
  WorkspacePayload,
} from "@/lib/types";
import {
  buildWhatsAppLink,
  formatKES,
  formatPeriodLabel,
  formatPlotName,
  formatShortDate,
  generateReceiptNumber,
} from "@/lib/format";
import { NoticesSection } from "./NoticesSection";
import { InspectionSection } from "./InspectionSection";
import { WhatsAppAiSection } from "./WhatsAppAiSection";

interface TenantPortalViewProps {
  workspace: WorkspacePayload;
  billingPeriod: string;
  onOpenReceipt: (payment: PaymentItem, tenant: TenantLedgerItem) => void;
  onOpenAgreement: (agreement: AgreementItem, tenant: TenantLedgerItem) => void;
  onRefresh: () => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

export function TenantPortalView({
  workspace,
  billingPeriod,
  onOpenReceipt,
  onOpenAgreement,
  onRefresh,
  onToast,
}: TenantPortalViewProps) {
  const [selectedTenantId, setSelectedTenantId] = useState<string>(
    workspace.tenants[0]?.id ?? ""
  );
  const [copiedPaybill, setCopiedPaybill] = useState(false);

  const tenant = useMemo(
    () =>
      workspace.tenants.find((t) => t.id === selectedTenantId) ??
      workspace.tenants[0] ??
      null,
    [workspace.tenants, selectedTenantId]
  );

  const tenantPayments = useMemo(
    () =>
      tenant
        ? workspace.payments.filter((p) => p.tenantId === tenant.id)
        : [],
    [workspace.payments, tenant]
  );

  const tenantAgreements = useMemo(
    () =>
      tenant
        ? workspace.agreements.filter((a) => a.tenantId === tenant.id)
        : [],
    [workspace.agreements, tenant]
  );

  const tenantMessages = useMemo(
    () =>
      tenant
        ? workspace.messages.filter((m) => m.tenantId === tenant.id)
        : [],
    [workspace.messages, tenant]
  );

  if (!tenant) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
        No tenants available to preview in Tenant View.
      </div>
    );
  }

  const activeAgreement =
    tenantAgreements.find((a) => a.status === "active") ??
    tenantAgreements[0] ??
    null;

  const accountRef = `${workspace.agency.accountPrefix}-${tenant.unitNumber}`;

  const payTo = tenantPayTo(tenant, workspace.agency);

  const copyPaybillDetails = async () => {
    try {
      await navigator.clipboard.writeText(
        `Pay to: ${payTo} | Account: ${accountRef}`
      );
      setCopiedPaybill(true);
      setTimeout(() => setCopiedPaybill(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-6">
      {/* Tenant Selector Banner */}
      <div className="rounded-2xl border border-emerald-900/15 bg-gradient-to-r from-forest via-accent to-collected p-5 text-white shadow-sm">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold tracking-wider text-emerald-100 uppercase">
              <User className="h-3.5 w-3.5" />
              Tenant Portal View
            </span>
            <h2 className="mt-2 text-xl font-extrabold tracking-tight">
              Welcome, {tenant.fullName}
            </h2>
            <p className="text-xs text-emerald-100/90">
              {formatPlotName(tenant.plotName)} · Unit{" "}
              <strong className="font-numeric">{tenant.unitNumber}</strong> ·{" "}
              {formatPeriodLabel(billingPeriod)}
            </p>
          </div>

          <div className="min-w-[240px]">
            <label className="mb-1 block text-[10px] font-bold tracking-wider text-emerald-200 uppercase">
              Preview Tenant Account
            </label>
            <select
              value={tenant.id}
              onChange={(e) => setSelectedTenantId(e.target.value)}
              className="w-full rounded-xl border border-white/25 bg-white/10 px-3 py-2 text-xs font-bold text-white backdrop-blur-xs focus:outline-none"
            >
              {workspace.tenants.map((t) => (
                <option key={t.id} value={t.id} className="text-slate-900">
                  [{t.plotName}] {t.unitNumber} — {t.fullName}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Balance + Paybill Instructions Grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div
          className={`rounded-2xl border border-hairline border-t-4 bg-card p-5 shadow-card lg:col-span-2 ${
            tenant.balanceForPeriod > 0 ? "border-t-arrears" : "border-t-collected"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-slate-500 uppercase">
                Rent Account — {formatPeriodLabel(billingPeriod)}
              </p>
              <p
                className={`num mt-1 text-3xl font-extrabold ${
                  tenant.balanceForPeriod > 0
                    ? "text-arrears"
                    : "text-collected"
                }`}
              >
                {tenant.balanceForPeriod > 0
                  ? `${formatKES(
                      tenant.balanceForPeriod,
                      workspace.agency.currency
                    )} Due`
                  : "Cleared (KES 0 Due)"}
              </p>
              <p className="mt-1 text-xs text-slate-600">
                Rent is due on the {ordinal(tenant.rentDueDay)} of each month. This month: {formatShortDate(tenant.rentDueDate)}.
              </p>
            </div>
            {tenant.balanceForPeriod <= 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-collected-soft px-3 py-1.5 text-xs font-bold text-collected">
                <CheckCircle2 className="h-4 w-4" />
                Account Up to Date
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-arrears-soft px-3 py-1.5 text-xs font-bold text-arrears">
                <AlertCircle className="h-4 w-4" />
                {tenant.paymentStatus === "due_soon" ? "Due soon" : "Overdue"}
              </span>
            )}
          </div>

          <div className="mt-5 grid grid-cols-3 gap-2 rounded-xl bg-group p-3.5 text-xs sm:gap-3">
            <div>
              <p className="text-[10px] font-semibold text-slate-500 uppercase">
                Monthly Rent
              </p>
              <p className="num mt-0.5 text-sm font-bold text-slate-900">
                {formatKES(tenant.monthlyRent, workspace.agency.currency)}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-semibold text-slate-500 uppercase">
                Paid This Month
              </p>
              <p className="num mt-0.5 text-sm font-bold text-collected">
                {formatKES(tenant.paidForPeriod, workspace.agency.currency)}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-semibold text-slate-500 uppercase">
                Latest M-Pesa Ref
              </p>
              <p className="num mt-0.5 truncate text-sm font-bold text-forest">
                {tenant.lastMpesaCode || "—"}
              </p>
            </div>
          </div>

          {/* Direct route to the stamped receipt for the latest payment */}
          {tenant.lastMpesaCode && tenantPayments.length > 0 && (
            <button
              type="button"
              onClick={() => onOpenReceipt(tenantPayments[0], tenant)}
              className="tap-target mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-hairline bg-card px-4 py-2.5 text-xs font-bold text-forest transition hover:bg-group sm:w-auto"
            >
              <Receipt className="h-3.5 w-3.5" />
              View / Print Latest Receipt ({tenant.lastMpesaCode})
            </button>
          )}

          {workspace.agency.receiptThankYouNote && tenant.paidForPeriod > 0 && (
            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-950">
              <HeartHandshake className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <p>{workspace.agency.receiptThankYouNote}</p>
            </div>
          )}
        </div>

        <div className="flex flex-col justify-between rounded-2xl border border-hairline bg-collected-soft/60 p-5 shadow-card">
          <div>
            <p className="text-xs font-extrabold tracking-wide text-emerald-900 uppercase">
              M-Pesa Payment Details
            </p>
            <div className="mt-3 space-y-2 rounded-xl bg-white p-3.5 text-xs ring-1 ring-emerald-200/70">
              <div className="flex justify-between">
                <span className="text-slate-500">Pay to</span>
                <span className="font-numeric font-extrabold text-slate-900">
                  {payTo}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Account Number</span>
                <span className="font-numeric font-extrabold text-emerald-800">
                  {accountRef}
                </span>
              </div>
              {/* Split rails (0033): penalties and agency fees never go to rent. */}
              <div className="border-t border-emerald-100 pt-2">
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Penalties &amp; agency fees</span>
                  <span className="text-right font-extrabold text-slate-900">
                    {workspace.agency.penaltyRail?.line ||
                      "Confirm the penalty rail with the agency office"}
                  </span>
                </div>
                <p className="mt-1 text-[10.5px] text-slate-500">
                  Rent goes only to the destination above. Late penalties, viewing/commitment fees
                  and agency charges go to the penalty rail.
                </p>
              </div>
            </div>
          </div>

          <div className="mt-4 space-y-2">
            <button
              type="button"
              onClick={() => void copyPaybillDetails()}
              className="tap-target inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-hairline bg-card px-3 py-2 text-xs font-bold text-forest hover:bg-group"
            >
              {copiedPaybill ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  Paybill Copied!
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy Paybill & Account
                </>
              )}
            </button>
            <div className="grid grid-cols-2 gap-2">
              <a
                href={`tel:${workspace.agency.phone.replace(/\s+/g, "")}`}
                className="tap-target inline-flex items-center justify-center gap-1.5 rounded-xl bg-forest px-3 py-2 text-xs font-bold text-white hover:bg-accent"
              >
                <Phone className="h-3.5 w-3.5" />
                Call Office
              </a>
              <a
                href={buildWhatsAppLink(
                  workspace.agency.phone,
                  `Hello ${workspace.agency.name}, I am ${tenant.fullName} (Unit ${tenant.unitNumber}, ${tenant.plotName}).`
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="tap-target inline-flex items-center justify-center gap-1.5 rounded-xl bg-collected px-3 py-2 text-xs font-bold text-white hover:bg-accent"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                WhatsApp
              </a>
            </div>
          </div>
        </div>
      </div>

      {/* Payment History & Watermarked Stamped Receipts */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-200 px-5 py-4">
          <h3 className="text-base font-bold text-slate-900">
            My Payment History & Stamped Receipts ({tenantPayments.length})
          </h3>
        </div>
        {tenantPayments.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-400">
            No payments recorded yet for {tenant.fullName}.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {tenantPayments.map((pay) => (
              <div
                key={pay.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs hover:bg-slate-50/70"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-numeric font-extrabold text-emerald-800">
                      {formatKES(pay.amount, workspace.agency.currency)}
                    </span>
                    <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">
                      {formatPeriodLabel(pay.billingPeriod)}
                    </span>
                    {pay.mpesaCode && (
                      <span className="font-numeric rounded bg-emerald-50 px-2 py-0.5 font-bold text-emerald-900">
                        {pay.mpesaCode}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Paid on {formatShortDate(pay.paymentDate)} · Receipt{" "}
                    <span className="font-numeric">
                      {generateReceiptNumber(
                        pay.id,
                        pay.paymentDate,
                        workspace.agency.accountPrefix
                      )}
                    </span>
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onOpenReceipt(pay, tenant)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-forest px-3.5 py-2 text-xs font-bold text-white transition hover:bg-collected"
                >
                  <Receipt className="h-3.5 w-3.5" />
                  Stamped Receipt
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Tenant Move-In / Move-Out House Condition Photos */}
      <InspectionSection
        agency={workspace.agency}
        tenants={workspace.tenants}
        agreements={workspace.agreements}
        inspections={workspace.inspections}
        activeRole="tenant"
        lockedTenantId={tenant.id}
        linkedAgreementId={activeAgreement?.id}
        onRefresh={onRefresh}
        onToast={onToast}
      />

      {/* Tenant 30-Day Vacate Notice Self-Service */}
      <NoticesSection
        agency={workspace.agency}
        tenants={workspace.tenants}
        notices={workspace.notices}
        activeRole="tenant"
        lockedTenantId={tenant.id}
        onRefresh={onRefresh}
        onToast={onToast}
      />

      {/* Tenant Role-Scoped WhatsApp AI Assistant */}
      <WhatsAppAiSection
        workspace={workspace}
        billingPeriod={billingPeriod}
        activeRole="tenant"
        lockedTenantId={tenant.id}
        onRefresh={onRefresh}
        onToast={onToast}
      />

      {/* Active Agreement (Online/Offline Signing) + Messages */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <FileText className="h-4 w-4 text-emerald-700" />
              My Tenancy Agreement
            </h3>
            {activeAgreement && (
              <button
                type="button"
                onClick={() => onOpenAgreement(activeAgreement, tenant)}
                className="rounded-lg bg-forest px-3 py-1.5 text-xs font-bold text-white hover:bg-collected"
              >
                {activeAgreement.workflowStage === "pending_tenant"
                  ? "Sign / Upload Copy"
                  : "Inspect / Print"}
              </button>
            )}
          </div>

          {activeAgreement ? (
            <div className="mt-4 space-y-2.5 text-xs">
              <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3">
                <div>
                  <span className="text-slate-500">Workflow Stage</span>
                  <p className="font-bold text-emerald-800 uppercase">
                    {activeAgreement.workflowStage.replace("_", " ")}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Deposit Held</span>
                  <p className="font-numeric font-bold text-slate-900">
                    {formatKES(
                      activeAgreement.depositAmount,
                      workspace.agency.currency
                    )}
                  </p>
                </div>
              </div>
              <p className="leading-relaxed text-slate-600">
                {activeAgreement.terms}
              </p>
            </div>
          ) : (
            <p className="mt-4 text-xs text-slate-400">
              No signed tenancy agreement uploaded yet for this unit.
            </p>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <MessageSquare className="h-4 w-4 text-emerald-700" />
            Messages & Thank You Notes ({tenantMessages.length})
          </h3>
          {tenantMessages.length === 0 ? (
            <p className="mt-4 text-xs text-slate-400">
              No recent agency notices or thank-you notes logged for this unit.
            </p>
          ) : (
            <div className="mt-4 space-y-2.5">
              {tenantMessages.slice(0, 5).map((msg) => (
                <div
                  key={msg.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                        msg.messageType === "thank_you"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {msg.messageType.replace("_", " ")}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {formatShortDate(msg.createdAt)}
                    </span>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-700">
                    {msg.body}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
