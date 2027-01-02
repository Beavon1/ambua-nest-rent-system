"use client";

import React, { useState } from "react";
import Link from "next/link";
import { api, card, errorText, field, Field, primaryButton } from "@/components/ui-kit";
import { SCOUT_DESK_PHONE } from "@/lib/marketplace/scout-desk";
import { PasskeySignInButton } from "@/components/PasskeySignInButton";

/** `activated` is set after a successful one-time activation link (?activated=1). */
export function ScoutLoginForm({ activated = false }: { activated?: boolean }) {
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/scout/login", { method: "POST", body: JSON.stringify({ phone, password }) });
      // Keep any "Share from TikTok" params (?shared=1&url=…&text=…) so the
      // portal can still open the pre-filled listing form after sign-in.
      window.location.href = `/scout${window.location.search}`;
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const phoneQuery = phone ? `?phone=${encodeURIComponent(phone)}` : "";
  const needsActivation = /awaiting its activation link/i.test(error);
  const needsPasswordSetup = /verified account|does not have a password/i.test(error);

  return (
    <form onSubmit={submit} className={`${card} w-full max-w-md space-y-4`}>
      <div>
        <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-forest">Ambua Nest Realty</p>
        <h1 className="mt-1 text-xl font-extrabold text-slate-900">Scout sign in</h1>
        <p className="mt-1 text-xs text-slate-500">Use your registered call phone and password.</p>
        {activated ? <p role="status" className="mt-2 rounded-lg bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">Your phone is confirmed and your Scout account is activated. Sign in with your password.</p> : null}
      </div>
      <Field label="Call phone">
        <input className={field} required inputMode="tel" placeholder="0712 345 678" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
      </Field>
      <Field label="Password">
        <input className={field} required type="password" maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
      </Field>
      {error ? <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}
      <button type="submit" disabled={busy} className={primaryButton}>{busy ? "Signing in…" : "Sign in to Scout Portal"}</button>
      <PasskeySignInButton
        scope="scout_only"
        onSuccess={() => {
          window.location.href = `/scout${window.location.search}`;
        }}
      />
      <div className="flex flex-wrap gap-x-3 gap-y-2 text-xs">
        <Link href={`/scout/forgot-password${phoneQuery}`} className="font-bold text-forest underline">Forgot password?</Link>
        <Link href={`/scout/set-password${phoneQuery}`} className="font-bold text-forest underline">Set password for verified account</Link>
      </div>
      {needsActivation ? <p role="alert" className="rounded-lg bg-amber-50 p-3 text-xs font-semibold text-amber-800">Ambua Nest Realty sends your one-time activation link. Call {SCOUT_DESK_PHONE} if you have not received it.</p> : null}
      {needsPasswordSetup ? <p className="rounded-lg bg-amber-50 p-3 text-xs font-semibold text-amber-800">Your verified status and Trusted bypass will stay unchanged when you set a password.</p> : null}
      <p className="text-xs text-slate-500">New scout? <Link href="/scout/register" className="font-bold text-forest underline">Register as Scout</Link>.</p>
    </form>
  );
}
