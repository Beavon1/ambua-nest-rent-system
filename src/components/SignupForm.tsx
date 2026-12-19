"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  Phone,
  ShieldCheck,
  User,
} from "lucide-react";
import { TRIAL_DAYS } from "@/lib/plans";

interface SignupState {
  agencyName: string;
  adminName: string;
  email: string;
  phone: string;
  password: string;
  paybill: string;
}

const INITIAL: SignupState = {
  agencyName: "",
  adminName: "",
  email: "",
  phone: "",
  password: "",
  paybill: "",
};

const inputClass =
  "w-full rounded-xl border border-hairline-strong bg-white px-3 py-2.5 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15";

function passwordScore(password: string): { score: number; label: string; tone: string } {
  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;
  if (score <= 2) return { score, label: "Weak", tone: "bg-rose-500" };
  if (score <= 3) return { score, label: "Fair", tone: "bg-amber-500" };
  if (score === 4) return { score, label: "Good", tone: "bg-emerald-500" };
  return { score, label: "Strong", tone: "bg-emerald-600" };
}

/**
 * Self-serve trial signup.
 *
 * Posts to the existing `/api/onboarding/agency` provisioner (rate limited per
 * IP, unique slug, `plan = trial`, `trial_ends_at = now + 30 days`) and lands
 * the new owner on their own empty workspace. The API sets the session cookie,
 * so no second login step is needed.
 */
export function SignupForm() {
  const [form, setForm] = useState<SignupState>(INITIAL);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof SignupState, string>>>({});

  const score = passwordScore(form.password);

  const update = (key: keyof SignupState) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setForm((current) => ({ ...current, [key]: event.target.value }));
    setFieldErrors((current) => ({ ...current, [key]: undefined }));
  };

  const validate = (): boolean => {
    const next: Partial<Record<keyof SignupState, string>> = {};
    if (form.agencyName.trim().length < 2) next.agencyName = "Enter your agency name.";
    if (form.adminName.trim().length < 2) next.adminName = "Enter your full name.";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(form.email.trim())) {
      next.email = "Enter a valid email address.";
    }
    if (form.phone.replace(/\D/g, "").length < 9) next.phone = "Enter a valid phone number.";
    if (form.password.length < 8) next.password = "Use at least 8 characters.";
    setFieldErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!validate()) return;

    setBusy(true);
    try {
      const response = await fetch("/api/onboarding/agency", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agencyName: form.agencyName.trim(),
          ownerName: form.adminName.trim(),
          ownerEmail: form.email.trim(),
          ownerPhone: form.phone.trim(),
          password: form.password,
          defaultPaybillBusinessNo: form.paybill.trim(),
          // Self-serve signup always requires an email; the invite flow does not.
          requireEmail: true,
        }),
      });
      const json = (await response.json().catch(() => null)) as
        | { error?: string; redirectTo?: string; agency?: { trialDays?: number } }
        | null;

      if (!response.ok) {
        setError(
          response.status === 429
            ? "Too many signups from this connection. Please try again in an hour or call +254 722 712 935."
            : json?.error || "We could not create the workspace. Please try again."
        );
        return;
      }

      window.location.assign(json?.redirectTo || "/dashboard");
    } catch {
      setError("Network error — check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="rounded-3xl border border-hairline bg-white p-5 shadow-xl sm:p-6" noValidate>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-black tracking-tight text-forest sm:text-[24px]">
            Start your {TRIAL_DAYS}-day free trial
          </h1>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
            One minute to set up. Your agency gets its own isolated workspace — no card details
            collected in the app.
          </p>
        </div>
        <span className="hidden shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2.5 py-1 text-[10px] font-black uppercase tracking-wide text-accent sm:inline-flex">
          <ShieldCheck className="h-3 w-3" aria-hidden /> No card
        </span>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className="mb-1 flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wide text-slate-500">
            <Building2 className="h-3 w-3" aria-hidden /> Agency name
          </span>
          <input
            className={inputClass}
            value={form.agencyName}
            onChange={update("agencyName")}
            placeholder="e.g. Rift Valley Homes Agency"
            autoComplete="organization"
            required
          />
          {fieldErrors.agencyName && (
            <span className="mt-1 block text-[11px] font-semibold text-rose-600">{fieldErrors.agencyName}</span>
          )}
        </label>

        <label className="block">
          <span className="mb-1 flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wide text-slate-500">
            <User className="h-3 w-3" aria-hidden /> Your full name
          </span>
          <input
            className={inputClass}
            value={form.adminName}
            onChange={update("adminName")}
            placeholder="Admin name"
            autoComplete="name"
            required
          />
          {fieldErrors.adminName && (
            <span className="mt-1 block text-[11px] font-semibold text-rose-600">{fieldErrors.adminName}</span>
          )}
        </label>

        <label className="block">
          <span className="mb-1 flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wide text-slate-500">
            <Phone className="h-3 w-3" aria-hidden /> Phone (WhatsApp)
          </span>
          <input
            className={inputClass}
            value={form.phone}
            onChange={update("phone")}
            placeholder="07xx xxx xxx"
            inputMode="tel"
            autoComplete="tel"
            required
          />
          {fieldErrors.phone && (
            <span className="mt-1 block text-[11px] font-semibold text-rose-600">{fieldErrors.phone}</span>
          )}
        </label>

        <label className="block sm:col-span-2">
          <span className="mb-1 flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wide text-slate-500">
            <Mail className="h-3 w-3" aria-hidden /> Email
          </span>
          <input
            className={inputClass}
            value={form.email}
            onChange={update("email")}
            placeholder="you@agency.co.ke"
            inputMode="email"
            autoComplete="email"
            required
          />
          {fieldErrors.email && (
            <span className="mt-1 block text-[11px] font-semibold text-rose-600">{fieldErrors.email}</span>
          )}
        </label>

        <label className="block sm:col-span-2">
          <span className="mb-1 flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wide text-slate-500">
            <Lock className="h-3 w-3" aria-hidden /> Password
          </span>
          <div className="relative">
            <input
              className={`${inputClass} pr-10`}
              type={showPassword ? "text" : "password"}
              value={form.password}
              onChange={update("password")}
              placeholder="At least 8 characters"
              autoComplete="new-password"
              required
            />
            <button
              type="button"
              onClick={() => setShowPassword((value) => !value)}
              className="absolute inset-y-0 right-2 my-auto h-7 w-7 rounded-lg text-slate-400 transition hover:bg-group hover:text-slate-700"
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <EyeOff className="mx-auto h-4 w-4" /> : <Eye className="mx-auto h-4 w-4" />}
            </button>
          </div>
          {form.password.length > 0 && (
            <span className="mt-1.5 flex items-center gap-1.5">
              <span className="flex h-1 flex-1 gap-0.5" aria-hidden>
                {[1, 2, 3, 4, 5].map((step) => (
                  <span
                    key={step}
                    className={`h-1 flex-1 rounded-full ${step <= score.score ? score.tone : "bg-hairline"}`}
                  />
                ))}
              </span>
              <span className="text-[10px] font-bold text-slate-500">{score.label}</span>
            </span>
          )}
          {fieldErrors.password && (
            <span className="mt-1 block text-[11px] font-semibold text-rose-600">{fieldErrors.password}</span>
          )}
        </label>

        <label className="block sm:col-span-2">
          <span className="mb-1 flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wide text-slate-500">
            M-Pesa Paybill (optional)
          </span>
          <input
            className={inputClass}
            value={form.paybill}
            onChange={update("paybill")}
            placeholder="Your M-Pesa Paybill business number"
            inputMode="numeric"
          />
          <span className="mt-1 block text-[10.5px] text-slate-500">
            Used on receipts and reminders. You can also log payments straight from the M-Pesa SMS
            and add this later.
          </span>
        </label>
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] font-semibold text-rose-800">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-forest px-4 py-3 text-[13px] font-black text-white shadow-md transition hover:bg-accent disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
        {busy ? "Creating your workspace…" : `Create workspace & start ${TRIAL_DAYS}-day trial`}
        {!busy && <ArrowRight className="h-4 w-4" aria-hidden />}
      </button>

      <ul className="mt-3 grid gap-1 text-[10.5px] font-semibold text-slate-500 sm:grid-cols-2">
        {[
          "Full access for 30 days",
          "Read-only after the trial, data exportable",
          "Your workspace is isolated by agency ID",
          "Cancel by simply not activating a plan",
        ].map((item) => (
          <li key={item} className="flex items-center gap-1">
            <CheckCircle2 className="h-3 w-3 shrink-0 text-collected" aria-hidden /> {item}
          </li>
        ))}
      </ul>

      <p className="mt-3 border-t border-hairline pt-3 text-center text-[11.5px] text-slate-600">
        Already have a workspace?{" "}
        <Link href="/login" className="font-bold text-accent hover:underline">
          Agency sign in
        </Link>
      </p>
    </form>
  );
}
