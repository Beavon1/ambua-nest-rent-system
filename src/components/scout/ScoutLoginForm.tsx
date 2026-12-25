"use client";

import React, { useState } from "react";
import Link from "next/link";
import { api, card, errorText, field, Field, primaryButton } from "@/components/ui-kit";

export function ScoutLoginForm() {
  const [phone, setPhone] = useState("");
  const [accessCode, setAccessCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/scout/login", { method: "POST", body: JSON.stringify({ phone, accessCode }) });
      // Keep any "Share from TikTok" params (?shared=1&url=…&text=…) so the
      // portal can still open the pre-filled listing form after sign-in.
      window.location.href = `/scout${window.location.search}`;
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className={`${card} w-full max-w-md space-y-4`}>
      <div><p className="text-[11px] font-bold uppercase tracking-[0.18em] text-forest">Ambua Nest Realty</p><h1 className="mt-1 text-xl font-extrabold text-slate-900">Scout sign in</h1><p className="mt-1 text-xs text-slate-500">Use your registered phone and the one-time code from registration.</p></div>
      <Field label="Call phone"><input className={field} required inputMode="tel" placeholder="0712 345 678" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" /></Field>
      <Field label="Scout access code"><input className={field} required minLength={8} maxLength={80} value={accessCode} onChange={(e) => setAccessCode(e.target.value)} autoComplete="off" /></Field>
      {error ? <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}
      <button type="submit" disabled={busy} className={primaryButton}>{busy ? "Signing in…" : "Sign in to Scout Portal"}</button>
      <p className="text-xs text-slate-500">New scout? <Link href="/scout/register" className="font-bold text-forest underline">Register here</Link>.</p>
    </form>
  );
}
