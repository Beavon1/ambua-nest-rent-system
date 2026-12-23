import React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import QRCode from "qrcode";
import { db } from "@/db";
import { agencies, payments, plots, tenants } from "@/db/schema";
import { ThermalPrintButton } from "@/components/ThermalPrintButton";
import { formatKES, formatPeriodLabel, formatShortDate, getCurrentPeriod } from "@/lib/format";
import { decodeTransactionMeta } from "@/lib/mpesa-parse";
import { payToLabel } from "@/lib/pay-to";
import { chargeLabel, isVoidedPayment, roundMoney } from "@/lib/payment-allocation";
import { ordinal, resolvePlotTerms, tenantRentDueDate } from "@/lib/plot-terms";
import { agencyPublicPhone } from "@/lib/platform-contact";
import { loadPortalContext } from "@/lib/portal-server";
import { canOpenReceipt } from "@/lib/receipt-access";
import { issueReceiptVerification } from "@/lib/receipt-verification";
import { formatEAT } from "@/lib/time-eat";
import { getWorkspacePayload } from "@/lib/workspace-server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "80mm receipt",
  robots: { index: false, follow: false },
};

const SLIP_ID = "thermal-slip";
/** A paper receipt is kept for years, so its QR code must keep working. */
const QR_VALID_DAYS = 1095;

/**
 * `80mm auto` is what the printer driver expects; browsers that reject an
 * automatic length keep the line above it, and ThermalPrintButton then sets the
 * exact length. Everything is solid black on white: thermal heads print greys
 * and fills as smudges.
 */
const SLIP_CSS = `
  #${SLIP_ID} { width: 72mm; margin: 0 auto; padding: 2mm 0; background: #fff; color: #000;
    font: 500 11.5px/1.35 var(--font-sans), Arial, sans-serif; font-variant-numeric: tabular-nums; }
  #${SLIP_ID} * { color: #000; background: transparent; }
  #${SLIP_ID} .rule { border-top: 2px solid #000; margin: 2mm 0; }
  #${SLIP_ID} .box { border: 2px solid #000; padding: 1.5mm 2mm; margin: 2mm 0; }
  #${SLIP_ID} .line { display: flex; justify-content: space-between; gap: 3mm; }
  #${SLIP_ID} .line > :last-child { text-align: right; font-weight: 700; overflow-wrap: anywhere; }
  #${SLIP_ID} .line > .amount { white-space: nowrap; overflow-wrap: normal; }
  #${SLIP_ID} svg { width: 34mm; height: 34mm; display: block; margin: 0 auto; }
  @media print {
    @page { size: 80mm auto; margin: 2mm; }
    html, body { background: #fff !important; }
    #${SLIP_ID} { padding: 0; }
  }
`;

type PaymentRow = typeof payments.$inferSelect;

/** One line per thing the money paid for, with its billing month. */
function allocationLines(row: PaymentRow): Array<{ label: string; amount: number }> {
  const month = formatPeriodLabel(row.billingPeriod);
  const parts = [
    { label: `Rent, ${month}`, amount: row.rentAmount },
    { label: "Lockout penalty", amount: row.penaltyAmount },
    { label: "Security deposit", amount: row.depositAmount },
    { label: `Water, ${month}`, amount: row.waterAmount },
    { label: `Electricity, ${month}`, amount: row.powerAmount },
  ].filter((part) => Number(part.amount) > 0);
  const rest = roundMoney(row.amount - parts.reduce((sum, part) => sum + Number(part.amount), 0));
  if (rest > 0) {
    const label = parts.length > 0 ? "Rent" : chargeLabel(row);
    parts.push({ label: label === "Security Deposit" ? label : `${label}, ${month}`, amount: rest });
  }
  return parts;
}

export default async function ThermalReceiptPage({
  params,
}: {
  params: Promise<{ paymentId: string }>;
}) {
  const { paymentId } = await params;
  const context = await loadPortalContext().catch(() => null);
  if (!context) redirect("/login");
  const { session } = context;

  const [row] = await db
    .select({ payment: payments, tenant: tenants, plot: plots, agency: agencies })
    .from(payments)
    .innerJoin(agencies, eq(payments.agencyId, agencies.id))
    .leftJoin(tenants, eq(payments.tenantId, tenants.id))
    .leftJoin(plots, eq(payments.plotId, plots.id))
    .where(and(eq(payments.id, paymentId), eq(payments.agencyId, session.agencyId)))
    .limit(1);
  if (!row || !canOpenReceipt(session, row.payment, row.plot)) notFound();
  const { payment, tenant, plot, agency } = row;

  // A split payment prints as one receipt, but only this tenant's part of it.
  const group = payment.splitGroupId.trim();
  const rows = group
    ? await db
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.agencyId, session.agencyId),
            eq(payments.splitGroupId, group),
            eq(payments.tenantId, payment.tenantId)
          )
        )
        .orderBy(asc(payments.createdAt), asc(payments.id))
    : [payment];
  const voided = isVoidedPayment(payment);
  const counted = voided ? rows : rows.filter((item) => !isVoidedPayment(item));
  const lines = counted.flatMap(allocationLines);
  const total = roundMoney(counted.reduce((sum, item) => sum + item.amount, 0));
  const pending = (payment.approvalStatus || "approved") !== "approved";

  const workspace = await getWorkspacePayload(getCurrentPeriod(), session.agencyId);
  const account = workspace.tenants.find((item) => item.id === payment.tenantId);
  const balance =
    account && (account.status === "active" || account.status === "notice")
      ? roundMoney(account.payable.total)
      : null;

  const issuer = (payment.createdByName || payment.approvedByName || session.actorName || "").trim();
  const issued = await issueReceiptVerification({
    agencyId: session.agencyId,
    paymentId: payment.id,
    issuedBy: session.actorName || issuer || "Agency",
    expiresInDays: QR_VALID_DAYS,
  });
  const head = await headers();
  const base =
    process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "") ||
    `${head.get("x-forwarded-proto") ?? "https"}://${head.get("x-forwarded-host") ?? head.get("host") ?? ""}`;
  const qr = issued.path
    ? await QRCode.toString(`${base}${issued.path}`, { type: "svg", margin: 0, errorCorrectionLevel: "M" })
    : "";

  const phone = agency.isPlatformOwner ? "0722712935" : agencyPublicPhone(agency.phone, false);
  // Only a time read from the M-Pesa message: a date alone has no time to print.
  const paidTime = decodeTransactionMeta(payment.stageReceiptJson).transactionTime;
  const terms = resolvePlotTerms(plot, agency);
  const dueDate = tenantRentDueDate(payment.billingPeriod, terms, tenant?.moveInDate);
  const facts: Array<[string, string]> = [
    ["Receipt no.", payment.verificationCode || payment.id.toUpperCase()],
    ["Paid on", [formatShortDate(payment.paymentDate), paidTime].filter(Boolean).join(", ")],
    ["Plot", plot?.name ?? "-"],
    ["Unit", tenant?.unitNumber ?? "-"],
    ["Tenant", tenant?.fullName ?? "-"],
    ...(dueDate
      ? ([["Rent due", `${formatShortDate(dueDate)} (${ordinal(terms.rentDueDay)} monthly)`]] as Array<[string, string]>)
      : []),
    ["Method", payment.paymentMethod || "M-Pesa"],
    ["M-Pesa code", payment.mpesaCode || "-"],
  ];

  return (
    <main className="min-h-screen bg-canvas py-6 print:min-h-0 print:bg-white print:py-0">
      <style>{SLIP_CSS}</style>
      <div className="no-print mx-auto mb-4 flex max-w-sm flex-wrap items-center justify-center gap-3 px-4">
        <ThermalPrintButton targetId={SLIP_ID} />
        <Link
          href={`/print/receipt/${encodeURIComponent(payment.id)}`}
          className="tap-target inline-flex items-center rounded-xl border border-hairline-strong bg-white px-4 text-sm font-bold text-forest"
        >
          A4 receipt
        </Link>
      </div>

      <article id={SLIP_ID}>
        <header style={{ textAlign: "center" }}>
          <h1 style={{ fontSize: "17px", fontWeight: 800 }}>{agency.name.toUpperCase()}</h1>
          <p style={{ fontWeight: 700 }}>{[phone, payToLabel(agency, plot)].filter(Boolean).join("  |  ")}</p>
        </header>
        <div className="rule" />
        <p style={{ textAlign: "center", fontSize: "13px", fontWeight: 800 }}>
          {voided ? "VOIDED RECEIPT" : pending ? "PROVISIONAL, NOT YET APPROVED" : "PAYMENT RECEIPT"}
        </p>
        <div className="rule" />
        {facts.map(([label, value]) => (
          <p key={label} className="line">
            <span>{label}</span>
            <span>{value}</span>
          </p>
        ))}
        <div className="rule" />
        <p style={{ fontWeight: 800 }}>Paid for</p>
        {lines.map((line, index) => (
          <p key={index} className="line">
            <span>{line.label}</span>
            <span className="amount">{formatKES(line.amount)}</span>
          </p>
        ))}
        <p className="box line" style={{ fontSize: "15px", fontWeight: 800 }}>
          <span>TOTAL</span>
          <span className="amount">{formatKES(total)}</span>
        </p>
        {account && balance !== null && (
          <>
            <p className="line">
              <span>Rent balance</span>
              <span className="amount">
                {account.payable.rentBalance < 0
                  ? `CR ${formatKES(Math.abs(account.payable.rentBalance))}`
                  : formatKES(account.payable.rentBalance)}
              </span>
            </p>
            <p className="line">
              <span>Water balance</span>
              <span className="amount">
                {account.payable.waterBalance < 0
                  ? `CR ${formatKES(Math.abs(account.payable.waterBalance))}`
                  : formatKES(account.payable.waterBalance)}
              </span>
            </p>
            <p className="line" style={{ fontWeight: 800 }}>
              <span>{balance < 0 ? "Credit on account" : "Combined payable"}</span>
              <span className="amount">{formatKES(Math.abs(balance))}</span>
            </p>
          </>
        )}
        <div className="rule" />
        {qr && (
          <>
            <div dangerouslySetInnerHTML={{ __html: qr }} />
            <p style={{ textAlign: "center", marginTop: "1mm" }}>Scan to verify this receipt</p>
          </>
        )}
        <div className="rule" />
        <p className="line">
          <span>Issued by</span>
          <span>{issuer || "-"}</span>
        </p>
        <p className="line">
          <span>Printed</span>
          <span>{formatEAT(new Date())}</span>
        </p>
      </article>
    </main>
  );
}
