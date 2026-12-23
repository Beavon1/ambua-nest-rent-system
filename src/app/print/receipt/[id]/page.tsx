import React from "react";
import Link from "next/link";
import { rentCredit } from "@/lib/payment-allocation";
import { redirect } from "next/navigation";
import { and, asc, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { agencies, payments, plots, tenants } from "@/db/schema";
import { PLATFORM_DEFAULT_PHONES } from "@/lib/platform-contact";
import { ComplianceFooter, PLATFORM_CREDIT } from "@/components/ComplianceFooter";
import { PrintActions } from "@/components/PrintActions";
import { DigitalStamp } from "@/components/DigitalStamp";
import { parseStampJson, stampIsVisible } from "@/lib/signature-types";
import { loadPortalContext } from "@/lib/portal-server";
import { formatKES, formatPeriodLabel } from "@/lib/format";
import { formatEAT } from "@/lib/time-eat";
import {
  approvalTrail,
  receiptWatermarks,
  stageDefinition,
  stageOf,
} from "@/lib/receipt-stages";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Official rent receipt",
  robots: { index: false, follow: false },
};

/** Sparkline of the tenant's last payments (payment performance at a glance). */
function PerformanceSparkline({ values }: { values: number[] }) {
  if (values.length < 2) {
    return <span className="text-[10px] text-slate-500">Not enough history yet</span>;
  }
  const width = 180;
  const height = 34;
  const max = Math.max(...values, 1);
  const step = width / (values.length - 1);
  const points = values
    .map((value, index) => `${Math.round(index * step)},${Math.round(height - (value / max) * (height - 4) - 2)}`)
    .join(" ");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-label="Payment performance">
      <polyline points={points} fill="none" stroke="#064E3B" strokeWidth="1.6" />
      {values.map((value, index) => (
        <circle
          key={index}
          cx={Math.round(index * step)}
          cy={Math.round(height - (value / max) * (height - 4) - 2)}
          r="1.8"
          fill="#064E3B"
        />
      ))}
    </svg>
  );
}

export default async function A4ReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ thermal?: string }>;
}) {
  const { id } = await params;
  const { thermal } = await searchParams;
  const isThermal = thermal === "1";
  const context = await loadPortalContext().catch(() => null);
  if (!context) redirect("/login");

  const [row] = await db
    .select({ payment: payments, tenant: tenants, plot: plots, agency: agencies })
    .from(payments)
    .leftJoin(tenants, eq(payments.tenantId, tenants.id))
    .leftJoin(plots, eq(payments.plotId, plots.id))
    .leftJoin(agencies, eq(payments.agencyId, agencies.id))
    .where(
      and(eq(payments.id, id), eq(payments.agencyId, context.session.agencyId))
    )
    .limit(1);

  if (!row) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <p className="text-sm font-bold text-slate-900">Receipt not found</p>
        <Link href="/dashboard" className="mt-2 inline-block text-xs font-bold text-emerald-700 underline">
          Back to the console
        </Link>
      </main>
    );
  }

  // Landlord/caretaker sessions may only print their own plot's receipts.
  const role = context.info.role;
  if (
    role === "landlord" &&
    row.plot?.landlordName &&
    context.session.landlordName &&
    row.plot.landlordName.toLowerCase() !== context.session.landlordName.toLowerCase()
  ) {
    redirect("/portal");
  }
  if (
    role === "caretaker" &&
    row.plot?.caretakerName &&
    context.session.caretakerName &&
    row.plot.caretakerName.toLowerCase() !== context.session.caretakerName.toLowerCase()
  ) {
    redirect("/portal");
  }

  const history = await db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.tenantId, row.payment.tenantId),
        eq(payments.agencyId, row.payment.agencyId),
        ne(payments.approvalStage, "voided")
      )
    )
    .orderBy(asc(payments.paymentDate))
    .limit(12);

  const stage = stageOf(row.payment.approvalStage);
  const agencyName = (row.agency?.name ?? "").trim();
  const definition = stageDefinition(stage, agencyName);
  const watermarks = receiptWatermarks({
    stage,
    creditApplied: Number(row.payment.creditApplied) || 0,
  });
  const trail = approvalTrail(row.payment);
  const amount = Number(row.payment.amount) || 0;
  const credit = Number(row.payment.creditApplied) || 0;
  const verificationCode = row.payment.verificationCode || "—";
  /**
   * White-label guard: an external agency that never set its own number
   * inherits the seeded platform default, and Ambua Nest Realty's line must
   * never print on somebody else's receipt.
   */
  const platformDefaultPhones = PLATFORM_DEFAULT_PHONES;
  const agency =
    row.agency &&
    !row.agency.isPlatformOwner &&
    platformDefaultPhones.has((row.agency.phone || "").trim())
      ? { ...row.agency, phone: "", secondaryPhone: "" }
      : row.agency;
  /**
   * Configurable approval stamp. The agency opts in from Settings; the reviewer
   * is the CEO who approved the Maker-Checker submission (stage names cover the
   * older 3-stage receipts, where `approvedByName` was not stamped yet).
   */
  const showApprovalStamp = agency?.showApprovalStampOnReceipts === true;
  const reviewerName = (
    row.payment.approvedByName ||
    row.payment.stage3By ||
    row.payment.stage2By ||
    ""
  ).trim();
  /**
   * Signed receipts: the signature is the one snapshotted at approval time, so a
   * reprinted receipt keeps the signature that actually approved it. Provisional
   * slips print a PROVISIONAL banner instead.
   */
  const isApproved = (row.payment.approvalStatus || "approved") === "approved";
  const signatureSnapshot = isApproved ? (row.payment.agencySignatureSnapshot || "").trim() : "";
  const signerName = (
    row.payment.agencySignerName ||
    row.agency?.agentSignatureName ||
    ""
  ).trim();
  const signerTitle = (
    row.payment.agencySignerTitle ||
    row.agency?.agentSignatureTitle ||
    "Authorized Managing Agent"
  ).trim();
  const approvedAtText = row.payment.approvedAt ? formatEAT(row.payment.approvedAt) : "";
  const receiptStamp = parseStampJson(row.payment.agencyStampJson);
  const landlordStamp = parseStampJson(row.payment.landlordStampJson);
  const landlordSigned = Boolean((row.payment.landlordSignatureSnapshot || "").trim());

  const expectedRent = Number(row.tenant?.monthlyRent) || 0;
  const totalPaid = history.reduce((sum, item) => sum + rentCredit(item), 0);
  const arrears = Number(row.tenant?.arrearsBroughtForward) || 0;


  if (isThermal) {
    const dashed = "my-1.5 border-t border-dashed border-slate-400";
    return (
      <main className="thermal-receipt mx-auto max-w-[80mm] bg-white px-2 py-3 text-slate-900">
        <div className="no-print mb-2 flex justify-between text-[9px] font-bold">
          <Link href={`/print/receipt/${id}`} className="underline">
            A4 view
          </Link>
          <PrintActions compact />
        </div>

        <header className="text-center">
          <p className="thermal-strong text-[13px] font-black tracking-[0.08em]">
            {(agency?.name || "Rent receipt").toUpperCase()}
          </p>
          <p className="text-[8px] uppercase tracking-[0.12em]">Official rent receipt</p>
          {(agency?.businessRegNo || agency?.kraPin) && (
            <p className="text-[8px]">
              {agency?.businessRegNo ? `BRS ${agency.businessRegNo}` : ""}
              {agency?.businessRegNo && agency?.kraPin ? " · " : ""}
              {agency?.kraPin ? `PIN ${agency.kraPin}` : ""}
            </p>
          )}
        </header>

        <div className={dashed} />
        <p className="text-center thermal-strong text-[10px] font-black">{verificationCode}</p>
        <p className="text-center text-[8px]">{definition.stamp}</p>
        <div className={dashed} />

        {[
          ["Tenant", row.tenant?.fullName || "—"],
          ["Phone", row.tenant?.phone || "—"],
          ["Unit", row.tenant?.unitNumber || "—"],
          ["Property", row.plot?.name || "—"],
          ["Period", row.payment.billingPeriod ? formatPeriodLabel(row.payment.billingPeriod) : "—"],
          ["Channel", row.payment.paymentMethod || "M-Pesa"],
          ["M-Pesa code", row.payment.mpesaCode || "—"],
          ["Paid at", formatEAT(row.payment.paymentDate)],
          ["Entered", formatEAT(row.payment.createdAt)],
        ].map(([key, value]) => (
          <div key={key} className="flex justify-between gap-1 text-[9px] leading-[1.35]">
            <span>{key}</span>
            <span className="thermal-strong text-right font-bold">{value}</span>
          </div>
        ))}

        <div className={dashed} />
        <div className="flex items-baseline justify-between text-[10px]">
          <span className="font-bold">AMOUNT PAID</span>
          <span className="thermal-strong font-numeric text-[15px] font-black">
            {formatKES(amount)}
          </span>
        </div>
        <div className="flex justify-between text-[9px]">
          <span>Expected rent</span>
          <span>{formatKES(expectedRent)}</span>
        </div>
        <div className="flex justify-between text-[9px]">
          <span>Rent paid to date</span>
          <span>{formatKES(totalPaid)}</span>
        </div>
        <div className="flex justify-between text-[9px]">
          <span>Credit c/f</span>
          <span>{formatKES(credit)}</span>
        </div>
        <div className="flex justify-between text-[9px]">
          <span>Arrears</span>
          <span>{formatKES(arrears)}</span>
        </div>

        {(watermarks.includes("VOIDED") || stage === "voided") && (
          <p className="thermal-strong mt-1 text-center text-[11px] font-black">*** VOIDED ***</p>
        )}
        {watermarks.includes("CREDIT APPLIED") && (
          <p className="thermal-strong mt-1 text-center text-[11px] font-black">*** CREDIT APPLIED ***</p>
        )}

        <div className={dashed} />
        <p className="text-[8px] font-bold uppercase tracking-wide">Approval trail</p>
        {trail.length === 0 ? (
          <p className="text-[8px]">Final receipt issued at entry.</p>
        ) : (
          trail.map((entry) => (
            <p key={entry.label} className="text-[8px] leading-[1.35]">
              {entry.label} — {entry.by} · {entry.at}
            </p>
          ))
        )}

        <div className={dashed} />
        {!isApproved ? (
          <p className="thermal-strong text-center text-[9px] font-black">
            *** PROVISIONAL — PENDING APPROVAL ***
          </p>
        ) : (
          <div className="text-center">
            {signatureSnapshot.startsWith("data:image/") ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={signatureSnapshot}
                alt={`${signerName || "Managing Agent"} signature`}
                className="mx-auto max-h-12 object-contain mix-blend-multiply"
              />
            ) : signatureSnapshot ? (
              <p
                className="text-[15px] italic text-[#064E3B]"
                style={{
                  fontFamily:
                    '"Brush Script MT", "Segoe Script", "Snell Roundhand", Georgia, serif',
                }}
              >
                {signatureSnapshot}
              </p>
            ) : null}
            <p className="thermal-strong text-[8.5px] font-bold uppercase">
              {signerName || reviewerName || "Authorized Managing Agent"}
            </p>
            <p className="text-[7.5px]">{signerTitle}</p>
            {approvedAtText && <p className="text-[7.5px]">Approved {approvedAtText}</p>}
            {landlordSigned && (
              <p className="mt-0.5 text-[7.5px] font-bold">
                Landlord: {row.payment.landlordSignedByName || "signed"}
              </p>
            )}
          </div>
        )}

        {showApprovalStamp && reviewerName && (
          <>
            <div className={dashed} />
            <p className="thermal-strong text-center text-[9px] font-bold">
              Approved by {reviewerName}
            </p>
          </>
        )}

        <div className={dashed} />
        <p className="text-center text-[8px] leading-[1.4]">
          Verify this receipt at /verify with code {verificationCode}.
          <br />
          Any other code is not valid.
        </p>
        {(agency?.phone || agency?.email || agency?.address) && (
          <p className="mt-1 text-center text-[7.5px] leading-[1.4]">
            {[agency?.phone, agency?.email].filter(Boolean).join(" · ")}
            {agency?.address ? (
              <>
                <br />
                {agency.address}
              </>
            ) : null}
          </p>
        )}
        <p className="mt-1 text-center text-[7.5px]">Thank you for paying on time.</p>
        {/* Locked platform credit — very bottom of the 80mm slip, no contacts. */}
        <p className="powered-by mt-2 border-t border-dashed border-slate-400 pt-1 text-center text-[7.5px] font-semibold text-slate-500">
          {PLATFORM_CREDIT.label}
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-[210mm] bg-white px-4 py-6 text-slate-900 print:px-0 print:py-0">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <PrintActions />
        <div className="no-print flex flex-wrap gap-2 text-[11px] font-bold">
          <Link href={`/print/receipt/${id}?thermal=1`} className="rounded-lg border border-slate-300 px-2 py-1 text-slate-600">
            80mm thermal view
          </Link>
          <Link href="/dashboard" className="rounded-lg border border-slate-300 px-2 py-1 text-slate-600">
            Back to console
          </Link>
        </div>
      </div>

      <article className="printable-sheet relative overflow-hidden rounded-2xl border border-slate-300 p-8">
        {/* Stage watermark */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <span className="rotate-[-24deg] text-[68px] font-black tracking-widest text-slate-900/[0.06]">
            {watermarks[0]}
          </span>
        </div>
        {watermarks.includes("CREDIT APPLIED") && (
          <div className="pointer-events-none absolute right-6 bottom-24 rotate-[-12deg] rounded border-2 border-emerald-700/40 px-3 py-1 text-[13px] font-black tracking-wider text-emerald-800/60">
            CREDIT APPLIED
          </div>
        )}
        {stage === "voided" && (
          <div className="pointer-events-none absolute right-6 bottom-40 rotate-[-12deg] rounded border-2 border-rose-700/50 px-3 py-1 text-[15px] font-black tracking-widest text-rose-700/70">
            VOIDED
          </div>
        )}

        {/* Letterhead */}
        <header className="flex items-start justify-between gap-4 border-b-2 border-[#064E3B] pb-3">
          <div>
            <p className="text-[20px] font-black tracking-tight text-[#064E3B]">
              {(agency?.name || "Rent receipt").toUpperCase()}
            </p>
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-600">
              Official rent receipt{agency?.address ? ` · ${agency.address}` : ""}
            </p>
            {(agency?.businessRegNo || agency?.kraPin) && (
              <p className="mt-1 text-[10px] text-slate-600">
                {agency?.businessRegNo ? `BRS ${agency.businessRegNo}` : ""}
                {agency?.businessRegNo && agency?.kraPin ? " · " : ""}
                {agency?.kraPin ? `KRA PIN ${agency.kraPin}` : ""}
              </p>
            )}
            {(agency?.email || agency?.phone) && (
              <p className="text-[10px] text-slate-600">
                {[agency?.email, agency?.phone].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>
          <div className="text-right">
            <div className="inline-block rounded-full border-2 border-[#064E3B] px-3 py-1.5">
              <p className="text-[9px] font-black uppercase tracking-widest text-[#064E3B]">
                {definition.stamp}
              </p>
            </div>
            <p className="mt-2 font-mono text-[11px] font-bold text-slate-800">
              {verificationCode}
            </p>
            <p className="text-[9px] text-slate-500">Receipt verification code</p>
          </div>
        </header>

        {/* Tenant & payment block */}
        <section className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-[11px]">
          {[
            ["Tenant", row.tenant?.fullName || "—"],
            ["Phone", row.tenant?.phone || "—"],
            ["Unit / room", row.tenant?.unitNumber || "—"],
            ["Property", row.plot?.name || "—"],
            ["Payment channel", row.payment.paymentMethod || "M-Pesa"],
            ["M-Pesa code", row.payment.mpesaCode || "—"],
            ["Amount paid", formatKES(amount)],
            ["Billing period", row.payment.billingPeriod ? formatPeriodLabel(row.payment.billingPeriod) : "—"],
            ["Payment date", formatEAT(row.payment.paymentDate)],
            ["System entry", formatEAT(row.payment.createdAt)],
          ].map(([label, value]) => (
            <div key={label} className="flex justify-between gap-2 border-b border-dotted border-slate-300 pb-1">
              <span className="text-slate-500">{label}</span>
              <span className="font-bold">{value}</span>
            </div>
          ))}
        </section>

        {/* Money summary */}
        <section className="mt-4 grid grid-cols-4 gap-2 text-center">
          {[
            { label: "Expected rent", value: formatKES(expectedRent) },
            { label: "Rent paid", value: formatKES(totalPaid) },
            { label: "Credit c/f", value: formatKES(credit) },
            { label: "Arrears", value: formatKES(arrears) },
          ].map((cell) => (
            <div key={cell.label} className="rounded-lg border border-slate-300 px-2 py-1.5">
              <p className="text-[9px] font-bold uppercase tracking-wide text-slate-500">{cell.label}</p>
              <p className="font-numeric text-[12px] font-black">{cell.value}</p>
            </div>
          ))}
        </section>

        {/* Approval trail + performance */}
        <section className="mt-4 grid grid-cols-2 gap-4">
          <div>
            <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">
              Approval trail
            </p>
            <ul className="mt-1 space-y-0.5 text-[10px]">
              {trail.length === 0 && <li className="text-slate-500">Final receipt issued at entry.</li>}
              {trail.map((entry) => (
                <li key={entry.label} className="flex justify-between gap-2">
                  <span className="font-semibold">{entry.label}</span>
                  <span className="text-slate-500">
                    {entry.by} · {entry.at}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[9px] font-black uppercase tracking-widest text-slate-500">
              Payment performance
            </p>
            <PerformanceSparkline values={history.map((item) => rentCredit(item))} />
          </div>
          <div className="rounded-lg border border-slate-300 p-2">
            <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">
              Stage stamps
            </p>
            <div className="mt-1 space-y-1 text-[10px]">
              <p className={row.plot?.hasCaretaker ? "" : "text-slate-400"}>
                1 · Caretaker stamp —{" "}
                {row.plot?.hasCaretaker
                  ? row.payment.stage1At
                    ? `${row.payment.stage1By} · ${formatEAT(row.payment.stage1At)}`
                    : "pending"
                  : "not applicable (no caretaker)"}
              </p>
              <p>
                2 · Agency stamp —{" "}
                {row.payment.stage2At
                  ? `${row.payment.stage2By} · ${formatEAT(row.payment.stage2At)}`
                  : stage === "final_approved"
                    ? "issued with final approval"
                    : "pending"}
              </p>
              <p>
                3 · Final stamp —{" "}
                {row.payment.stage3At
                  ? `${row.payment.stage3By} · ${formatEAT(row.payment.stage3At)}`
                  : "pending"}
              </p>
            </div>
            {showApprovalStamp && reviewerName && (
              <div className="mt-2 rounded-md border border-[#064E3B]/30 bg-emerald-50/60 px-2 py-1.5">
                <p className="text-[8.5px] font-black uppercase tracking-widest text-[#064E3B]">
                  Approved by
                </p>
                <p className="text-[11px] font-extrabold text-slate-900">{reviewerName}</p>
              </div>
            )}

            {/* Managing Agent signature — approved receipts only */}
            <div className="mt-3 border-t border-slate-300 pt-2">
              {!isApproved ? (
                <p className="rounded border border-dashed border-amber-400 bg-amber-50 px-2 py-1 text-[9px] font-black uppercase tracking-wider text-amber-900">
                  Provisional — pending approval
                </p>
              ) : (
                <div className="flex items-end justify-between gap-2">
                  <div>
                    <div className="flex min-h-[38px] items-end">
                      {signatureSnapshot.startsWith("data:image/") ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={signatureSnapshot}
                          alt={`${signerName || "Managing Agent"} signature`}
                          className="max-h-11 max-w-[170px] object-contain mix-blend-multiply"
                        />
                      ) : signatureSnapshot ? (
                        <span
                          className="text-xl italic text-[#064E3B]"
                          style={{
                            fontFamily:
                              '"Brush Script MT", "Segoe Script", "Snell Roundhand", Georgia, serif',
                          }}
                        >
                          {signatureSnapshot}
                        </span>
                      ) : (
                        <span className="text-[10px] italic text-slate-400">No signature saved</span>
                      )}
                    </div>
                    <p className="mt-0.5 min-w-[160px] border-t border-slate-400 pt-0.5 text-[9px] font-extrabold uppercase text-slate-800">
                      {signerName || reviewerName || "Authorized Managing Agent"}
                    </p>
                    <p className="text-[8.5px] text-slate-500">
                      {signerTitle}
                      {approvedAtText ? ` · Approved ${approvedAtText}` : ""}
                    </p>
                  </div>
                  {showApprovalStamp && stampIsVisible(receiptStamp) && (
                    <DigitalStamp
                      stamp={receiptStamp}
                      dateText={formatEAT(row.payment.paymentDate)}
                      size={96}
                    />
                  )}
                  {landlordSigned && (
                    <div className="text-center">
                      <DigitalStamp
                        stamp={landlordStamp}
                        dateText={formatEAT(row.payment.landlordSignedAt || row.payment.paymentDate)}
                        size={80}
                      />
                      <p className="text-[8px] font-bold uppercase text-slate-600">
                        {row.payment.landlordSignedByName || "Landlord"}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
            <p className="mt-2 text-[9px] leading-relaxed text-slate-500">
              Verify this receipt at /verify with code {verificationCode}. Any other code is
              not valid. Voided receipts are excluded from all totals.
            </p>
          </div>
        </section>

        <footer className="mt-4 border-t border-slate-300 pt-2">
          <ComplianceFooter agency={agency} />
        </footer>
      </article>
    </main>
  );
}
