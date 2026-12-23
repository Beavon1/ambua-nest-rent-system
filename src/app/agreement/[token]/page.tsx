import React from "react";
import Link from "next/link";
import crypto from "crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies, landlordAgreements } from "@/db/schema";
import { CheckCircle2 } from "lucide-react";
import { ComplianceFooter, PLATFORM_CREDIT } from "@/components/ComplianceFooter";
import { AgreementSigner } from "@/components/AgreementSigner";
import { PrintActions } from "@/components/PrintActions";
import { agreementFee, agreementSettlement } from "@/lib/landlord-agreements";
import { collectionModeLabel, commissionOn } from "@/lib/plot-terms";
import { formatEAT } from "@/lib/time-eat";
import { formatKES } from "@/lib/format";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Landlord management agreement",
  robots: { index: false, follow: false },
};

/**
 * Tokenised landlord management-agreement page: review, sign, print.
 * The token is the only authority; the id is never accepted from the URL.
 */
export default async function LandlordAgreementPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const [agreement] = await db
    .select()
    .from(landlordAgreements)
    .where(eq(landlordAgreements.signTokenHash, tokenHash))
    .limit(1);

  const [agency] = agreement?.agencyId
    ? await db.select().from(agencies).where(eq(agencies.id, agreement.agencyId)).limit(1)
    : [];

  const signed = agreement?.status === "signed";

  if (!agreement) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xl">
          <p className="text-sm font-extrabold text-slate-900">Agreement link not available</p>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
            This link has already been signed, or the agency re-issued it. Ask the agency that sent
            it for a fresh link.
          </p>
          <p className="powered-by mt-3 text-[10px] font-semibold text-slate-400">
            {PLATFORM_CREDIT.label}
          </p>
        </div>
      </main>
    );
  }

  const plotNames: string[] = safeArray(agreement.plotNamesJson);
  const direct = agreement.collectionMode === "direct_to_landlord";
  const exampleFee = commissionOn(20_000, {
    commissionType: agreement.managementFeeFlat > 0 ? "flat" : "percent",
    commissionRate: agreement.managementFeeRate,
    commissionFlat: agreement.managementFeeFlat,
  });

  return (
    <main className="mx-auto max-w-[210mm] bg-slate-50 px-4 py-6 print:bg-white print:px-0 print:py-0">
      <article className="printable-sheet rounded-2xl border border-slate-300 bg-white p-8 text-slate-900">
        <header className="border-b-2 border-forest pb-3">
          <p className="text-[20px] font-black tracking-tight text-forest">
            {(agency?.name || "Management agreement").toUpperCase()}
          </p>
          <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-600">
            Landlord property management agreement
          </p>
          {(agency?.businessRegNo || agency?.kraPin || agency?.email || agency?.phone) && (
            <p className="mt-1 text-[10px] text-slate-600">
              {[
                agency?.businessRegNo ? `BRS ${agency.businessRegNo}` : "",
                agency?.kraPin ? `KRA PIN ${agency.kraPin}` : "",
                agency?.email ?? "",
                agency?.phone ?? "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
        </header>

        <section className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 text-[11px]">
          {[
            ["Landlord", agreement.landlordName],
            ["Phone", agreement.landlordPhone],
            ["ID / ref", agreement.landlordIdRef || "—"],
            ["Properties", plotNames.join(", ") || "—"],
            ["Management fee", agreementFee(agreement)],
            ["Collection", collectionModeLabel(agreement.collectionMode)],
            [direct ? "Commission due" : "Remittance due", agreementSettlement(agreement)],
            ["Drafted", formatEAT(agreement.createdAt)],
            ["Effective from", agreement.effectiveFrom || "—"],
          ].map(([label, value]) => (
            <div key={label} className="flex justify-between gap-2 border-b border-dotted border-slate-300 py-1">
              <span className="text-slate-500">{label}</span>
              <span className="text-right font-bold">{value}</span>
            </div>
          ))}
        </section>

        <section className="mt-4 text-[10.5px] leading-relaxed">
          <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">
            Payout rules
          </p>
          <div className="mt-1 space-y-1">
            {agreement.payoutRules.split("\n").filter(Boolean).map((line, index) => (
              <p key={index} className="flex gap-1.5">
                <span className="font-black text-forest">{index + 1}.</span>
                <span>{line}</span>
              </p>
            ))}
          </div>
          <p className="mt-2 text-slate-600">
            Example: KES 20,000 collected → commission {formatKES(exampleFee)}
            {direct
              ? ", paid by the landlord to the agency"
              : ` → net remittance ${formatKES(Math.max(20_000 - exampleFee, 0))} (before agreed deductions)`}
            .
          </p>
        </section>

        <section className="mt-4 grid grid-cols-2 gap-6 text-[10px]">
          <div>
            <p className="font-bold">For {agency?.name || "the agency"}</p>
            <p className="mt-8 border-t border-slate-400 pt-1 text-slate-500">Stamp &amp; signature / date</p>
          </div>
          <div>
            <p className="font-bold">Landlord</p>
            <p className="mt-8 border-t border-slate-400 pt-1 text-slate-500">Signature / date</p>
          </div>
        </section>

        {signed && (
          <section className="mt-4 rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-[10px]">
            <p className="flex items-center gap-1.5 text-[11px] font-black text-emerald-900">
              <CheckCircle2 className="h-3.5 w-3.5" /> Signed by {agreement.signerName}
              {agreement.signedAt ? ` · ${formatEAT(agreement.signedAt)} EAT` : ""}
            </p>
            <p className="mt-1 break-all font-mono text-[9px] text-emerald-900/80">
              SHA-256 {agreement.documentHash}
            </p>
            {agreement.signatureData.startsWith("data:image") && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={agreement.signatureData}
                alt="Landlord signature"
                className="mt-2 h-16 border border-emerald-200 bg-white"
              />
            )}
          </section>
        )}

        <footer className="mt-4 border-t border-slate-300 pt-2">
          <ComplianceFooter agency={agency} />
        </footer>
      </article>

      <div className="no-print mt-3">
        {signed ? (
          <div className="rounded-2xl border border-emerald-300 bg-white p-4">
            <p className="text-sm font-extrabold text-emerald-900">This agreement is signed and locked</p>
            <p className="mt-1 text-[11px] text-slate-600">
              Both copies carry the hash above. Print or save this page as your stamped A4 copy.
            </p>
            <div className="mt-3">
              <PrintActions />
            </div>
          </div>
        ) : (
        <AgreementSigner
          agreementId={agreement.id}
          token={token}
          defaultName={agreement.landlordName}
          defaultPhone={agreement.landlordPhone}
        />
        )}
        <p className="mt-2 text-center text-[10px] text-slate-400">
          <Link href="/login" className="underline">
            Agency sign-in
          </Link>
        </p>
      </div>
    </main>
  );
}

function safeArray(json: string): string[] {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}
