"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  ShieldCheck,
} from "lucide-react";

export interface AccountPasswordSectionProps {
  fullName: string;
  email: string;
  roleLabel: string;
  /** TRUE when the account still carries the CEO-issued temporary password. */
  mustChangePassword: boolean;
  /** `staff` = agency login, `agency` = legacy agency owner email + password. */
  accountKind: "staff" | "agency";
}

export function AccountPasswordSection({
  fullName,
  email,
  roleLabel,
  mustChangePassword,
  accountKind,
}: AccountPasswordSectionProps) {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(mustChangePassword);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setDone(false);

    if (newPassword !== confirmPassword) {
      setError("The two new passwords do not match.");
      return;
    }
    if (newPassword.length < 8 || !/[a-zA-Z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      setError("Use at least 8 characters, mixing letters and numbers.");
      return;
    }

    setSaving(true);
    try {
      const response = await fetch("/api/account/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        otherSessionsSignedOut?: number;
      };
      if (!response.ok) {
        setError(data.error || "Could not change the password.");
        return;
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPending(false);
      setDone(true);
      router.refresh();
    } catch {
      setError("Network error while changing the password.");
    } finally {
      setSaving(false);
    }
  };

  const inputType = showPasswords ? "text" : "password";

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50/70 via-white to-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-xl bg-[#064E3B] text-white">
              <ShieldCheck className="h-4.5 w-4.5" />
            </span>
            <div>
              <h1 className="text-base font-extrabold text-slate-900">My Account & Password</h1>
              <p className="mt-0.5 text-[11.5px] text-slate-600">
                {fullName} · {roleLabel} · {email}
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-emerald-800 ring-1 ring-emerald-200">
            <KeyRound className="h-3 w-3" />
            {accountKind === "staff" ? "Office login" : "Workspace owner login"}
          </span>
        </div>
      </section>

      {pending && (
        <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[11.5px] font-semibold text-amber-900">
          You are still signed in with the temporary password your agency owner issued. Set a
          private password below — only you will know it.
        </p>
      )}

      {done && (
        <p className="flex items-start gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2.5 text-[11.5px] font-semibold text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Password updated. Other devices signed in with the old password were signed out; use
          your new password from now on.
        </p>
      )}

      {error && (
        <p className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2.5 text-[11.5px] font-semibold text-rose-800">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      )}

      <form
        onSubmit={submit}
        className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-extrabold text-slate-900">Change password</h2>
          <button
            type="button"
            onClick={() => setShowPasswords((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[10.5px] font-bold text-slate-500 hover:text-slate-800"
          >
            {showPasswords ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
            {showPasswords ? "Hide" : "Show"}
          </button>
        </div>

        <label className="block">
          <span className="mb-1 block text-[11px] font-bold text-slate-700">
            Current password
          </span>
          <input
            type={inputType}
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            required
            autoComplete="current-password"
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
          />
        </label>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-[11px] font-bold text-slate-700">New password</span>
            <input
              type={inputType}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              required
              autoComplete="new-password"
              placeholder="8+ characters, letters + numbers"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] font-bold text-slate-700">
              Confirm new password
            </span>
            <input
              type={inputType}
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              required
              autoComplete="new-password"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </label>
        </div>

        <p className="text-[10px] leading-relaxed text-slate-500">
          Changing your password signs out every other device on this login. Your current session
          stays active. The agency owner cannot see your password.
        </p>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-3.5 py-2 text-[11.5px] font-bold text-white hover:bg-[#047857] disabled:opacity-60"
        >
          {saving ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <KeyRound className="h-3.5 w-3.5" />
          )}
          Save new password
        </button>
      </form>
    </div>
  );
}

export default AccountPasswordSection;
