import React from "react";
import Link from "next/link";
import { CheckCircle2, ShieldAlert } from "lucide-react";
import { resolveReceiptVerification } from "@/lib/receipt-verification";
import { formatKES } from "@/lib/format";
import { formatEAT } from "@/lib/time-eat";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Verify a receipt — Ambua Nest Realty",
  robots: { index: false, follow: false },
};

/**
 * Public, scoped receipt verification.
 *
 * The token resolves to exactly one payment, so this page cannot be walked to
 * another unit, tenant or statement. Read-only and revocable by the agency.
 */
export default async function VerifyReceiptPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const resolved = await resolveReceiptVerification(token);

  if (!resolved.ok) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-3xl border border-rose-200 bg-white p-6 text-center shadow-xl">
          <ShieldAlert className="mx-auto h-8 w-8 text-rose-600" />
          <p className="mt-2 text-sm font-extrabold text-slate-900">Receipt not verified</p>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-600">{resolved.error}</p>
          <p className="mt-3 text-[11px] text-slate-400">
            Ambua Nest Realty · +254 722 712 935
          </p>
        </div>
      </main>
    );
  }

  const { receipt, views, expiresAt } = resolved;
  const rows: [string, string][] = [
    ["Tenant", receipt.tenantName],
    ["Phone", "hidden for privacy"],
    ["Unit / room", receipt.unitNumber || "—"],
    ["Property", receipt.plotName],
    ["Amount paid", formatKES(receipt.amount)],
    ["Channel", receipt.paymentMethod],
    ["M-Pesa code", receipt.mpesaCode || "—"],
    ["Billing period", receipt.billingPeriodLabel || "—"],
    ["Payment date", formatEAT(receipt.paymentDate)],
    ["Recorded", receipt.recordedAt],
    ["Stage", receipt.stageLabel],
    ["Verification code", receipt.verificationCode || "—"],
  ];

  return (
    <main className="flex min-h-screen items-start justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-lg rounded-3xl border border-emerald-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-black uppercase tracking-[0.18em] text-[#064E3B]">
              Ambua Nest Realty
            </p>
            <h1 className="mt-1 flex items-center gap-1.5 text-lg font-extrabold text-slate-900">
              <CheckCircle2 className="h-5 w-5 text-emerald-600" /> Receipt verified
            </h1>
            <p className="mt-1 text-[11px] text-slate-500">
              This receipt exists on the agency ledger. Only this single receipt is shown.
            </p>
          </div>
          <span className="rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-black text-emerald-800 ring-1 ring-emerald-300">
            {receipt.watermark}
          </span>
        </div>

        <dl className="mt-4 divide-y divide-slate-200 text-[12px]">
          {rows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3 py-1.5">
              <dt className="text-slate-500">{label}</dt>
              <dd className="text-right font-bold text-slate-900">{value}</dd>
            </div>
          ))}
        </dl>

        {receipt.approvalTrail.length > 0 && (
          <div className="mt-3 rounded-xl bg-slate-50 p-2.5 text-[11px]">
            <p className="text-[10px] font-black uppercase tracking-wide text-slate-500">
              Approval trail
            </p>
            {receipt.approvalTrail.map((entry) => (
              <p key={entry.label} className="mt-0.5 flex justify-between gap-2">
                <span className="font-semibold">{entry.label}</span>
                <span className="text-slate-500">
                  {entry.by} · {entry.at}
                </span>
              </p>
            ))}
          </div>
        )}

        <p className="mt-3 text-[10px] text-slate-400">
          Verified {views} time(s) · link valid until {expiresAt ? formatEAT(expiresAt) : "revoked"} ·
          the agency can revoke this link at any time.
        </p>
        <p className="mt-2 text-center text-[10px] text-slate-400">
          Ambua Nest Realty · BRS BN-P7SEBWY7 · KRA PIN A017460595Z ·{" "}
          <Link href="/" className="underline">
            ambua-nest-rent-system.onrender.com
          </Link>
        </p>
      </div>
    </main>
  );
}
