"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, FileSignature, Loader2, Lock, ShieldCheck } from "lucide-react";
import { SignaturePad, EMPTY_SIGNATURE_VALUE, type SignatureValue } from "@/components/SignaturePad";
import { docTypeLabel, partyLabel } from "@/lib/esign-types";
import { PLATFORM_CREDIT } from "@/components/ComplianceFooter";

/**
 * Public, tokenized signing page.
 *
 * The link is the credential: it names one party on one document. There is no
 * login, so a tenant or landlord can sign from a phone straight out of WhatsApp.
 * The page never shows another agency's data and never lets the visitor pick who
 * they are — the server decides that from the token.
 */
interface SigningPayload {
  document: {
    id: string;
    docType: "tenancy" | "management";
    reference: string;
    title: string;
    status: string;
    statusLabel: string;
    documentHash: string;
    issuedAt: string;
    executedAt: string;
    landlordName: string;
    version: number;
  };
  party: "agency" | "landlord" | "tenant";
  partyLabel: string;
  payload: {
    agency: { name: string; phone: string; email: string; address: string; registrationNo: string; kraPin: string };
    landlord: { name: string; phone: string };
    tenant: { name: string; phone: string; address: string } | null;
    plot: { name: string; code: string; location: string; units: number; commissionRate: number; collectionMode: string; receivingRail: string; receivingAccount: string };
    terms: {
      startDate: string;
      endDate: string;
      monthlyRent: number;
      depositAmount: number;
      rentDueDay: number;
      noticePeriodDays: number;
      waterBill: number;
      powerBill: number;
      waterResponsibility: string;
      powerResponsibility: string;
      currency: string;
    };
    clauses: string[];
  };
  agency: { name: string; displayName: string; logoUrl: string; email: string; address: string; currency: string };
  canSign: boolean;
  alreadySigned: boolean;
}

function money(value: number, currency: string) {
  return `${currency || "KES"} ${Math.round(Number(value) || 0).toLocaleString("en-KE")}`;
}

export default function PublicSigningPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token ?? "";

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<SigningPayload | null>(null);

  const [signerName, setSignerName] = useState("");
  const [signature, setSignature] = useState<SignatureValue>(EMPTY_SIGNATURE_VALUE);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{
    signedAt: string;
    documentHash: string;
    signatureHash: string;
    executed: boolean;
    statusLabel: string;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/esign/sign/${encodeURIComponent(token)}`, { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "This signing link cannot be opened.");
      setData(payload as SigningPayload);
      const suggested =
        payload.party === "landlord"
          ? payload.payload?.landlord?.name
          : payload.party === "tenant"
            ? payload.payload?.tenant?.name
            : payload.payload?.agency?.name;
      setSignerName(suggested ?? "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "This signing link cannot be opened.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const sign = async () => {
    if (!consent) {
      setError("Tick the consent box before signing.");
      return;
    }
    if (!signerName.trim()) {
      setError("Enter your full name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/esign/sign/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          signerName: signerName.trim(),
          signatureDataUrl: signature.signatureUrl,
          typedSignature: signature.typedSignature,
          consent: true,
        }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || "Failed to record your signature");
      setDone({
        signedAt: result.signedAt,
        documentHash: result.documentHash,
        signatureHash: result.signatureHash,
        executed: Boolean(result.executed),
        statusLabel: result.statusLabel,
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record your signature");
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50">
        <p className="flex items-center gap-2 text-sm text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin" /> Opening your agreement…
        </p>
      </main>
    );
  }

  if (error && !data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="max-w-sm rounded-2xl border border-rose-200 bg-white p-6 text-center shadow">
          <AlertTriangle className="mx-auto h-6 w-6 text-rose-600" />
          <p className="mt-2 text-sm font-bold text-slate-900">This link cannot be used</p>
          <p className="mt-1 text-xs text-slate-600">{error}</p>
          <p className="mt-3 text-[10px] text-slate-400">{PLATFORM_CREDIT.label}</p>
        </div>
      </main>
    );
  }

  if (!data) return null;
  const { document: doc, payload, agency } = data;
  const currency = payload.terms.currency || agency.currency || "KES";

  return (
    <main className="min-h-screen bg-slate-100 px-3 py-5 sm:px-6 sm:py-8">
      <div className="mx-auto w-full max-w-2xl space-y-4">
        <header className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">
                {docTypeLabel(doc.docType)}
              </p>
              <h1 className="mt-0.5 text-lg font-extrabold text-slate-900">{agency.displayName || agency.name}</h1>
              <p className="text-[11px] text-slate-600">{payload.agency.address}</p>
            </div>
            <div className="text-right text-[11px]">
              <p className="font-mono text-xs font-extrabold text-slate-900">{doc.reference}</p>
              <p className="text-slate-500">v{doc.version}</p>
              <span className="mt-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                {doc.statusLabel}
              </span>
            </div>
          </div>
        </header>

        {done && (
          <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
            <p className="flex items-center gap-1.5 text-sm font-extrabold text-emerald-900">
              <CheckCircle2 className="h-4 w-4" /> Signed — thank you
            </p>
            <p className="mt-1 text-[11px] text-emerald-900">
              Your signature was recorded on {new Date(done.signedAt).toLocaleString("en-KE")}.
              {done.executed
                ? " All parties have signed, so this agreement is now executed and locked."
                : ` The agreement is now ${done.statusLabel.toLowerCase()}.`}
            </p>
            <p className="mt-2 font-mono text-[9px] text-emerald-800">
              document {done.documentHash.slice(0, 24)}… · signature {done.signatureHash.slice(0, 16)}…
            </p>
          </section>
        )}

        {/* Document body */}
        <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-extrabold text-slate-900">{doc.title}</h2>
          <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
            <Field label="Property" value={`${payload.plot.name}${payload.plot.location ? ` · ${payload.plot.location}` : ""}`} />
            <Field label="Landlord" value={payload.landlord.name} />
            {payload.tenant && <Field label="Tenant" value={payload.tenant.name} />}
            <Field label="Unit" value={payload.tenant?.address ?? "—"} />
          </div>

          <h3 className="mt-3 text-[10px] font-bold uppercase tracking-wider text-slate-500">Terms</h3>
          <div className="mt-1 divide-y divide-slate-100 text-[11px]">
            {doc.docType === "tenancy" ? (
              <>
                <Field label="Monthly rent" value={money(payload.terms.monthlyRent, currency)} />
                <Field label="Deposit" value={money(payload.terms.depositAmount, currency)} />
                <Field label="Rent due day" value={String(payload.terms.rentDueDay)} />
                <Field label="Notice period" value={`${payload.terms.noticePeriodDays} days`} />
                <Field label="Water" value={`${money(payload.terms.waterBill, currency)} · ${payload.terms.waterResponsibility}`} />
                <Field label="Power" value={`${money(payload.terms.powerBill, currency)} · ${payload.terms.powerResponsibility}`} />
              </>
            ) : (
              <>
                <Field label="Commission" value={`${payload.plot.commissionRate}% of rent collected`} />
                <Field
                  label="Collection"
                  value={
                    payload.plot.collectionMode === "direct_to_landlord"
                      ? "Direct to landlord (commission remitted separately)"
                      : "Agency collected & remitted"
                  }
                />
                <Field label="Receiving" value={`${payload.plot.receivingRail.toUpperCase()} ${payload.plot.receivingAccount}`} />
                <Field label="Units" value={String(payload.plot.units)} />
              </>
            )}
          </div>

          <h3 className="mt-3 text-[10px] font-bold uppercase tracking-wider text-slate-500">Clauses</h3>
          <ol className="mt-1 list-decimal space-y-1 pl-4 text-[10.5px] leading-relaxed text-slate-700">
            {payload.clauses.map((clause) => (
              <li key={clause}>{clause}</li>
            ))}
          </ol>

          <p className="mt-3 flex items-center gap-1 rounded-lg bg-slate-50 px-2 py-1.5 font-mono text-[9px] text-slate-500">
            <Lock className="h-3 w-3" /> sealed hash {doc.documentHash.slice(0, 28)}…
          </p>
        </article>

        {/* Signing block */}
        {data.canSign && !done && (
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
              <FileSignature className="h-4 w-4 text-emerald-700" /> Sign as {data.partyLabel}
            </h2>
            <p className="mt-1 text-[11px] text-slate-600">
              Your signature is bound to this exact document. If you already saved a signature and
              stamp with the agency, leaving the pad empty uses those.
            </p>

            <div className="mt-2">
              <label className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500">
                Full name
              </label>
              <input
                value={signerName}
                onChange={(event) => setSignerName(event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[13px] outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-200"
              />
            </div>

            <div className="mt-2">
              <SignaturePad
                value={signature}
                onChange={setSignature}
                defaultName={signerName}
                onNameChange={setSignerName}
              />
            </div>

            <label className="mt-3 flex items-start gap-2 rounded-lg bg-slate-50 px-2.5 py-2 text-[10.5px] text-slate-700">
              <input
                type="checkbox"
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
                className="mt-0.5 h-3.5 w-3.5"
              />
              <span>
                I agree that my electronic signature is legally binding, and that my name, signature,
                IP address and device are recorded in the audit trail for this document.
              </span>
            </label>

            {error && (
              <p className="mt-2 flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-800">
                <AlertTriangle className="h-3.5 w-3.5" /> {error}
              </p>
            )}

            <button
              type="button"
              onClick={() => void sign()}
              disabled={busy || !consent}
              className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-[13px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              Sign agreement
            </button>
          </section>
        )}

        {!data.canSign && !done && (
          <section className="rounded-2xl border border-slate-200 bg-white p-4 text-center shadow-sm">
            <p className="text-sm font-bold text-slate-900">
              {doc.status === "voided" ? "This agreement was voided" : "This agreement is already complete"}
            </p>
            <p className="mt-1 text-[11px] text-slate-600">
              {doc.status === "voided"
                ? "Ask the agency for a re-issued copy."
                : `Executed ${doc.executedAt ? new Date(doc.executedAt).toLocaleDateString("en-KE") : ""}.`}
            </p>
          </section>
        )}

        <footer className="pb-6 text-center text-[9px] text-slate-400">
          <p>{agency.displayName || agency.name}{agency.email ? ` · ${agency.email}` : ""}</p>
          <p className="mt-0.5">{PLATFORM_CREDIT.label}</p>
        </footer>
      </div>
    </main>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 py-1">
      <span className="text-slate-500">{label}</span>
      <span className="text-right font-semibold text-slate-800">{value}</span>
    </div>
  );
}
