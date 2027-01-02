"use client";

import React, { useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowRight, Loader2, Lock, Mail } from "lucide-react";
import { PLATFORM_CREDIT } from "./ComplianceFooter";
import { PasskeySignInButton } from "./PasskeySignInButton";

/** Email + password sign-in for agency owners. */
export function AgencyLoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/agency-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Sign-in failed.");
      window.location.assign(json.redirectTo || "/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="w-full max-w-sm rounded-3xl border border-slate-200 bg-white p-6 shadow-xl"
    >
      <h1 className="text-base font-extrabold text-slate-900">Agency sign in</h1>
      <p className="mt-0.5 text-[11px] text-slate-500">
        Owners and managers sign in with email and password. Caretakers,
        landlords and tenants use the access code or link their agency sent them.
      </p>

      {error && (
        <p className="mt-3 flex items-start gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
        </p>
      )}

      <label className="mt-3 block text-[11px] font-bold text-slate-700">
        Email
      </label>
      <div className="mt-1 flex items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 focus-within:border-emerald-600">
        <Mail className="h-3.5 w-3.5 text-slate-400" />
        <input
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
          placeholder="owner@agency.co.ke"
          className="w-full bg-transparent py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
        />
      </div>

      <label className="mt-3 block text-[11px] font-bold text-slate-700">
        Password
      </label>
      <div className="mt-1 flex items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 focus-within:border-emerald-600">
        <Lock className="h-3.5 w-3.5 text-slate-400" />
        <input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
          placeholder="Your password"
          className="w-full bg-transparent py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
        />
      </div>

      <button
        type="submit"
        disabled={busy}
        className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-forest px-4 py-2.5 text-sm font-extrabold text-white transition hover:bg-forest-deep disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
        Sign in
      </button>

      <div className="my-3 flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
        <span className="h-px flex-1 bg-slate-200" />
        or
        <span className="h-px flex-1 bg-slate-200" />
      </div>
      <PasskeySignInButton scope="admin" />

      <div className="mt-3 space-y-1 text-center text-[11px] text-slate-500">
        <p>
          New here?{" "}
          <Link href="/onboarding" className="font-bold text-forest underline">
            Start a 30-day free trial
          </Link>
        </p>
        <p>
          Portal codes and links?{" "}
          <Link href="/login" className="font-bold text-forest underline">
            Use the portal sign-in
          </Link>
        </p>
      </div>

      <p className="powered-by mt-4 border-t border-slate-100 pt-2 text-center text-[9.5px] leading-relaxed text-slate-400">
        <Link href="/" className="font-semibold hover:underline">
          {PLATFORM_CREDIT.label}
        </Link>
      </p>
    </form>
  );
}

export default AgencyLoginForm;
