"use client";

import React, { useCallback, useEffect, useState } from "react";
import { KeyRound, Loader2, ArrowRight, AlertCircle } from "lucide-react";
import { PasskeySignInButton } from "./PasskeySignInButton";

type PortalRole = "admin" | "landlord" | "caretaker" | "tenant" | "workspace";

interface PortalAuthGateProps {
  portalRole: PortalRole;
  title?: string;
  description?: string;
  /** Where to send the user after a successful sign-in. */
  next?: string;
  /** Pre-filled code from `?code=` links so portal links are one click. */
  initialCode?: string;
  /** Show the "agency admin" link back to the console. */
  compact?: boolean;
}

const COPY: Record<PortalRole, { title: string; description: string }> = {
  admin: {
    title: "Agency sign in",
    description:
      "Enter your agency access code to open the management console.",
  },
  workspace: {
    title: "Workspace portal",
    description:
      "Enter an agency access code to open that workspace, or sign in as an agency admin to switch workspaces.",
  },
  landlord: {
    title: "Landlord portal",
    description:
      "Enter the landlord access code issued by your managing agency to view your portfolio, statements and remittances.",
  },
  caretaker: {
    title: "Caretaker portal",
    description:
      "Enter your caretaker access code to see only the plots and rooms assigned to you.",
  },
  tenant: {
    title: "Tenant portal",
    description:
      "Enter your tenant access code to view your balance, receipts and lease.",
  },
};

export function PortalAuthGate({
  portalRole,
  title,
  description,
  next,
  initialCode,
  compact,
}: PortalAuthGateProps) {
  const [code, setCode] = useState(initialCode ?? "");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const copy = COPY[portalRole];

  const submit = useCallback(
    async (value: string) => {
      const trimmed = value.trim();
      if (!trimmed) {
        setError("Enter your access code.");
        return;
      }
      setSubmitting(true);
      setError(null);
      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: trimmed }),
          cache: "no-store",
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(json.error || "That access code is not valid.");
          setSubmitting(false);
          return;
        }
        window.location.assign(next || json.redirect || "/dashboard");
      } catch {
        setError("Network error. Check your connection and try again.");
        setSubmitting(false);
      }
    },
    [next]
  );

  // One-click portal links (`/portal/caretaker?code=ANR-XXXX-XXXX`).
  // Deferred to a macrotask so the auto-submit (and its state updates) happens
  // after paint, never synchronously inside the effect body.
  useEffect(() => {
    if (!initialCode || initialCode.trim().length < 6) return;
    const timer = setTimeout(() => {
      void submit(initialCode);
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brand/ambua-nest-realty-logo.png"
            alt="Ambua Nest Realty"
            className="h-20 w-auto"
          />
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-5">
            <h1 className="text-lg font-extrabold tracking-tight text-slate-900">
              {title ?? copy.title}
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              {description ?? copy.description}
            </p>
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit(code);
            }}
            className="space-y-3"
          >
            <label
              htmlFor="portal-access-code"
              className="block text-[11px] font-bold uppercase tracking-wide text-slate-500"
            >
              Access code
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                id="portal-access-code"
                type="text"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="ANR-XXXX-XXXX"
                className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-9 pr-3 font-mono text-sm tracking-wide text-slate-900 uppercase placeholder:text-slate-400 focus:border-forest focus:outline-none focus:ring-2 focus:ring-emerald-100"
              />
            </div>

            {error && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[11px] font-semibold text-rose-800">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-forest px-4 py-2.5 text-sm font-bold text-white transition hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Verifying…
                </>
              ) : (
                <>
                  Open portal
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </form>

          <div className="my-4 flex items-center gap-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            <span className="h-px flex-1 bg-slate-200" />
            or
            <span className="h-px flex-1 bg-slate-200" />
          </div>
          <PasskeySignInButton scope="admin" />

          {!compact && (
            <p className="mt-5 border-t border-slate-100 pt-4 text-[11px] leading-relaxed text-slate-500">
              Access codes are issued by your managing agency in{" "}
              <span className="font-semibold text-slate-700">
                Portals &amp; access
              </span>
              . Each code unlocks exactly one landlord, caretaker or tenant
              scope and can be revoked at any time.
            </p>
          )}
        </div>

        <p className="mt-5 text-center text-[11px] text-slate-500">
          Agency administrator?{" "}
          <a href="/login" className="font-bold text-forest hover:underline">
            Sign in to the console
          </a>
        </p>
      </div>
    </div>
  );
}
