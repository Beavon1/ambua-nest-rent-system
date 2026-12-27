"use client";

import React, { useState } from "react";
import Link from "next/link";
import { BadgeCheck } from "lucide-react";
import { api, card, errorText, primaryButton } from "@/components/ui-kit";
import { SCOUT_DESK_PHONE as DESK_PHONE } from "@/lib/marketplace/scout-desk";

/** Confirms a scout's phone by consuming their one-time activation link. */
export function ScoutActivationForm({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const activate = async () => {
    setBusy(true);
    setError("");
    try {
      const response = await api<{ redirect?: string }>("/api/scout/activate", {
        method: "POST",
        body: JSON.stringify({ token }),
      });
      window.location.href = response.redirect ?? "/scout/login?activated=1";
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <section className={`${card} w-full max-w-md space-y-4`} aria-live="polite">
      <div className="flex items-start gap-2 text-emerald-800">
        <BadgeCheck className="mt-0.5 h-5 w-5 shrink-0" />
        <div>
          <h1 className="text-lg font-extrabold">Activate your Scout account</h1>
          <p className="mt-1 text-xs text-slate-500">
            Press the button once to confirm your phone. This link works one time and expires 24 hours after it was issued.
          </p>
        </div>
      </div>
      {error ? (
        <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm font-semibold text-rose-700">
          {error}
        </p>
      ) : null}
      <button type="button" disabled={busy} onClick={() => void activate()} className={primaryButton}>
        {busy ? "Activating…" : "Activate my Scout account"}
      </button>
      <p className="text-xs text-slate-500">
        Link not working? Call Ambua Nest Realty on <span className="font-bold text-slate-700">{DESK_PHONE}</span>. Once activated, <Link href="/scout/login" className="font-bold text-forest underline">sign in with your password</Link>.
      </p>
    </section>
  );
}
