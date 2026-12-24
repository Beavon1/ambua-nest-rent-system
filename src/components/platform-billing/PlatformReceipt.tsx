import { formatKES } from "@/lib/format";
import { formatEAT } from "@/lib/time-eat";
import { PLATFORM_COMPLIANCE } from "@/components/ComplianceFooter";
import { PLATFORM_TILL_DEFAULT, PLATFORM_TILL_OWNER_DEFAULT } from "@/lib/platform-billing-core";
import type { PlatformReceiptData } from "./types";

/** Single canonical brand + contact line for every billing output. */
export const PLATFORM_BILLING_IDENTITY = {
  legalName: "Ambua Nest Realty",
  till: PLATFORM_TILL_DEFAULT,
  tillOwner: PLATFORM_TILL_OWNER_DEFAULT,
  phone: PLATFORM_COMPLIANCE.phone,
  email: PLATFORM_COMPLIANCE.contactEmail,
  businessRegNo: PLATFORM_COMPLIANCE.businessRegNo,
  kraPin: PLATFORM_COMPLIANCE.kraPin,
  address: PLATFORM_COMPLIANCE.registeredAddress,
} as const;

export type PlatformReceiptVariant = "a4" | "thermal80" | "thermal58" | "thermal";

function planLine(receipt: PlatformReceiptData): string {
  if (receipt.kind !== "subscription" || !receipt.planTier) return receipt.kind;
  return `${receipt.planTier[0].toUpperCase()}${receipt.planTier.slice(1)} plan · ${receipt.months} month${receipt.months === 1 ? "" : "s"}`;
}

/**
 * Printable platform-billing receipt (presentational, server-safe).
 *
 * `a4` renders the full document; `thermal` / `thermal80` renders the 80mm
 * slip (72mm print area); `thermal58` renders the compact 58mm slip (50mm
 * print area). ALL variants consistently display the required evidence:
 * agency name, M-Pesa Till 9597373 (Beavon Atambo), `mpesa_receipt_number`,
 * invoice reference and the East Africa Time payment timestamp.
 */
export function PlatformReceipt({
  receipt,
  variant = "a4",
}: {
  receipt: PlatformReceiptData;
  variant?: PlatformReceiptVariant;
}) {
  const paidAt = formatEAT(receipt.paidAt || receipt.generatedAt);
  const amount = formatKES(receipt.amount, receipt.currency || "KES");
  const thermal = variant !== "a4";
  const narrow = variant === "thermal58";

  if (thermal) {
    return (
      <div
        className={`mx-auto bg-white px-1 py-2 font-mono text-black ${
          narrow ? "w-[50mm] text-[9.5px] leading-snug" : "w-[72mm] text-[11px] leading-relaxed"
        }`}
      >
        <p className={`text-center font-bold ${narrow ? "text-[11px]" : "text-[13px]"}`}>
          AMBUA NEST REALTY
        </p>
        <p className="text-center text-[9px]">portal.ambuanestrealty.co.ke</p>
        <p className="text-center text-[10px] font-bold">PLATFORM BILLING RECEIPT</p>
        <div className="my-2 border-t-2 border-black" />
        <p className="flex justify-between gap-1">
          <span>Agency</span>
          <strong className="max-w-[65%] break-words text-right">{receipt.agencyName}</strong>
        </p>
        <p className="flex justify-between gap-1">
          <span>Receipt No</span>
          <strong className="text-right">{receipt.receiptNumber}</strong>
        </p>
        <p className="flex justify-between gap-1">
          <span>Invoice</span>
          <strong className="text-right">{receipt.invoiceReference}</strong>
        </p>
        <p className="flex justify-between gap-1">
          <span>Payment Ref</span>
          <strong className="text-right">{receipt.paymentReference}</strong>
        </p>
        <p className="flex justify-between gap-1">
          <span>For</span>
          <strong className="max-w-[60%] text-right">{planLine(receipt)}</strong>
        </p>
        <div className="my-2 border-t border-black" />
        <p className="flex justify-between gap-1">
          <span>M-Pesa Till</span>
          <strong>{receipt.till}</strong>
        </p>
        <p className="flex justify-between gap-1">
          <span>Till holder</span>
          <strong className="text-right">{receipt.tillOwner}</strong>
        </p>
        <p className="flex justify-between gap-1">
          <span>M-Pesa code</span>
          <strong className="break-all text-right">{receipt.mpesaReceiptNumber}</strong>
        </p>
        <p className="flex justify-between gap-1">
          <span>Phone</span>
          <strong className="text-right">{receipt.phone}</strong>
        </p>
        <p className="flex justify-between gap-1">
          <span>Paid at (EAT)</span>
          <strong className="text-right">{paidAt}</strong>
        </p>
        <div className="my-2 border-t-2 border-black" />
        <p className="flex justify-between gap-1 text-[13px]">
          <span>TOTAL PAID</span>
          <strong>{amount}</strong>
        </p>
        <div className="mt-2 border-2 border-black px-1 py-1 text-center font-bold">
          PAID &amp; VERIFIED
        </div>
        <p className="mt-2 text-center text-[9px]">
          Confirmed server-side against the Safaricom Daraja callback.
          <br />
          Till {receipt.till || PLATFORM_BILLING_IDENTITY.till} ({receipt.tillOwner || PLATFORM_BILLING_IDENTITY.tillOwner})
          <br />
          {PLATFORM_BILLING_IDENTITY.phone} · {PLATFORM_BILLING_IDENTITY.email}
          <br />
          {PLATFORM_BILLING_IDENTITY.legalName.toUpperCase()} · Reg: {PLATFORM_BILLING_IDENTITY.businessRegNo} · KRA PIN: {PLATFORM_BILLING_IDENTITY.kraPin}
        </p>
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="pointer-events-none absolute -right-8 top-16 rotate-[-14deg] rounded-lg border-4 border-emerald-600/25 px-4 py-1.5 text-xl font-black uppercase tracking-widest text-emerald-600/25">
        Paid
      </div>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-slate-900 pb-4">
        <div>
          <p className="text-lg font-black text-slate-900">Ambua Nest Realty</p>
          <p className="text-[11px] text-slate-500">portal.ambuanestrealty.co.ke · Eldoret, Uasin Gishu County</p>
          <p className="mt-1 text-[11px] font-semibold text-slate-600">Platform Billing Receipt</p>
        </div>
        <div className="text-right text-[11px] text-slate-600">
          <p>Receipt No: <strong className="text-slate-900">{receipt.receiptNumber}</strong></p>
          <p>Invoice: <strong className="text-slate-900">{receipt.invoiceReference}</strong></p>
          <p>Payment Ref: <strong className="text-slate-900">{receipt.paymentReference}</strong></p>
        </div>
      </div>

      <dl className="mt-4 space-y-2 text-[12px]">
        {(
          [
            ["Billed agency", receipt.agencyName],
            [
              "Charged for",
              receipt.description && receipt.kind === "custom" ? receipt.description : planLine(receipt),
            ],
            ...(receipt.description && receipt.kind !== "custom"
              ? [["Details", receipt.description] as [string, string]]
              : []),
            ["M-Pesa Till", `Till ${receipt.till} (${receipt.tillOwner})`],
            ["M-Pesa receipt code", receipt.mpesaReceiptNumber],
            ["Payer phone", receipt.phone],
            ["Paid at (EAT)", paidAt],
          ] as Array<[string, string]>
        ).map(([label, value]) => (
            <div key={label} className="flex items-start justify-between gap-4">
              <dt className="shrink-0 font-semibold text-slate-500">{label}</dt>
              <dd className="text-right font-bold text-slate-800">{value}</dd>
            </div>
          ))}
      </dl>

      <div className="mt-5 flex items-end justify-between border-t border-slate-200 pt-4">
        <p className="text-[11px] text-slate-500">
          Settled automatically against the Safaricom Daraja callback for this
          payment reference; the same receipt number can never be credited
          twice.
        </p>
        <p className="shrink-0 text-right">
          <span className="block text-[10px] font-bold uppercase tracking-wide text-slate-400">
            Total paid
          </span>
          <strong className="text-2xl font-black text-slate-900">{amount}</strong>
        </p>
      </div>
      <p className="mt-4 border-t border-slate-200 pt-2.5 text-center text-[9.5px] leading-relaxed text-slate-500">
        <strong className="text-slate-700">{PLATFORM_BILLING_IDENTITY.legalName.toUpperCase()}</strong>
        {" · Reg: "}{PLATFORM_BILLING_IDENTITY.businessRegNo}
        {" · KRA PIN: "}{PLATFORM_BILLING_IDENTITY.kraPin}
        {" · "}{PLATFORM_BILLING_IDENTITY.address}
        <br />
        {PLATFORM_BILLING_IDENTITY.phone} · {PLATFORM_BILLING_IDENTITY.email}
        {" · M-Pesa Till "}{receipt.till || PLATFORM_BILLING_IDENTITY.till} ({receipt.tillOwner || PLATFORM_BILLING_IDENTITY.tillOwner})
      </p>
    </div>
  );
}
