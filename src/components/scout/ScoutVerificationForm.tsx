"use client";

import React, { useState } from "react";
import Link from "next/link";
import { BadgeCheck } from "lucide-react";
import { api, card, errorText, field, Field, primaryButton } from "@/components/ui-kit";

/** One-time phone confirmation shared by registration and the sign-in screen. */
export function ScoutVerificationForm({ initialPhone = "" }: { initialPhone?: string }) {
  const [phone, setPhone] = useState(initialPhone);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api("/api/scout/verify", { method: "POST", body: JSON.stringify({ phone, code }) });
      window.location.href = "/scout";
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const resendCode = async () => {
    setResending(true);
    setError("");
    setNotice("");
    try {
      const response = await api<{ message?: string }>("/api/scout/verify/resend", {
        method: "POST",
        body: JSON.stringify({ phone }),
      });
      setNotice(response.message ?? "Check SMS and WhatsApp for your one-time code.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setResending(false);
    }
  };

  return (
    <form onSubmit={submit} className={`${card} w-full max-w-md space-y-4`}>
      <div className="flex items-start gap-2 text-emerald-800">
        <BadgeCheck className="mt-0.5 h-5 w-5 shrink-0" />
        <div>
          <h2 className="text-lg font-extrabold">Verify your phone</h2>
          <p className="mt-1 text-xs text-slate-500">Enter the one-time code sent to both SMS and WhatsApp. It expires after 15 minutes and works once.</p>
        </div>
      </div>
      <Field label="Call phone">
        <input className={field} required inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" placeholder="0712 345 678" />
      </Field>
      <Field label="Verification code">
        <input className={field} required inputMode="numeric" autoComplete="one-time-code" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} placeholder="6-digit code" />
      </Field>
      {notice ? <p role="status" className="rounded-lg bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">{notice}</p> : null}
      {error ? <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}
      <button type="submit" disabled={busy || resending} className={primaryButton}>{busy ? "Verifying…" : "Verify phone & open Scout Portal"}</button>
      <button type="button" disabled={busy || resending} onClick={() => void resendCode()} className="text-xs font-bold text-forest underline disabled:opacity-50">{resending ? "Sending…" : "Send a new code"}</button>
      <p className="text-xs text-slate-500">Already verified? <Link href="/scout/login" className="font-bold text-forest underline">Sign in with your password</Link>.</p>
    </form>
  );
}
