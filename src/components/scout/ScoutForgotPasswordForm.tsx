"use client";

import React, { useState } from "react";
import Link from "next/link";
import { KeyRound } from "lucide-react";
import { api, card, errorText, field, Field, primaryButton } from "@/components/ui-kit";
type ScoutRecoveryPurpose = "password_reset" | "set_password";

interface RecoveryResponse {
  purpose?: ScoutRecoveryPurpose;
  message?: string;
}

/** Request and consume a phone-confirmed password recovery code. */
export function ScoutForgotPasswordForm({
  initialPhone = "",
  initialMode = "password_reset",
  initialToken = "",
}: {
  initialPhone?: string;
  initialMode?: ScoutRecoveryPurpose;
  /** One-time token from an admin-issued "Copy Reset Link" URL (?token=…). */
  initialToken?: string;
}) {
  // Opening the page from a support-issued reset link jumps straight to the
  // reset stage — no 6-digit SMS/WhatsApp OTP is needed in that flow.
  const [stage, setStage] = useState<"request" | "reset">(initialToken ? "reset" : "request");
  const [phone, setPhone] = useState(initialPhone);
  const [purpose, setPurpose] = useState<ScoutRecoveryPurpose>(initialMode);
  const [code, setCode] = useState("");
  const [token, setToken] = useState(initialToken);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const settingVerifiedPassword = purpose === "set_password";
  const usingResetLink = Boolean(token);

  const requestCode = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await api<RecoveryResponse>("/api/scout/forgot-password", {
        method: "POST",
        body: JSON.stringify({ phone, purpose: initialMode === "set_password" ? "set_password" : undefined }),
      });
      setPurpose(response.purpose ?? initialMode);
      setNotice(response.message ?? "Check SMS and WhatsApp for your one-time code.");
      setStage("reset");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const resetPassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/scout/reset-password", {
        method: "POST",
        // A support-issued reset link carries its one-time token in `token`;
        // the normal recovery path still submits the 6-digit SMS/WhatsApp OTP.
        body: JSON.stringify(usingResetLink ? { phone, token, password, purpose } : { phone, code, password, purpose }),
      });
      window.location.href = "/scout/login";
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const title = settingVerifiedPassword ? "Set password for verified account" : usingResetLink ? "Choose your new password" : "Forgot password";

  if (stage === "reset") {
    return (
      <form onSubmit={resetPassword} className={`${card} w-full max-w-md space-y-4`}>
        <div className="flex items-start gap-2 text-forest">
          <KeyRound className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <h1 className="text-xl font-extrabold">{title}</h1>
            <p className="mt-1 text-xs text-slate-500">
              {usingResetLink
                ? "You opened a secure one-time reset link from Ambua Nest Realty. Confirm your phone, choose a new password — no SMS code needed. The link expires after 30 minutes and works once."
                : "Enter the one-time code sent by SMS and WhatsApp, then choose a new password."}
            </p>
          </div>
        </div>
        {notice ? <p role="status" className="rounded-lg bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">{notice}</p> : null}
        <Field label="Call phone"><input className={field} required inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" /></Field>
        {usingResetLink ? (
          <p className="rounded-lg bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">Secure reset link detected — your one-time token is attached to this page.</p>
        ) : (
          <Field label="One-time code"><input className={field} required inputMode="numeric" autoComplete="one-time-code" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} placeholder="6-digit code" /></Field>
        )}
        <Field label="New password"><input className={field} required type="password" minLength={8} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></Field>
        {settingVerifiedPassword ? <p className="rounded-lg bg-amber-50 p-3 text-xs font-semibold text-amber-800">This confirms your phone only. Your verified status and Trusted bypass are preserved.</p> : null}
        {error ? <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}
        <button type="submit" disabled={busy} className={primaryButton}>{busy ? "Updating password…" : "Set new password"}</button>
        <button type="button" className="text-xs font-bold text-forest underline" onClick={() => { setToken(""); setStage("request"); setError(""); }}>Request a different code</button>
      </form>
    );
  }

  return (
    <form onSubmit={requestCode} className={`${card} w-full max-w-md space-y-4`}>
      <div className="flex items-start gap-2 text-forest">
        <KeyRound className="mt-0.5 h-5 w-5 shrink-0" />
        <div><h1 className="text-xl font-extrabold">{title}</h1><p className="mt-1 text-xs text-slate-500">We will send one code to both SMS and WhatsApp. It can be used once and expires after 15 minutes.</p></div>
      </div>
      <Field label="Call phone"><input className={field} required inputMode="tel" placeholder="0712 345 678" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" /></Field>
      {settingVerifiedPassword ? <p className="rounded-lg bg-amber-50 p-3 text-xs font-semibold text-amber-800">For an already-verified account without a password. Your verified status and Trusted bypass will not change.</p> : null}
      {error ? <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}
      <button type="submit" disabled={busy} className={primaryButton}>{busy ? "Sending code…" : "Send SMS + WhatsApp code"}</button>
      <p className="text-xs text-slate-500"><Link href="/scout/login" className="font-bold text-forest underline">← Back to Scout sign in</Link></p>
    </form>
  );
}
