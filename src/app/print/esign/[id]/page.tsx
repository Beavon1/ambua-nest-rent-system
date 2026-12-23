import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import { PLATFORM_DEFAULT_PHONES } from "@/lib/platform-contact";
import { ComplianceFooter, PLATFORM_CREDIT } from "@/components/ComplianceFooter";
import { PrintActions } from "@/components/PrintActions";
import { DigitalStamp } from "@/components/DigitalStamp";
import { loadPortalContext } from "@/lib/portal-server";
import { getDocumentBundle, verifyDocumentHash } from "@/lib/esign";
import { docTypeLabel, partyLabel, statusLabel } from "@/lib/esign-types";
import { formatKES, formatShortDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Signed agreement",
  robots: { index: false, follow: false },
};

/**
 * A4 print / export view of an e-signed agreement.
 *
 * The document prints exactly what was sealed at issue time: the payload
 * snapshot (never live data), the signature/stamp snapshot each party signed
 * with, and the document + signature hashes so a printed copy can be checked
 * against the audit trail. White-label: the agency's own branding, with
 * `Powered by Ambua Nest Realty` locked at the bottom and no Ambua Nest phone.
 */
export default async function A4EsignDocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const context = await loadPortalContext().catch(() => null);
  if (!context) redirect("/login");
  if (context.info.role !== "admin") redirect("/portal");

  const bundle = await getDocumentBundle(context.session.agencyId, id).catch(() => null);
  if (!bundle) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <p className="text-sm font-bold text-slate-900">Agreement not found</p>
        <Link href="/settings/signatures" className="mt-2 inline-block text-xs font-bold text-emerald-700 underline">
          Back to agreements
        </Link>
      </main>
    );
  }

  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, bundle.document.agencyId))
    .limit(1);

  /**
   * White-label guard for the printed compliance footer: an external agency
   * that never set its own number inherits the seeded platform default, and
   * Ambua Nest Realty's line must never print on somebody else's agreement.
   */
  const platformDefaultPhones = PLATFORM_DEFAULT_PHONES;
  const footerAgency =
    agency &&
    !agency.isPlatformOwner &&
    platformDefaultPhones.has((agency.phone || "").trim())
      ? { ...agency, phone: "", secondaryPhone: "" }
      : agency;

  const { document: doc, payload, signatures } = bundle;
  const currency = payload.terms.currency || agency?.currency || "KES";
  const hashValid = verifyDocumentHash(payload, doc.documentHash);
  const byParty = new Map(signatures.map((signature) => [signature.party, signature]));
  const parties: Array<"agency" | "landlord" | "tenant"> =
    doc.docType === "management" ? ["agency", "landlord"] : ["agency", "landlord", "tenant"];

  const brandName = agency?.displayName || agency?.name || payload.agency.name;

  return (
    <main className="min-h-screen bg-slate-100 py-6 print:bg-white print:py-0">
      <div className="mx-auto mb-3 flex max-w-[820px] items-center justify-between px-4 print:hidden">
        <Link href="/settings/signatures" className="text-xs font-bold text-emerald-700 underline">
          ← Back to agreements
        </Link>
        <PrintActions />
      </div>

      <article className="mx-auto w-full max-w-[820px] bg-white px-10 py-10 text-slate-900 shadow-xl print:max-w-none print:px-8 print:py-6 print:shadow-none">
        {/* Header */}
        <header className="flex items-start justify-between gap-6 border-b-2 border-slate-900 pb-4">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">
              {docTypeLabel(doc.docType)}
            </p>
            <h1 className="mt-1 text-xl font-extrabold tracking-tight">{brandName}</h1>
            <p className="mt-1 text-[11px] text-slate-600">{payload.agency.address}</p>
            <p className="text-[11px] text-slate-600">
              {payload.agency.email}
              {payload.agency.registrationNo ? ` · BRS ${payload.agency.registrationNo}` : ""}
              {payload.agency.kraPin ? ` · PIN ${payload.agency.kraPin}` : ""}
            </p>
          </div>
          <div className="text-right text-[11px]">
            <p className="font-mono text-sm font-extrabold">{doc.reference}</p>
            <p className="text-slate-600">Version {doc.version}</p>
            <p className="text-slate-600">{statusLabel(doc.status)}</p>
            {doc.issuedAt && <p className="text-slate-500">Issued {formatShortDate(doc.issuedAt)}</p>}
            {doc.executedAt && <p className="text-slate-500">Executed {formatShortDate(doc.executedAt)}</p>}
          </div>
        </header>

        {/* Parties */}
        <section className="mt-5 grid grid-cols-2 gap-4 text-[11px]">
          <div>
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Managing agent</p>
            <p className="font-bold">{payload.agency.name}</p>
            <p className="text-slate-600">{payload.agency.phone}</p>
            <p className="text-slate-600">{payload.agency.address}</p>
          </div>
          <div>
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Landlord</p>
            <p className="font-bold">{payload.landlord.name}</p>
            <p className="text-slate-600">{payload.landlord.phone || "—"}</p>
          </div>
          {payload.tenant && (
            <div>
              <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Tenant</p>
              <p className="font-bold">{payload.tenant.name}</p>
              <p className="text-slate-600">{payload.tenant.phone}</p>
              <p className="text-slate-600">{payload.tenant.address}</p>
            </div>
          )}
          <div>
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Property</p>
            <p className="font-bold">{payload.plot.name}</p>
            <p className="text-slate-600">
              {payload.plot.code ? `${payload.plot.code} · ` : ""}
              {payload.plot.location}
            </p>
            <p className="text-slate-600">
              {payload.plot.units} unit(s) · commission {payload.plot.commissionRate}%
            </p>
          </div>
        </section>

        {/* Terms */}
        <section className="mt-5">
          <h2 className="mb-1.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-800">
            Terms
          </h2>
          <table className="w-full border-collapse text-[11px]">
            <tbody>
              {doc.docType === "tenancy" ? (
                <>
                  <Row label="Rent" value={formatKES(payload.terms.monthlyRent, currency)} />
                  <Row label="Deposit" value={formatKES(payload.terms.depositAmount, currency)} />
                  <Row label="Term" value={`${payload.terms.startDate || "—"} → ${payload.terms.endDate || "ongoing"}`} />
                  <Row label="Rent due" value={`Day ${payload.terms.rentDueDay}`} />
                  <Row
                    label="Water"
                    value={`${formatKES(payload.terms.waterBill, currency)} · billed to ${payload.terms.waterResponsibility}`}
                  />
                  <Row
                    label="Power"
                    value={`${formatKES(payload.terms.powerBill, currency)} · billed to ${payload.terms.powerResponsibility}`}
                  />
                  <Row label="Notice period" value={`${payload.terms.noticePeriodDays} days`} />
                </>
              ) : (
                <>
                  <Row label="Commission" value={payload.plot.commissionBasis ?? `${payload.plot.commissionRate}% of rent collected`} />
                  <Row
                    label="Collection mode"
                    value={
                      payload.plot.collectionMode === "direct_to_landlord"
                        ? "Direct to landlord (commission remitted separately)"
                        : "Agency collected & remitted"
                    }
                  />
                  <Row
                    label="Receiving rail"
                    value={`${payload.plot.receivingRail.toUpperCase()} ${payload.plot.receivingAccount}`.trim()}
                  />
                  <Row label="Units managed" value={String(payload.plot.units)} />
                </>
              )}
            </tbody>
          </table>
        </section>

        {/* Clauses */}
        <section className="mt-4">
          <h2 className="mb-1.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-800">
            Standard clauses
          </h2>
          <ol className="list-decimal space-y-1 pl-4 text-[10.5px] leading-relaxed text-slate-700">
            {payload.clauses.map((clause) => (
              <li key={clause}>{clause}</li>
            ))}
          </ol>
        </section>

        {doc.termsText && (
          <section className="mt-3 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-[10.5px] text-slate-700">
            <p className="mb-1 text-[9px] font-bold uppercase tracking-wider text-slate-500">
              Additional terms
            </p>
            <p className="whitespace-pre-wrap">{doc.termsText}</p>
          </section>
        )}

        {/* Signatures */}
        <section className="mt-6 grid grid-cols-2 gap-6 sm:grid-cols-3">
          {parties.map((party) => {
            const signature = byParty.get(party);
            return (
              <div key={party} className="min-h-[130px] border-t border-slate-400 pt-2">
                <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">
                  {partyLabel(party)}
                </p>
                {signature ? (
                  <>
                    {signature.signatureSnapshot.startsWith("data:image/") ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={signature.signatureSnapshot}
                        alt={`${signature.signerName} signature`}
                        className="mt-1 max-h-16 max-w-full object-contain mix-blend-multiply"
                      />
                    ) : (
                      <p
                        className="mt-1 text-xl italic text-forest"
                        style={{
                          fontFamily:
                            '"Brush Script MT", "Segoe Script", "Snell Roundhand", "Apple Chancery", Georgia, serif',
                        }}
                      >
                        {signature.signatureSnapshot}
                      </p>
                    )}
                    <p className="mt-1 text-[10px] font-bold">{signature.signerName}</p>
                    <p className="text-[9px] text-slate-500">{signature.signerRole}</p>
                    <p className="text-[9px] text-slate-500">
                      {new Date(signature.createdAt).toLocaleString("en-KE")}
                    </p>
                    <p className="mt-1 font-mono text-[8px] text-slate-400">
                      sig {signature.signatureHash.slice(0, 16)}…
                    </p>
                  </>
                ) : (
                  <p className="mt-6 text-[10px] italic text-slate-400">
                    {doc.status === "voided" ? "Document voided" : "Not yet signed"}
                  </p>
                )}
                {signature && signature.stamp.mode !== "none" && (
                  <div className="mt-1">
                    <DigitalStamp stamp={signature.stamp} size={92} dateText={party.toUpperCase()} />
                  </div>
                )}
              </div>
            );
          })}
        </section>

        {/* Seal / audit */}
        <footer className="mt-6 border-t border-slate-200 pt-3 text-[9px] text-slate-500">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-mono">
              Document hash {doc.documentHash.slice(0, 32)}…{" "}
              {hashValid ? "(verified)" : "(MISMATCH — do not rely on this copy)"}
            </p>
            <p>
              {signatures.length} signature(s) recorded · generated {new Date().toLocaleString("en-KE")}
            </p>
          </div>
          <p className="mt-1">
            This agreement was signed electronically. Each signature is bound to the document hash
            above and the signer&apos;s IP address and device, and is stored in an append-only audit
            trail.
          </p>
          {doc.status === "voided" && (
            <p className="mt-1 font-bold text-rose-700">
              VOIDED {formatShortDate(doc.voidedAt)} — {doc.voidReason}
            </p>
          )}
        </footer>

        <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-2">
          <p className="text-[9px] text-slate-400">{brandName} · {doc.reference}</p>
          <p className="text-[9px] text-slate-400">{PLATFORM_CREDIT.label}</p>
        </div>
        <ComplianceFooter agency={footerAgency ?? null} className="mt-2 text-[8px]" />
      </article>
    </main>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <tr className="border-b border-slate-100">
      <td className="w-[38%] py-1 pr-2 text-slate-500">{label}</td>
      <td className="py-1 font-semibold text-slate-800">{value}</td>
    </tr>
  );
}
