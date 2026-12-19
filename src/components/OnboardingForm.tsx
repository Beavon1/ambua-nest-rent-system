"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  CreditCard,
  Loader2,
  Lock,
  Phone,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { PLATFORM_COMPLIANCE } from "./ComplianceFooter";

export interface OnboardingInvite {
  invitedAgencyName: string;
  invitedPhone: string;
  invitedEmail: string;
  trialDays: number;
}

interface OnboardingFormProps {
  inviteToken?: string;
  invite?: OnboardingInvite | null;
}

const BENEFITS = [
  "Unlimited tenant records, leases and inspections during the trial",
  "M-Pesa Paybill rent collection with official branded receipts",
  "Water billing, arrears tracking and 24-hour WhatsApp reminders",
  "Formal Kenyan notices to vacate with a full audit trail",
  "Caretaker and landlord portal links you can revoke at any time",
] as const;

/**
 * Self-service signup. A workspace is created with a 30-day trial (or the
 * duration carried by the invite), the owner is signed in immediately, and the
 * platform owner sees the new agency in /super-admin.
 */
export function OnboardingForm({ inviteToken = "", invite = null }: OnboardingFormProps) {
  const [agencyName, setAgencyName] = useState(invite?.invitedAgencyName ?? "");
  const [ownerName, setOwnerName] = useState("");
  const [ownerPhone, setOwnerPhone] = useState(invite?.invitedPhone ?? "");
  const [ownerEmail, setOwnerEmail] = useState(invite?.invitedEmail ?? "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [paybill, setPaybill] = useState("");
  const [businessRegNo, setBusinessRegNo] = useState("");
  const [kraPin, setKraPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trialDays = invite?.trialDays ?? 30;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);

    if (password.length < 8) {
      setError("Choose a password of at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("The two passwords do not match.");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/onboarding/agency", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agencyName: agencyName.trim(),
          ownerName: ownerName.trim(),
          ownerPhone: ownerPhone.trim(),
          ownerEmail: ownerEmail.trim(),
          password,
          defaultPaybillBusinessNo: paybill.trim(),
          businessRegNo: businessRegNo.trim(),
          kraPin: kraPin.trim(),
          inviteToken,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not start the trial.");
      window.location.assign(json.redirectTo || "/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start the trial.");
      setBusy(false);
    }
  };

  const inputClass =
    "mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-100";

  return (
    <div className="mx-auto grid w-full max-w-5xl gap-4 lg:grid-cols-[1fr_1.05fr]">
      {/* Pitch */}
      <aside className="rounded-3xl bg-[#064E3B] p-5 text-white shadow-xl sm:p-7">
        <p className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/20 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-amber-200">
          <ShieldCheck className="h-3 w-3" /> {trialDays}-day free trial
        </p>
        <h1 className="mt-3 text-xl font-black leading-tight sm:text-2xl">
          Start Your {trialDays}-Day Free Trial
        </h1>
        <p className="mt-1 text-sm font-semibold text-emerald-100">
          Property &amp; Rent Management System powered by Ambua Nest Realty
        </p>
        <p className="mt-2 text-[12px] leading-relaxed text-emerald-100/80">
          Built for Kenyan agencies and landlords in Eldoret and beyond. No card
          required — Beavon Atambo activates your plan only when you are ready.
        </p>

        <ul className="mt-4 space-y-2">
          {BENEFITS.map((benefit) => (
            <li key={benefit} className="flex items-start gap-2 text-[12px] text-emerald-50">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
              {benefit}
            </li>
          ))}
        </ul>

        <div className="mt-5 rounded-2xl bg-white/10 p-3 text-[10.5px] leading-relaxed text-emerald-50">
          <p className="font-extrabold uppercase tracking-wide text-amber-200">
            {PLATFORM_COMPLIANCE.legalName}
          </p>
          <p>Reg: {PLATFORM_COMPLIANCE.businessRegNo} · KRA PIN: {PLATFORM_COMPLIANCE.kraPin}</p>
          <p>{PLATFORM_COMPLIANCE.registeredAddress}</p>
          <p>
            {PLATFORM_COMPLIANCE.contactEmail} · Tel: {PLATFORM_COMPLIANCE.phone}
          </p>
        </div>

        <p className="mt-3 text-[11px] text-emerald-100/70">
          Already have a workspace?{" "}
          <Link href="/agency-login" className="font-bold text-white underline">
            Sign in
          </Link>
        </p>
      </aside>

      {/* Form */}
      <form
        onSubmit={submit}
        className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xl sm:p-6"
      >
        <div className="flex items-center gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-[#064E3B]">
            <Building2 className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">
              Create your agency workspace
            </h2>
            <p className="text-[11px] text-slate-500">
              You are signed in automatically once the trial starts.
            </p>
          </div>
        </div>

        {invite?.invitedAgencyName && (
          <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
            You were invited as <strong>{invite.invitedAgencyName}</strong> — you can
            change the name below.
          </p>
        )}

        {error && (
          <p className="mt-3 flex items-start gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
          </p>
        )}

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="text-[11px] font-bold text-slate-700">Agency name</label>
            <input
              value={agencyName}
              onChange={(event) => setAgencyName(event.target.value)}
              placeholder="e.g. Hodari Homes Eldoret"
              required
              className={inputClass}
            />
          </div>

          <div>
            <label className="flex items-center gap-1 text-[11px] font-bold text-slate-700">
              <UserRound className="h-3 w-3 text-slate-400" /> Owner full name
            </label>
            <input
              value={ownerName}
              onChange={(event) => setOwnerName(event.target.value)}
              placeholder="e.g. Beavon Atambo"
              required
              className={inputClass}
            />
          </div>

          <div>
            <label className="flex items-center gap-1 text-[11px] font-bold text-slate-700">
              <Phone className="h-3 w-3 text-slate-400" /> Phone
            </label>
            <input
              value={ownerPhone}
              onChange={(event) => setOwnerPhone(event.target.value)}
              placeholder="+254 7XX XXX XXX"
              required
              className={inputClass}
            />
          </div>

          <div>
            <label className="text-[11px] font-bold text-slate-700">
              Email (used to sign in)
            </label>
            <input
              type="email"
              value={ownerEmail}
              onChange={(event) => setOwnerEmail(event.target.value)}
              placeholder="owner@agency.co.ke"
              className={inputClass}
            />
          </div>

          <div>
            <label className="flex items-center gap-1 text-[11px] font-bold text-slate-700">
              <CreditCard className="h-3 w-3 text-slate-400" /> Default M-Pesa Paybill
            </label>
            <input
              value={paybill}
              onChange={(event) => setPaybill(event.target.value)}
              placeholder="Your M-Pesa Paybill number"
              inputMode="numeric"
              className={inputClass}
            />
            <p className="mt-1 text-[10px] text-slate-400">
              Optional — can be set per property later.
            </p>
          </div>

          <div>
            <label className="flex items-center gap-1 text-[11px] font-bold text-slate-700">
              <Lock className="h-3 w-3 text-slate-400" /> Password
            </label>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 8 characters"
              required
              minLength={8}
              className={inputClass}
            />
          </div>

          <div>
            <label className="text-[11px] font-bold text-slate-700">
              Confirm password
            </label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              placeholder="Repeat the password"
              required
              minLength={8}
              className={inputClass}
            />
          </div>

          <div>
            <label className="text-[11px] font-bold text-slate-700">
              Business Reg. No. (optional)
            </label>
            <input
              value={businessRegNo}
              onChange={(event) => setBusinessRegNo(event.target.value)}
              placeholder="e.g. BN-P7SEBWY7"
              className={inputClass}
            />
          </div>

          <div>
            <label className="text-[11px] font-bold text-slate-700">
              KRA PIN (optional)
            </label>
            <input
              value={kraPin}
              onChange={(event) => setKraPin(event.target.value)}
              placeholder="e.g. A017460595Z"
              className={inputClass}
            />
            <p className="mt-1 text-[10px] text-slate-400">
              Printed on receipts, notices and statements.
            </p>
          </div>
        </div>

        <button
          type="submit"
          disabled={busy}
          className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#064E3B] px-4 py-2.5 text-sm font-extrabold text-white transition hover:bg-[#053c2e] disabled:opacity-60"
        >
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <ArrowRight className="h-4 w-4" />
          )}
          Start my {trialDays}-day free trial
        </button>

        <p className="mt-2 text-center text-[10px] leading-relaxed text-slate-400">
          By starting a trial you agree to keep tenant data accurate and lawful.
          Your data stays exportable even if the trial lapses. Questions? Call{" "}
          {PLATFORM_COMPLIANCE.phone}.
        </p>
      </form>
    </div>
  );
}

export default OnboardingForm;
