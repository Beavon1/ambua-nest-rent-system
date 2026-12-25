"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { BadgeCheck, ShieldCheck } from "lucide-react";
import { api, card, errorText, field, Field, primaryButton } from "@/components/ui-kit";
import { ELDORET_AREAS } from "@/lib/marketplace/constants";

interface RegistrationResult {
  accessCode: string;
  agent: { fullName: string; verificationStatus: string };
}

export function ScoutRegistrationForm() {
  const router = useRouter();
  const [fullName, setFullName] = useState("");
  const [callPhone, setCallPhone] = useState("");
  const [whatsappPhone, setWhatsappPhone] = useState("");
  const [primaryCounty, setPrimaryCounty] = useState("Uasin Gishu");
  const [primaryCity, setPrimaryCity] = useState("Eldoret");
  const [estates, setEstates] = useState<string[]>([]);
  const [tiktokHandle, setTiktokHandle] = useState("");
  const [terms, setTerms] = useState(false);
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<RegistrationResult | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await api<RegistrationResult>("/api/scout/register", {
        method: "POST",
        body: JSON.stringify({
          fullName,
          callPhone,
          whatsappPhone,
          primaryCounty,
          primaryCity,
          estates,
          tiktokHandle,
          termsAccepted: terms,
          scoutTermsAcceptedAt: terms ? new Date().toISOString() : undefined,
          website,
        }),
      });
      setResult(response);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    return (
      <section className={`${card} space-y-4`} aria-live="polite">
        <div className="flex items-center gap-2 text-emerald-800"><BadgeCheck className="h-6 w-6" /><h2 className="text-lg font-extrabold">Scout profile created</h2></div>
        <p className="text-sm text-slate-600">Save this one-time sign-in code. It is not stored in plain text and will not be shown again.</p>
        <code className="block select-all break-all rounded-xl bg-slate-900 p-4 text-center text-lg font-bold text-white">{result.accessCode}</code>
        <p className="text-xs text-slate-500">{result.agent.fullName} · {result.agent.verificationStatus}. Ambua Nest Realty must verify your profile before ordinary listings can go live.</p>
        <button type="button" className={primaryButton} onClick={() => router.push("/scout")}>Open Scout Portal</button>
      </section>
    );
  }

  return (
    <form onSubmit={submit} className={`${card} space-y-4`}>
      <div className="flex items-start gap-3">
        <ShieldCheck className="mt-0.5 h-6 w-6 shrink-0 text-forest" />
        <div><h2 className="text-lg font-extrabold text-slate-900">Become an Ambua Nest Realty scout</h2><p className="mt-1 text-xs text-slate-500">Register your identity and TikTok page for an Anti-Scam Audit review.</p></div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name"><input className={field} required minLength={2} maxLength={120} value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" /></Field>
        <Field label="Call phone"><input className={field} required inputMode="tel" placeholder="0712 345 678" value={callPhone} onChange={(e) => setCallPhone(e.target.value)} autoComplete="tel" /></Field>
        <Field label="WhatsApp number"><input className={field} required inputMode="tel" placeholder="0712 345 678" value={whatsappPhone} onChange={(e) => setWhatsappPhone(e.target.value)} /></Field>
        <Field label="TikTok handle"><input className={field} required maxLength={120} placeholder="@yourpage" value={tiktokHandle} onChange={(e) => setTiktokHandle(e.target.value)} /></Field>
        <Field label="Primary county"><input className={field} required maxLength={80} value={primaryCounty} onChange={(e) => setPrimaryCounty(e.target.value)} /></Field>
        <Field label="Primary city"><input className={field} required maxLength={80} value={primaryCity} onChange={(e) => setPrimaryCity(e.target.value)} /></Field>
      </div>
      <div>
        <p className="mb-2 text-xs font-semibold text-slate-600">Operating estates</p>
        <div className="flex flex-wrap gap-2">
          {ELDORET_AREAS.map((area) => {
            const active = estates.includes(area);
            return <button key={area} type="button" aria-pressed={active} onClick={() => setEstates((prev) => active ? prev.filter((item) => item !== area) : [...prev, area])} className={`rounded-full border px-3 py-1.5 text-xs font-bold ${active ? "border-forest bg-forest text-white" : "border-hairline-strong bg-white text-slate-700"}`}>{area}</button>;
          })}
        </div>
        {estates.length === 0 ? <p className="mt-2 text-xs text-amber-700">Choose at least one estate.</p> : null}
      </div>
      <label className="flex items-start gap-3 rounded-xl bg-group p-3 text-xs text-slate-700">
        <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#0f3d2e]" checked={terms} onChange={(e) => setTerms(e.target.checked)} required />
        <span>I accept the Scout Terms: I will only post genuine units I am authorised to advertise, use my own TikTok page, and keep my contact details accurate.</span>
      </label>
      <div className="hidden" aria-hidden="true"><label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></label></div>
      {error ? <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}
      <button type="submit" disabled={busy || !estates.length || !terms} className={primaryButton}>{busy ? "Creating profile…" : "Create Scout profile"}</button>
    </form>
  );
}
