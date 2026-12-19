"use client";

import React from "react";
import { Check, Loader2 } from "lucide-react";

/** Online tick that mirrors the printed [ ] box on the A4 reconciliation sheet. */
export function TickSheetToggle({
  paymentId,
  initialTicked,
  initialAt,
  initialBy,
}: {
  paymentId: string;
  initialTicked: boolean;
  initialAt: string;
  initialBy: string;
}) {
  const [ticked, setTicked] = React.useState(initialTicked);
  const [at, setAt] = React.useState(initialAt);
  const [by, setBy] = React.useState(initialBy);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/payments/${encodeURIComponent(paymentId)}/tick`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticked: !ticked }),
      });
      const data = (await response.json().catch(() => null)) as
        | { ticked?: boolean; tickedAt?: string; tickedBy?: string; error?: string }
        | null;
      if (!response.ok) {
        setError(data?.error || "Could not sync the tick.");
        return;
      }
      setTicked(Boolean(data?.ticked));
      setAt(data?.tickedAt ?? "");
      setBy(data?.tickedBy ?? "");
    } catch {
      setError("Network problem — the tick will sync when you retry.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={busy}
        aria-pressed={ticked}
        className={`inline-flex h-5 w-5 items-center justify-center rounded border text-[10px] font-black ${
          ticked
            ? "border-emerald-700 bg-emerald-700 text-white"
            : "border-slate-400 bg-white text-transparent"
        }`}
      >
        {busy ? <Loader2 className="h-3 w-3 animate-spin text-slate-500" /> : <Check className="h-3 w-3" />}
      </button>
      <span className="text-[9px] leading-tight text-slate-500">
        {ticked ? `synced${by ? ` · ${by}` : ""}` : "tap to sync"}
      </span>
      {error && <span className="text-[9px] font-semibold text-rose-600">{error}</span>}
      {at && <span className="hidden text-[9px] text-slate-400 print:inline">(online)</span>}
    </div>
  );
}
