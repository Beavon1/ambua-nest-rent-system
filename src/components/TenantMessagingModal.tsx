"use client";

import React, { useMemo, useState } from "react";
import {
  X,
  MessageSquare,
  Bell,
  HeartHandshake,
  Copy,
  Check,
  Send,
  Phone,
  Smartphone,
  Clock,
  Trash2,
} from "lucide-react";
import type {
  Agency,
  PaymentItem,
  TenantLedgerItem,
  TenantMessageItem,
} from "@/lib/types";
import {
  buildSmsLink,
  buildWhatsAppLink,
  formatKES,
  formatPeriodLabel,
  formatShortDate,
} from "@/lib/format";

type ComposerTab = "reminder" | "thank_you" | "custom";

interface TenantMessagingModalProps {
  open: boolean;
  onClose: () => void;
  agency: Agency;
  tenant: TenantLedgerItem | null;
  billingPeriod: string;
  initialMode?: ComposerTab;
  focusPayment?: PaymentItem | null;
  tenantPayments: PaymentItem[];
  tenantMessages: TenantMessageItem[];
  onLogMessage: (payload: {
    tenantId: string;
    messageType: "reminder" | "thank_you" | "custom";
    channel: "whatsapp" | "sms" | "copy" | "log";
    billingPeriod: string;
    subject: string;
    body: string;
    recipientPhone: string;
  }) => Promise<void>;
  onDeleteMessage?: (id: string) => Promise<void>;
}

export function TenantMessagingModal(props: TenantMessagingModalProps) {
  if (!props.open || !props.tenant) return null;
  return (
    <TenantMessagingModalInner
      key={`${props.tenant.id}-${props.initialMode ?? "reminder"}-${props.focusPayment?.id ?? "none"}`}
      {...props}
      tenant={props.tenant}
    />
  );
}

function TenantMessagingModalInner({
  onClose,
  agency,
  tenant,
  billingPeriod,
  initialMode = "reminder",
  focusPayment = null,
  tenantPayments,
  tenantMessages,
  onLogMessage,
  onDeleteMessage,
}: Omit<TenantMessagingModalProps, "tenant"> & { tenant: TenantLedgerItem }) {
  const latestPayment = useMemo(() => {
    if (focusPayment) return focusPayment;
    const periodMatch = tenantPayments.find(
      (p) => p.billingPeriod === billingPeriod
    );
    return periodMatch ?? tenantPayments[0] ?? null;
  }, [focusPayment, tenantPayments, billingPeriod]);

  const buildTemplate = (
    mode: ComposerTab,
    cycle: "11th" | "5th" | "overdue"
  ): { subject: string; body: string } => {
    const periodLabel = formatPeriodLabel(billingPeriod);
    const brandSignature = agency.displayName
      ? `${agency.name} (${agency.displayName})`
      : agency.name;
    const balance = Math.max(0, tenant.balanceForPeriod);
    const dueAmount = balance > 0 ? balance : tenant.monthlyRent;

    if (mode === "reminder") {
      const cyclePhrase =
        cycle === "11th"
          ? "as we approach the 10th/11th of the month rent collection cycle"
          : cycle === "5th"
          ? "ahead of the 5th of the month due date"
          : "regarding your overdue rent balance";

      return {
        subject: `Rent Reminder — ${periodLabel} (Unit ${tenant.unitNumber})`,
        body: `Hello ${tenant.fullName}, friendly reminder from ${brandSignature} ${cyclePhrase} for ${periodLabel}.\n\nProperty: ${tenant.plotName} — Unit ${tenant.unitNumber}\nAmount Due: ${formatKES(dueAmount, agency.currency)}${
          tenant.paidForPeriod > 0
            ? ` (Paid so far: ${formatKES(tenant.paidForPeriod, agency.currency)})`
            : ""
        }\n\nKindly settle via M-Pesa Paybill ${agency.paybillNumber} (Account: ${agency.accountPrefix}-${tenant.unitNumber}) and share your confirmation code. Thank you!\nTel: ${agency.phone}`,
      };
    }

    if (mode === "thank_you") {
      const paidAmt = latestPayment?.amount ?? tenant.paidForPeriod;
      const mpesaRef = latestPayment?.mpesaCode || tenant.lastMpesaCode;
      const payDate = latestPayment?.paymentDate || tenant.lastPaymentDate;

      return {
        subject: `Rent Receipt & Thank You — ${periodLabel} (Unit ${tenant.unitNumber})`,
        body: `Hello ${tenant.fullName},\n\nWe have received your rent payment of ${formatKES(paidAmt, agency.currency)} for ${tenant.plotName} — Unit ${tenant.unitNumber} (${periodLabel})${
          mpesaRef ? `, M-Pesa Ref: ${mpesaRef}` : ""
        }${payDate ? ` on ${formatShortDate(payDate)}` : ""}.\nRemaining Balance: ${formatKES(balance, agency.currency)}.\n\n${agency.receiptThankYouNote}\n— ${brandSignature} (${agency.phone})`,
      };
    }

    return {
      subject: `Notice to ${tenant.fullName} (Unit ${tenant.unitNumber})`,
      body: `Hello ${tenant.fullName} (${tenant.plotName}, Unit ${tenant.unitNumber}),\n\n\n\nKind regards,\n${brandSignature}\n${agency.phone}`,
    };
  };

  const initialCycle: "11th" | "5th" | "overdue" =
    tenant.paymentStatus === "arrears" ? "overdue" : "11th";
  const initialTemplate = buildTemplate(initialMode, initialCycle);

  const [tab, setTab] = useState<ComposerTab>(initialMode);
  const [dueCycleNote, setDueCycleNote] = useState<
    "11th" | "5th" | "overdue"
  >(initialCycle);
  const [messageBody, setMessageBody] = useState(initialTemplate.body);
  const [subject, setSubject] = useState(initialTemplate.subject);
  const [copied, setCopied] = useState(false);
  const [logging, setLogging] = useState(false);

  const switchTab = (next: ComposerTab) => {
    setTab(next);
    const tpl = buildTemplate(next, dueCycleNote);
    setSubject(tpl.subject);
    setMessageBody(tpl.body);
  };

  const switchCycle = (nextCycle: "11th" | "5th" | "overdue") => {
    setDueCycleNote(nextCycle);
    const tpl = buildTemplate("reminder", nextCycle);
    setSubject(tpl.subject);
    setMessageBody(tpl.body);
  };

  const logAction = async (channel: "whatsapp" | "sms" | "copy" | "log") => {
    if (!messageBody.trim()) return;
    setLogging(true);
    try {
      await onLogMessage({
        tenantId: tenant.id,
        messageType: tab,
        channel,
        billingPeriod,
        subject: subject.trim() || `${tab} message`,
        body: messageBody.trim(),
        recipientPhone: tenant.phone,
      });
    } finally {
      setLogging(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(messageBody);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      await logAction("copy");
    } catch {
      // ignore clipboard errors
    }
  };

  const handleLaunchWhatsApp = async () => {
    const url = buildWhatsAppLink(tenant.phone, messageBody);
    window.open(url, "_blank", "noopener,noreferrer");
    await logAction("whatsapp");
  };

  const handleLaunchSms = async () => {
    const url = buildSmsLink(tenant.phone, messageBody);
    window.location.href = url;
    await logAction("sms");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-end bg-slate-950/50 backdrop-blur-[2px] sm:items-stretch"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tenant-messaging-title"
    >
      <div className="flex max-h-[94vh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:max-h-screen sm:rounded-none sm:rounded-l-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#064E3B] text-white">
              <MessageSquare className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="tenant-messaging-title"
                className="text-base font-bold text-slate-900"
              >
                Tenant Messaging & Reminders
              </h2>
              <p className="text-xs text-slate-500">
                {tenant.fullName} · {tenant.plotName} (Unit {tenant.unitNumber})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Contact & Balance Summary Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-5 py-3 text-xs">
          <div className="flex items-center gap-2">
            <Phone className="h-3.5 w-3.5 text-emerald-700" />
            {tenant.phone ? (
              <a
                href={`tel:${tenant.phone.replace(/\s+/g, "")}`}
                className="font-numeric font-bold text-slate-900 underline decoration-emerald-300 hover:text-emerald-800"
              >
                {tenant.phone}
              </a>
            ) : (
              <span className="text-slate-400">No phone number saved</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-slate-500">Balance ({formatPeriodLabel(billingPeriod)}):</span>
            <span
              className={`font-numeric rounded-md px-2 py-0.5 font-extrabold ${
                tenant.balanceForPeriod > 0
                  ? "bg-red-50 text-red-700"
                  : "bg-emerald-50 text-emerald-700"
              }`}
            >
              {formatKES(Math.max(0, tenant.balanceForPeriod), agency.currency)}
            </span>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {/* Composer Mode Tabs */}
          <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => switchTab("reminder")}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
                tab === "reminder"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Bell className="h-3.5 w-3.5 text-amber-600" />
              Rent Reminder
            </button>
            <button
              type="button"
              onClick={() => switchTab("thank_you")}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
                tab === "thank_you"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <HeartHandshake className="h-3.5 w-3.5 text-emerald-600" />
              Thank You Note
            </button>
            <button
              type="button"
              onClick={() => switchTab("custom")}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
                tab === "custom"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Send className="h-3.5 w-3.5 text-slate-600" />
              Custom
            </button>
          </div>

          {/* Rent Reminder Cycle Pills */}
          {tab === "reminder" && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-slate-500">
                Cycle Tone:
              </span>
              {(
                [
                  { id: "11th", label: "11th Cycle Reminder" },
                  { id: "5th", label: "5th Due Reminder" },
                  { id: "overdue", label: "Overdue Balance Notice" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => switchCycle(opt.id)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
                    dueCycleNote === opt.id
                      ? "bg-amber-600 text-white"
                      : "bg-amber-50 text-amber-900 hover:bg-amber-100"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {/* Subject & Message Editor */}
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                Subject / Log Label
              </label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                Message Content (Editable before sending)
              </label>
              <textarea
                rows={7}
                value={messageBody}
                onChange={(e) => setMessageBody(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-slate-50/50 p-3 text-xs leading-relaxed text-slate-800 focus:border-emerald-600 focus:bg-white focus:outline-none"
              />
            </div>

            {/* Action Buttons */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                disabled={logging || !messageBody.trim()}
                onClick={() => void handleLaunchWhatsApp()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-50"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                WhatsApp (wa.me)
              </button>
              <button
                type="button"
                disabled={logging || !messageBody.trim()}
                onClick={() => void handleLaunchSms()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-slate-800 disabled:opacity-50"
              >
                <Smartphone className="h-3.5 w-3.5" />
                Open SMS
              </button>
              <button
                type="button"
                disabled={logging || !messageBody.trim()}
                onClick={() => void handleCopy()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    Copied & Logged
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy & Log
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Per-Tenant Message History */}
          <div className="border-t border-slate-200 pt-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-xs font-extrabold tracking-wide text-slate-700 uppercase">
                <Clock className="h-3.5 w-3.5 text-slate-400" />
                Logged Reminders & Notes ({tenantMessages.length})
              </h3>
            </div>

            {tenantMessages.length === 0 ? (
              <p className="rounded-xl bg-slate-50 p-4 text-center text-xs text-slate-400">
                No reminders or thank-you notes logged for {tenant.fullName} yet.
              </p>
            ) : (
              <div className="space-y-2.5">
                {tenantMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                            msg.messageType === "thank_you"
                              ? "bg-emerald-100 text-emerald-800"
                              : msg.messageType === "reminder"
                              ? "bg-amber-100 text-amber-900"
                              : "bg-slate-200 text-slate-700"
                          }`}
                        >
                          {msg.messageType.replace("_", " ")}
                        </span>
                        <span className="rounded-md bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 ring-1 ring-slate-200 uppercase">
                          {msg.channel}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {formatShortDate(msg.createdAt)}
                        </span>
                      </div>
                      {onDeleteMessage && (
                        <button
                          type="button"
                          onClick={() => void onDeleteMessage(msg.id)}
                          className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          aria-label="Delete log entry"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    {msg.subject && (
                      <p className="mt-1.5 font-bold text-slate-800">
                        {msg.subject}
                      </p>
                    )}
                    <p className="mt-1 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-600">
                      {msg.body}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
