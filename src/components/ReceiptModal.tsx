"use client";

import React, { useEffect, useState } from "react";
import {
  X,
  Printer,
  Download,
  MessageSquareHeart,
  CheckCircle2,
  Receipt,
  ShieldCheck,
  Send,
  AlertTriangle,
  Clock,
  MessageCircle,
  Copy,
  Check,
  RefreshCw,
} from "lucide-react";
import { chargeLabel, rentCredit } from "@/lib/payment-allocation";
import type {
  Agency,
  PaymentItem,
  TenantLedgerItem,
  WhatsAppReceiptStatus,
} from "@/lib/types";
import {
  buildWhatsAppLink,
  formatDateTimeKE,
  formatKES,
  formatPeriodLabel,
  formatShortDate,
  generateReceiptNumber,
} from "@/lib/format";
import { BrandLogo } from "./BrandLogo";
import { OfficialStamp } from "./OfficialStamp";
import { DigitalStamp } from "./DigitalStamp";
import { parseStampJson, stampIsVisible } from "@/lib/signature-types";
import { AgentSignature } from "./AgentSignature";

interface ReceiptModalProps {
  open: boolean;
  onClose: () => void;
  agency: Agency;
  payment: PaymentItem | null;
  tenant: TenantLedgerItem | null;
  allPaymentsForTenantPeriod?: PaymentItem[];
  onOpenThankYou?: (tenant: TenantLedgerItem, payment: PaymentItem) => void;
  onRefresh?: () => Promise<void>;
  onToast?: (type: "success" | "error" | "info", text: string) => void;
}

export function WhatsAppStatusBadge({
  status,
}: {
  status: WhatsAppReceiptStatus;
}) {
  if (status === "sent") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-extrabold text-emerald-900 uppercase">
        <CheckCircle2 className="h-3 w-3 text-emerald-700" />
        WhatsApp Sent
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2.5 py-0.5 text-[10px] font-extrabold text-red-700 uppercase">
        <AlertTriangle className="h-3 w-3" />
        WhatsApp Failed
      </span>
    );
  }
  if (status === "pending") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2.5 py-0.5 text-[10px] font-extrabold text-blue-800 uppercase">
        <Clock className="h-3 w-3" />
        WhatsApp Pending
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-extrabold text-amber-900 uppercase">
      <MessageCircle className="h-3 w-3" />
      Manual Ready
    </span>
  );
}

import { complianceFooterHtml, PLATFORM_CREDIT } from "./ComplianceFooter";
import { agencyLogoSrc, brandInitials } from "@/lib/brand-mark";
import { paymentModeLabel } from "@/lib/payment-modes";

export function ReceiptModal(props: ReceiptModalProps) {
  if (!props.open || !props.payment) return null;
  return (
    <ReceiptModalInner
      key={`${props.payment.id}-${props.payment.whatsappReceiptStatus}`}
      {...props}
      payment={props.payment}
    />
  );
}

function ReceiptModalInner({
  onClose,
  agency,
  payment,
  tenant,
  allPaymentsForTenantPeriod = [],
  onOpenThankYou,
  onRefresh,
  onToast,
}: Omit<ReceiptModalProps, "payment"> & { payment: PaymentItem }) {
  const [waStatus, setWaStatus] = useState<WhatsAppReceiptStatus>(
    payment.whatsappReceiptStatus || "manual_ready"
  );
  const [waSentAt, setWaSentAt] = useState<string>(
    payment.whatsappReceiptSentAt || ""
  );
  const [waError, setWaError] = useState<string>(
    payment.whatsappReceiptError || ""
  );
  const [sendingWa, setSendingWa] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  /**
   * Print format. `a4` is the full branded receipt; `thermal` is the 80mm
   * counter-roll layout (monochrome, no fills, dashed rules) for the receipt
   * printer next to the till.
   */
  const [printFormat, setPrintFormat] = useState<"a4" | "thermal">("a4");

  useEffect(() => {
    const cleanup = () => document.body.classList.remove("printing-document");
    window.addEventListener("afterprint", cleanup);
    return () => {
      cleanup();
      window.removeEventListener("afterprint", cleanup);
    };
  }, []);

  const receiptNo = generateReceiptNumber(
    payment.id,
    payment.paymentDate,
    agency.accountPrefix || "ANR"
  );

  const logoSrc = agencyLogoSrc(agency.logoUrl);

  const expectedForPeriod = tenant
    ? tenant.monthlyRent +
      Math.max(0, tenant.arrearsBroughtForward) +
      (tenant.lockoutActive ? Math.max(0, tenant.lockoutPenaltyDue) : 0)
    : payment.amount;

  const totalPaidInPeriod =
    allPaymentsForTenantPeriod.length > 0
      ? allPaymentsForTenantPeriod.reduce((sum, p) => sum + rentCredit(p), 0)
      : tenant && tenant.paidForPeriod > 0
      ? tenant.paidForPeriod
      : rentCredit(payment);

  const remainingBalance = Math.max(0, expectedForPeriod - totalPaidInPeriod);
  const creditBalance =
    totalPaidInPeriod > expectedForPeriod
      ? totalPaidInPeriod - expectedForPeriod
      : 0;

  /**
   * Configurable approval stamp (Agency Settings). Default off so tenant slips
   * stay clean; when on, both the A4 sheet and the 80mm roll print the reviewer
   * who approved the Maker-Checker submission.
   */
  const showApprovalStamp = agency.showApprovalStampOnReceipts === true;
  const reviewerName = (payment.approvedByName || "").trim();

  /**
   * A receipt is only signed once it is approved. `payment.agencySignatureSnapshot`
   * is the signature the approver's vault held **at approval time** — never the
   * live vault — so an old receipt cannot be re-signed by changing settings today.
   */
  const isApproved = (payment.approvalStatus || "approved") === "approved";
  const signatureSnapshot = isApproved ? (payment.agencySignatureSnapshot || "").trim() : "";
  const signerName = (payment.agencySignerName || agency.agentSignatureName || "").trim();
  const signerTitle = (payment.agencySignerTitle || agency.agentSignatureTitle || "Authorized Managing Agent").trim();
  const approvedAtText = payment.approvedAt ? formatDateTimeKE(payment.approvedAt) : "";
  const receiptStamp = parseStampJson(payment.agencyStampJson);
  const landlordStamp = parseStampJson(payment.landlordStampJson);
  const landlordSigned = Boolean((payment.landlordSignatureSnapshot || "").trim());
  const provisional = !isApproved;

  const brandName = agency.displayName
    ? `${agency.name} (${agency.displayName})`
    : agency.name;

  // Utility/power/penalty breakdown for this receipt. A plain rent payment
  // with no split renders nothing (the amount box already says it all).
  const receiptChargeLines: Array<{ label: string; amount: number }> = [];
  {
    const rent = Number(payment.rentAmount) || 0;
    const water = Number(payment.waterAmount) || 0;
    const power = Number(payment.powerAmount) || 0;
    const penalty = Number(payment.penaltyAmount) || 0;
    const deposit = Number(payment.depositAmount) || 0;
    const hasSplit = rent + water + power + penalty + deposit > 0;
    if (hasSplit) {
      if (rent) receiptChargeLines.push({ label: "Rent", amount: rent });
      if (water) receiptChargeLines.push({ label: "Water", amount: water });
      if (power) receiptChargeLines.push({ label: "Power", amount: power });
      if (deposit) receiptChargeLines.push({ label: "Security Deposit", amount: deposit });
      if (penalty) receiptChargeLines.push({ label: "Penalty", amount: penalty });
    } else if (payment.chargeType && payment.chargeType !== "rent") {
      receiptChargeLines.push({
        label: chargeLabel(payment),
        amount: payment.amount,
      });
    }
  }

  const formattedReceiptMessage = `*OFFICIAL RENT RECEIPT — ${brandName.toUpperCase()}*
Receipt No: *${receiptNo}*
Tenant: *${payment.tenantName}*
Property & Unit: *${payment.plotName} — Unit ${payment.unitNumber}*
Rent Period: *${formatPeriodLabel(payment.billingPeriod)}*

${receiptChargeLines.length ? `${receiptChargeLines.map((line) => `${line.label}: ${formatKES(line.amount, agency.currency)}`).join(" · ")}\n` : ""}Amount Paid: *${formatKES(payment.amount, agency.currency)}*
Payment Ref: *${payment.paymentMethod}${payment.mpesaCode ? ` · ${payment.mpesaCode}` : ""}*
Date of Payment: *${formatShortDate(payment.paymentDate)}*
Date Logged to System: *${formatDateTimeKE(payment.createdAt)}*
${
  creditBalance > 0
    ? `Credit Balance: CR ${formatKES(creditBalance, agency.currency)}`
    : `Remaining Balance: ${formatKES(remainingBalance, agency.currency)}`
}

${agency.receiptThankYouNote}
— ${brandName}${agency.phone ? ` | Tel: ${agency.phone}` : ""}`;

  const handlePrint = () => {
    document.body.classList.add("printing-document");
    window.print();
    setTimeout(() => document.body.classList.remove("printing-document"), 500);
  };

  const handleCloudSendOrRetry = async () => {
    setSendingWa(true);
    try {
      const res = await fetch(
        `/api/payments/${encodeURIComponent(payment.id)}/send-receipt`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "cloud",
            actorRole: "admin",
            actorName: agency.agentSignatureName || "Managing Agent",
          }),
        }
      );
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "WhatsApp receipt dispatch failed.");
      }
      setWaStatus(json.delivery.status);
      setWaSentAt(json.delivery.sentAt || "");
      setWaError(json.delivery.error || "");
      if (json.delivery.status === "sent") {
        onToast?.(
          "success",
          `WhatsApp receipt sent automatically to ${payment.tenantName}!`
        );
      } else if (json.delivery.status === "manual_ready") {
        // The server decides whether Cloud API is configured — never a client
        // env check, which is always empty in the browser and used to show a
        // false "not configured" warning on a perfectly healthy deployment.
        const configured = json.delivery.cloudConfigured !== false;
        onToast?.(
          "info",
          configured
            ? "Receipt queued — click 'Send via wa.me' to deliver it again right now."
            : "WhatsApp Cloud API env vars are missing on the server — click 'Send via wa.me' to deliver it now."
        );
      } else {
        onToast?.("error", json.delivery.error || "WhatsApp delivery failed.");
      }
      await onRefresh?.();
    } catch (err) {
      onToast?.(
        "error",
        err instanceof Error ? err.message : "Could not send WhatsApp receipt."
      );
    } finally {
      setSendingWa(false);
    }
  };

  const handleManualWaSend = async () => {
    const url = buildWhatsAppLink(tenant?.phone, formattedReceiptMessage);
    window.open(url, "_blank", "noopener,noreferrer");
    try {
      const res = await fetch(
        `/api/payments/${encodeURIComponent(payment.id)}/send-receipt`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "manual_sent",
            actorRole: "admin",
            actorName: agency.agentSignatureName || "Managing Agent",
          }),
        }
      );
      const json = await res.json();
      if (res.ok && json.ok) {
        setWaStatus("sent");
        setWaSentAt(json.delivery.sentAt || new Date().toISOString());
        setWaError("");
        onToast?.(
          "success",
          "WhatsApp receipt opened & logged as Sent in audit trail!"
        );
        await onRefresh?.();
      }
    } catch {
      // ignore network error after opening wa.me
    }
  };

  const handleCopyReceiptText = async () => {
    try {
      await navigator.clipboard.writeText(formattedReceiptMessage);
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 2000);
      onToast?.("info", "Formatted WhatsApp receipt copied to clipboard.");
    } catch {
      // ignore
    }
  };

  const handleDownloadHtml = () => {
    const resolvedLogo = agencyLogoSrc(agency.logoUrl);
    const stampHtml =
      agency.stampMode === "image" && agency.stampImageUrl
        ? `<img src="${agency.stampImageUrl}" alt="Official Stamp" style="max-height:110px;opacity:${agency.stampOpacity};transform:rotate(${agency.stampRotation}deg);" />`
        : `<div style="display:inline-block;border:3px double ${agency.stampColor};border-radius:12px;padding:10px 18px;color:${agency.stampColor};text-align:center;opacity:${agency.stampOpacity};transform:rotate(${agency.stampRotation}deg);background:rgba(255,255,255,0.9);">
            <div style="font-size:11px;font-weight:900;letter-spacing:1.8px;">${agency.stampTitle}</div>
            <div style="font-size:9px;font-weight:700;letter-spacing:1.2px;margin-top:2px;">${agency.stampSubtitle}</div>
            <div style="border-top:1px solid ${agency.stampColor};border-bottom:1px solid ${agency.stampColor};margin:6px 0;padding:3px 0;font-size:11px;font-weight:900;">${agency.stampFooter || "PAID & VERIFIED"}</div>
            <div style="font-family:monospace;font-size:10px;font-weight:700;">${formatShortDate(payment.paymentDate)}</div>
          </div>`;
    const sigHtml = agency.agentSignatureUrl?.trim()
      ? `<img src="${agency.agentSignatureUrl}" alt="Agent Signature" style="max-height:44px;object-fit:contain;" />`
      : `<div style="font-family:'Brush Script MT','Segoe Script',Georgia,serif;font-style:italic;font-size:24px;color:#064e3b;">${agency.agentSignatureName || agency.name}</div>`;

    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Rent Receipt ${receiptNo} — ${agency.name}</title>
  <style>
    * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; padding: 32px; }
    .card { position: relative; overflow: hidden; max-width: 720px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 32px; }
    .bg-watermark { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; z-index: 0; }
    .bg-watermark img { width: 320px; height: 320px; object-fit: contain; opacity: 0.08; }
    .layer { position: relative; z-index: 10; }
    .header { display: flex; justify-content: space-between; border-bottom: 2px solid #064e3b; padding-bottom: 18px; gap: 16px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 20px; background: rgba(248,250,252,0.82); padding: 16px; border-radius: 12px; }
    .amount-box { margin-top: 18px; background: rgba(236,253,245,0.86); border: 1px solid #a7f3d0; border-radius: 12px; padding: 16px; display: flex; justify-content: space-between; align-items: center; }
    .footer { margin-top: 24px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; border-top: 1px solid #e2e8f0; padding-top: 18px; }
    .note { margin-top: 16px; background: rgba(255,251,235,0.88); border: 1px solid #fde68a; border-radius: 10px; padding: 12px; font-size: 13px; color: #78350f; }
    @media print { body { background: #fff; padding: 0; } .card { border: none; } }
  </style>
</head>
<body>
  <div class="card">
    <div class="bg-watermark">${resolvedLogo ? `<img src="${resolvedLogo}" alt="" />` : ""}</div>
    <div class="layer">
      <div class="header">
        <div style="display:flex;align-items:center;gap:14px;">
          ${resolvedLogo ? `<img src="${resolvedLogo}" alt="Logo" style="width:52px;height:52px;object-fit:contain;border-radius:10px;" />` : `<div style="width:52px;height:52px;border-radius:10px;background:${agency.stampColor || "#064E3B"};color:#fff;font-weight:900;display:flex;align-items:center;justify-content:center;">${brandInitials(agency.name)}</div>`}
          <div>
            <h1 style="margin:0;font-size:20px;color:#064e3b;">${agency.name}</h1>
            <div style="font-size:12px;color:#b45309;font-weight:700;">${agency.displayName || ""}</div>
            <div style="font-size:11px;color:#64748b;margin-top:2px;">${agency.address} · ${agency.phone}</div>
          </div>
        </div>
        <div style="text-align:right;">
          <div style="display:inline-block;background:#064e3b;color:#fff;font-size:11px;font-weight:700;padding:4px 10px;border-radius:999px;">OFFICIAL RENT RECEIPT</div>
          <div style="font-family:monospace;font-size:14px;font-weight:800;margin-top:6px;">${receiptNo}</div>
          <div style="font-size:11px;color:#334155;">Date of Payment: <strong>${formatShortDate(payment.paymentDate)}</strong></div>
          <div style="font-size:11px;color:#64748b;">Logged to System: <strong>${formatDateTimeKE(payment.createdAt)}</strong></div>
        </div>
      </div>

      <div class="grid">
        <div><div style="font-size:11px;color:#64748b;">TENANT</div><strong>${payment.tenantName}</strong><div style="font-size:12px;color:#475569;">${tenant?.phone || ""}</div></div>
        <div><div style="font-size:11px;color:#64748b;">PROPERTY & UNIT</div><strong>${payment.plotName} — Unit ${payment.unitNumber}</strong></div>
        <div><div style="font-size:11px;color:#64748b;">RENT BILLING PERIOD</div><strong>${formatPeriodLabel(payment.billingPeriod)}</strong></div>
        <div><div style="font-size:11px;color:#64748b;">PAYMENT REFERENCE</div><strong style="font-family:monospace;">${payment.paymentMethod}${payment.mpesaCode ? ` · ${payment.mpesaCode}` : ""}</strong></div>
        <div><div style="font-size:11px;color:#64748b;">DATE OF PAYMENT</div><strong>${formatShortDate(payment.paymentDate)}</strong></div>
        <div><div style="font-size:11px;color:#64748b;">DATE LOGGED TO SYSTEM</div><strong>${formatDateTimeKE(payment.createdAt)}</strong></div>
      </div>

      <div class="amount-box">
        <div>
          <div style="font-size:11px;font-weight:700;color:#065f46;text-transform:uppercase;">Amount Received</div>
          <div style="font-family:monospace;font-size:26px;font-weight:800;color:#064e3b;">${formatKES(payment.amount, agency.currency)}</div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:11px;color:#475569;">Expected: <strong>${formatKES(expectedForPeriod, agency.currency)}</strong></div>
          <div style="font-size:12px;margin-top:4px;color:${remainingBalance > 0 ? "#b91c1c" : "#047857"};font-weight:700;">
            ${creditBalance > 0 ? `Credit Balance: ${formatKES(creditBalance, agency.currency)}` : `Remaining Balance: ${formatKES(remainingBalance, agency.currency)}`}
          </div>
        </div>
      </div>

      <div class="note">${agency.receiptThankYouNote}</div>
      ${
        showApprovalStamp && reviewerName
          ? `<div style="margin-top:12px;border:1px solid #a7f3d0;background:#ecfdf5;border-radius:10px;padding:8px 12px;display:flex;justify-content:space-between;gap:12px;font-size:12px;"><span style="font-weight:900;color:#065f46;text-transform:uppercase;letter-spacing:1.4px;">Approved by</span><strong>${reviewerName}</strong></div>`
          : ""
      }

      <div class="footer">
        <div>
          ${sigHtml}
          <div style="border-top:1px solid #94a3b8;margin-top:4px;padding-top:4px;font-size:10px;color:#334155;">
            <strong>${agency.agentSignatureName || agency.name}</strong><br />
            ${agency.agentSignatureTitle || "Authorized Managing Agent"}
          </div>
          <div style="font-size:10px;color:#64748b;margin-top:6px;">Paybill: <strong>${agency.paybillNumber}</strong> · Prefix: <strong>${agency.accountPrefix}</strong></div>
        </div>
        <div>${stampHtml}</div>
      </div>
      ${complianceFooterHtml(agency)}
    </div>
  </div>
</body>
</html>`;

    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Receipt-${receiptNo}-${payment.unitNumber}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const stampPos = agency.stampPosition || "bottom-right";

  return (
    <div
      className="print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px] sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-modal-title"
    >
      <div className="print-modal-card max-h-[94vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
        {/* Top Action Bar */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-100 text-emerald-800">
              <Receipt className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="receipt-modal-title"
                className="text-sm font-bold text-slate-900"
              >
                Stamped Official Rent Receipt
              </h2>
              <p className="font-numeric text-[11px] text-slate-500">
                {receiptNo}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Receipt format: full A4 document or 80mm thermal roll */}
            <div
              className="inline-flex items-center rounded-full border border-hairline bg-group p-0.5 text-[11px] font-bold"
              role="tablist"
              aria-label="Receipt print format"
            >
              {(
                [
                  { id: "a4" as const, label: "A4" },
                  { id: "thermal" as const, label: "80mm thermal" },
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="tab"
                  aria-selected={printFormat === option.id}
                  onClick={() => setPrintFormat(option.id)}
                  className={`rounded-full px-2.5 py-1 transition ${
                    printFormat === option.id
                      ? "bg-forest text-white shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>

            {tenant && onOpenThankYou && (
              <button
                type="button"
                onClick={() => onOpenThankYou(tenant, payment)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 transition hover:bg-amber-100"
              >
                <MessageSquareHeart className="h-3.5 w-3.5" />
                Thank You
              </button>
            )}
            <button
              type="button"
              onClick={handleDownloadHtml}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" />
              Download
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-3.5 py-2 text-xs font-bold text-white transition hover:bg-[#047857]"
            >
              <Printer className="h-3.5 w-3.5" />
              {printFormat === "thermal" ? "Print 80mm" : "Print / PDF"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="Close receipt"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Automated WhatsApp Receipt Delivery Control Bar (non-printing) */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2.5 border-b border-emerald-100 bg-emerald-50/60 px-5 py-3 text-xs">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-emerald-950">
                WhatsApp Receipt Delivery:
              </span>
              <WhatsAppStatusBadge status={waStatus} />
              {waSentAt && (
                <span className="text-[11px] text-emerald-800">
                  · {formatDateTimeKE(waSentAt)}
                </span>
              )}
            </div>
            {waError && waStatus !== "sent" && (
              <p className="text-[11px] text-slate-600">{waError}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleManualWaSend()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-2xs transition hover:bg-emerald-700"
            >
              <Send className="h-3.5 w-3.5" />
              Send via wa.me
            </button>
            <button
              type="button"
              disabled={sendingWa}
              onClick={() => void handleCloudSendOrRetry()}
              className="inline-flex items-center gap-1 rounded-xl border border-emerald-300 bg-white px-2.5 py-1.5 text-xs font-bold text-emerald-900 transition hover:bg-emerald-50 disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${sendingWa ? "animate-spin" : ""}`}
              />
              {waStatus === "sent" ? "Re-send API" : "Auto-Send API"}
            </button>
            <button
              type="button"
              onClick={() => void handleCopyReceiptText()}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              {copiedText ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy Text
                </>
              )}
            </button>
          </div>
        </div>

        {/* Printable Receipt Body */}
        <div
          className={`printable-sheet relative overflow-hidden bg-white p-6 sm:p-8 ${
            printFormat === "thermal" ? "thermal-receipt" : ""
          }`}
        >
          {/* Centered Subtle Background Agency Logo Watermark (8% opacity, print-safe) */}
          <div
            aria-hidden="true"
            className="thermal-hide pointer-events-none absolute inset-0 z-0 flex items-center justify-center select-none"
          >
            {logoSrc ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={logoSrc}
                alt=""
                className="h-72 w-72 object-contain opacity-[0.08] sm:h-80 sm:w-80"
              />
            ) : (
              <span className="font-numeric text-[190px] font-black leading-none text-[#064E3B] opacity-[0.06]">
                {brandInitials(agency.name)}
              </span>
            )}
          </div>

          {stampPos === "center-watermark" && (
            <div className="thermal-hide pointer-events-none absolute inset-0 z-10 flex items-center justify-center opacity-35">
              <OfficialStamp
                config={agency}
                dateText={formatShortDate(payment.paymentDate)}
              />
            </div>
          )}

          {/* Header */}
          <div className="relative z-20 flex flex-col justify-between gap-4 border-b-2 border-[#064E3B] pb-5 sm:flex-row sm:items-start">
            <div className="flex items-center gap-3.5">
              <span className="thermal-hide">
                <BrandLogo agency={agency} baseSizePx={52} />
              </span>
              <div>
                <h3 className="text-xl font-extrabold tracking-tight text-[#064E3B]">
                  {agency.name}
                </h3>
                {agency.displayName && (
                  <p className="text-xs font-bold text-amber-700">
                    {agency.displayName}
                  </p>
                )}
                <p className="mt-0.5 text-[11px] text-slate-600">
                  {agency.address}
                </p>
                <p className="font-numeric text-[11px] text-slate-600">
                  {agency.phone}
                  {agency.secondaryPhone ? ` · ${agency.secondaryPhone}` : ""}
                </p>
              </div>
            </div>

            <div className="text-left sm:text-right">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#064E3B] px-3 py-1 text-[11px] font-bold tracking-wider text-white uppercase">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300" />
                Official Rent Receipt
              </span>
              <p className="font-numeric mt-2 text-sm font-extrabold text-slate-900">
                {receiptNo}
              </p>
              <p className="text-[11px] text-slate-600">
                Date of Payment:{" "}
                <strong className="text-slate-900">
                  {formatShortDate(payment.paymentDate)}
                </strong>
              </p>
              <p className="text-[11px] text-slate-500">
                Logged to System:{" "}
                <strong className="font-numeric text-slate-700">
                  {formatDateTimeKE(payment.createdAt)}
                </strong>
              </p>
              {payment.bankVerified && (
                <p className="mt-1 inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900">
                  <ShieldCheck className="h-3 w-3" />
                  Bank Alert Verified
                </p>
              )}
              {stampPos === "top-right" && (
                <div className="mt-2 flex justify-end">
                  <OfficialStamp
                    config={agency}
                    dateText={formatShortDate(payment.paymentDate)}
                    compact
                  />
                </div>
              )}
            </div>
          </div>

          {/* Receipt Metadata Grid with Both Payment Date & System Logged Timestamp */}
          <div className="relative z-20 mt-5 grid grid-cols-1 gap-3 rounded-2xl border border-slate-200/90 bg-slate-50/75 p-4 sm:grid-cols-2">
            <div>
              <p className="text-[10px] font-bold tracking-wider text-slate-500 uppercase">
                Received From (Tenant)
              </p>
              <p className="mt-0.5 text-sm font-bold text-slate-900">
                {payment.tenantName}
              </p>
              {tenant?.phone && (
                <p className="font-numeric text-xs text-slate-600">
                  {tenant.phone}
                </p>
              )}
            </div>

            <div>
              <p className="text-[10px] font-bold tracking-wider text-slate-500 uppercase">
                Property & Unit
              </p>
              <p className="mt-0.5 text-sm font-bold text-slate-900">
                {payment.plotName}
              </p>
              <p className="font-numeric text-xs font-semibold text-emerald-800">
                Unit {payment.unitNumber}
              </p>
            </div>

            <div>
              <p className="text-[10px] font-bold tracking-wider text-slate-500 uppercase">
                Rent Period
              </p>
              <p className="mt-0.5 text-sm font-bold text-slate-800">
                {formatPeriodLabel(payment.billingPeriod)}
              </p>
            </div>

            <div>
              <p className="text-[10px] font-bold tracking-wider text-slate-500 uppercase">
                Payment Channel & Reference
              </p>
              <p className="mt-0.5 text-sm font-bold text-slate-800">
                {payment.paymentMethod}
                {payment.mpesaCode && (
                  <span className="font-numeric ml-2 rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-extrabold text-emerald-900">
                    {payment.mpesaCode}
                  </span>
                )}
              </p>
            </div>

            <div className="border-t border-slate-200/70 pt-2">
              <p className="text-[10px] font-bold tracking-wider text-slate-500 uppercase">
                Date of Payment (M-Pesa / Actual)
              </p>
              <p className="mt-0.5 text-xs font-extrabold text-slate-900">
                {formatShortDate(payment.paymentDate)}
              </p>
            </div>

            <div className="border-t border-slate-200/70 pt-2">
              <p className="text-[10px] font-bold tracking-wider text-slate-500 uppercase">
                Date Logged to System
              </p>
              <p className="font-numeric mt-0.5 text-xs font-bold text-slate-700">
                {formatDateTimeKE(payment.createdAt)}
              </p>
            </div>
          </div>

          {/* Payment Breakdown Box */}
          <div className="relative z-20 mt-5 overflow-hidden rounded-2xl border border-emerald-200/90 bg-emerald-50/75">
            <div className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center">
              <div>
                <p className="text-[11px] font-bold tracking-wider text-emerald-800 uppercase">
                  Amount Paid (This Receipt)
                </p>
                <p className="font-numeric mt-1 text-3xl font-extrabold tracking-tight text-[#064E3B]">
                  {formatKES(payment.amount, agency.currency)}
                </p>
                {payment.notes && (
                  <p className="mt-1 text-xs text-slate-600">
                    Note: {payment.notes}
                  </p>
                )}
                {/* Itemised charge lines: rent / water / power / penalty. Only
                    printed when the payment actually carries a split or is a
                    utility/penalty charge. */}
                {receiptChargeLines.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-emerald-900/80">
                    {receiptChargeLines.map((line) => (
                      <span key={line.label}>
                        {line.label}:{" "}
                        <strong className="font-numeric">{formatKES(line.amount, agency.currency)}</strong>
                      </span>
                    ))}
                    {payment.paymentMode && (
                      <span className="text-slate-500">
                        · Paid by {paymentModeLabel(payment.paymentMode)}
                        {payment.receivingMode ? ` into ${payment.receivingMode.toUpperCase()}` : ""}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-1.5 rounded-xl border border-slate-200/80 bg-white/95 px-4 py-3 text-xs sm:min-w-[215px]">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-slate-500">Period Expected</span>
                  <span className="font-numeric font-bold text-slate-800">
                    {formatKES(expectedForPeriod, agency.currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-slate-500">Total Paid (Period)</span>
                  <span className="font-numeric font-bold text-emerald-700">
                    {formatKES(totalPaidInPeriod, agency.currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-1.5">
                  <span className="font-semibold text-slate-700">
                    {creditBalance > 0 ? "Credit Balance" : "Remaining Balance"}
                  </span>
                  <span
                    className={`font-numeric font-extrabold ${
                      remainingBalance > 0
                        ? "text-red-600"
                        : "text-emerald-700"
                    }`}
                  >
                    {creditBalance > 0
                      ? `CR ${formatKES(creditBalance, agency.currency)}`
                      : formatKES(remainingBalance, agency.currency)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Configurable Thank You Note */}
          {agency.receiptThankYouNote && (
            <div className="relative z-20 mt-5 rounded-xl border border-amber-200/90 bg-amber-50/80 px-4 py-3 text-xs leading-relaxed text-amber-950">
              <p className="text-[10px] font-bold tracking-wider text-amber-800 uppercase">
                Appreciation Note
              </p>
              <p className="mt-0.5 font-medium">{agency.receiptThankYouNote}</p>
            </div>
          )}

          {/* Configurable approval stamp — A4 sheet and 80mm roll alike */}
          {showApprovalStamp && reviewerName && (
            <div className="relative z-20 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300/80 bg-emerald-50/70 px-4 py-2">
              <p className="text-[10px] font-extrabold tracking-wider text-emerald-900 uppercase">
                Approved by
              </p>
              <p className="text-xs font-extrabold text-slate-900">{reviewerName}</p>
            </div>
          )}

          {/* Footer: Agent Signature + Paybill Details + Official Mbwana Stamp */}
          <div
            className={`relative z-20 mt-6 flex flex-col gap-5 border-t border-slate-200 pt-5 sm:flex-row sm:items-end sm:justify-between ${
              stampPos === "bottom-left" ? "sm:flex-row-reverse" : ""
            }`}
          >
            <div className="space-y-3">
              {provisional ? (
                /* Unsigned slip: a provisional receipt must never look signed. */
                <div className="rounded-lg border border-dashed border-amber-400 bg-amber-50 px-3 py-2">
                  <p className="text-[10px] font-extrabold tracking-wider text-amber-900 uppercase">
                    PROVISIONAL — PENDING APPROVAL
                  </p>
                  <p className="mt-0.5 text-[10px] text-amber-900/80">
                    This slip is not a signed receipt. The Managing Agent&apos;s signature is printed
                    once the payment is approved.
                  </p>
                </div>
              ) : (
                <div className="inline-flex flex-col items-start">
                  <div className="flex min-h-[44px] items-end">
                    {signatureSnapshot.startsWith("data:image/") ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={signatureSnapshot}
                        alt={`${signerName || "Managing Agent"} signature`}
                        className="max-h-12 max-w-[190px] object-contain mix-blend-multiply"
                      />
                    ) : signatureSnapshot ? (
                      <span
                        className="text-2xl leading-none italic text-[#064E3B]"
                        style={{
                          fontFamily:
                            '"Brush Script MT", "Segoe Script", "Snell Roundhand", "Apple Chancery", Georgia, serif',
                        }}
                      >
                        {signatureSnapshot}
                      </span>
                    ) : (
                      <AgentSignature agency={agency} />
                    )}
                  </div>
                  <div className="mt-1 min-w-[185px] border-t border-slate-400 pt-1">
                    <p className="text-[10px] font-extrabold tracking-wide text-slate-800 uppercase">
                      {signerName || reviewerName || "Authorized Managing Agent"}
                    </p>
                    <p className="text-[9.5px] font-medium text-slate-500">
                      {signerTitle}
                      {approvedAtText ? ` · Approved ${approvedAtText}` : ""}
                    </p>
                  </div>
                </div>
              )}
              <div className="space-y-0.5 text-[11px] text-slate-600">
                <p>
                  M-Pesa Paybill:{" "}
                  <strong className="font-numeric text-slate-800">
                    {agency.paybillNumber}
                  </strong>{" "}
                  · Prefix:{" "}
                  <strong className="font-numeric text-slate-800">
                    {agency.accountPrefix}
                  </strong>
                </p>
                {/* Every active receiving rail, so a tenant can pay the balance
                    into whichever account their agency actually collects on. */}
                {(agency.receivingRails ?? []).slice(0, 3).map((line) => (
                  <p key={line} className="text-[10px] text-slate-500">
                    {line}
                  </p>
                ))}
              </div>
            </div>

            {!provisional && (stampPos === "bottom-right" || stampPos === "bottom-left") && (
              <div className="flex flex-col items-center gap-2 sm:items-end">
                {showApprovalStamp && stampIsVisible(receiptStamp) ? (
                  <DigitalStamp
                    stamp={receiptStamp}
                    dateText={formatShortDate(payment.paymentDate)}
                    size={132}
                  />
                ) : (
                  showApprovalStamp && (
                    <OfficialStamp
                      config={agency}
                      dateText={formatShortDate(payment.paymentDate)}
                    />
                  )
                )}
                {landlordSigned && (
                  <div className="flex flex-col items-center gap-1">
                    <DigitalStamp
                      stamp={landlordStamp}
                      dateText={formatShortDate(payment.landlordSignedAt || payment.paymentDate)}
                      size={104}
                    />
                    {payment.landlordSignatureSnapshot?.startsWith("data:image/") ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={payment.landlordSignatureSnapshot}
                        alt="Landlord signature"
                        className="max-h-9 max-w-[130px] object-contain mix-blend-multiply"
                      />
                    ) : (
                      <span
                        className="text-base italic text-[#064E3B]"
                        style={{
                          fontFamily:
                            '"Brush Script MT", "Segoe Script", Georgia, serif',
                        }}
                      >
                        {payment.landlordSignatureSnapshot}
                      </span>
                    )}
                    <p className="text-[9px] font-bold text-slate-600 uppercase">
                      {payment.landlordSignedByName || "Landlord"} · Stage 3 sign-off
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          {/*
           * Locked platform credit — the very last line of the slip, A4 or 80mm.
           * It is not editable, not plan-gated, and carries no platform phone or
           * email: the agency's own contacts are the only ones printed above.
           */}
          <p className="powered-by relative z-20 mt-4 border-t border-dashed border-slate-300 pt-2 text-center text-[9.5px] font-semibold text-slate-400">
            {PLATFORM_CREDIT.label}
          </p>
        </div>
      </div>
    </div>
  );
}
