"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  Loader2,
  ShieldCheck,
  XCircle,
} from "lucide-react";

/**
 * Bulk paste of M-Pesa / bank payment lines, shared by the caretaker and
 * landlord portals (the office uses the same API from Settings → Payments).
 *
 * Pasting never moves money. Every line is labelled:
 *   verified           — one tenant matched, amount looks right
 *   duplicate          — that M-Pesa code is already in the ledger
 *   unmatched          — nobody in scope matches the payer
 *   mismatch_suspected — matched, but the name/phone/amount disagrees
 *
 * Account references (`HFCB-04`) and rail words are highlighted in the pasted
 * text so the operator can see *why* a line matched.
 */

interface IntakeRow {
  id: string;
  rawLine: string;
  mpesaCode: string;
  amount: number;
  senderName: string;
  senderPhone: string;
  accountReference: string;
  detectedRail: string;
  matchedTenantName: string;
  matchStrategy: string;
  status: "verified" | "duplicate" | "unmatched" | "mismatch_suspected";
  reasons: string;
  paymentId: string;
}

interface BulkPasteCardProps {
  /** `caretaker` | `landlord` — only affects the wording, server enforces scope. */
  role: "caretaker" | "landlord";
  currency?: string;
  onToast?: (type: "success" | "error" | "info", text: string) => void;
}

const STATUS_STYLE: Record<IntakeRow["status"], string> = {
  verified: "bg-emerald-100 text-emerald-800",
  duplicate: "bg-slate-200 text-slate-700",
  unmatched: "bg-amber-100 text-amber-900",
  mismatch_suspected: "bg-rose-100 text-rose-800",
};

const STATUS_LABEL: Record<IntakeRow["status"], string> = {
  verified: "Verified",
  duplicate: "Duplicate",
  unmatched: "Unmatched",
  mismatch_suspected: "Mismatch?",
};

function money(value: number, currency: string) {
  return `${currency === "KES" || !currency ? "KES" : currency} ${Math.round(
    Number(value) || 0
  ).toLocaleString("en-KE")}`;
}

export function BulkPasteCard({ role, currency = "KES", onToast }: BulkPasteCardProps) {
  const [raw, setRaw] = useState("");
  const [rows, setRows] = useState<IntakeRow[]>([]);
  const [summary, setSummary] = useState<Record<string, number> | null>(null);
  const [canPost, setCanPost] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const parse = async () => {
    if (!raw.trim()) {
      setError("Paste at least one payment line first.");
      return;
    }
    setBusy("parse");
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/payments/intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "parse", raw }),
      });
      const data = (await res.json()) as {
        rows?: IntakeRow[];
        summary?: Record<string, number>;
        message?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Failed to parse the pasted lines");
      setRows(data.rows ?? []);
      setSummary(data.summary ?? null);
      setNotice(data.message ?? "Lines parsed.");
      onToast?.("success", data.message ?? "Lines parsed.");
      // Re-read the queue so the post button reflects server permissions.
      const queue = await fetch("/api/payments/intake", { cache: "no-store" });
      if (queue.ok) {
        const payload = (await queue.json()) as { canPost?: boolean };
        setCanPost(Boolean(payload.canPost));
      }
      setRaw("");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to parse the pasted lines";
      setError(message);
      onToast?.("error", message);
    } finally {
      setBusy("");
    }
  };

  const postVerified = async () => {
    const rowIds = rows
      .filter((row) => row.status === "verified" && !row.paymentId)
      .map((row) => row.id);
    if (!rowIds.length) {
      setError("No verified line is waiting to be posted.");
      return;
    }
    setBusy("post");
    setError(null);
    try {
      const res = await fetch("/api/payments/intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "post", rowIds }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to post the verified lines");
      setNotice(data.message ?? "Posted.");
      onToast?.("success", data.message ?? "Posted.");
      setRows([]);
      setSummary(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to post the verified lines";
      setError(message);
      onToast?.("error", message);
    } finally {
      setBusy("");
    }
  };

  const verifiedCount = rows.filter((row) => row.status === "verified" && !row.paymentId).length;

  return (
    <section
      aria-label="Bulk paste payment lines"
      className="rounded-2xl border border-hairline bg-card p-3 shadow-card sm:p-4"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
        <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-forest">
          <ClipboardPaste className="h-4 w-4" /> Bulk paste payment lines
        </h3>
        <span className="rounded-full bg-group px-2 py-0.5 text-[10px] font-bold text-slate-600">
          {role === "caretaker" ? "Your units only" : "Your plots only"}
        </span>
      </div>

      <p className="mb-2 px-1 text-[11px] leading-relaxed text-slate-600">
        Paste the M-Pesa (or bank) messages, one per line. Nothing is posted until the office
        verifies — every line is labelled verified, duplicate, unmatched or mismatch.
      </p>

      <textarea
        value={raw}
        onChange={(event) => setRaw(event.target.value)}
        rows={5}
        placeholder={
          "TD49K8M2PQ Confirmed. Ksh15,000.00 received from GRACE WANJIKU 0712345678 on 3/12/26 Account HFCB-01"
        }
        className="w-full rounded-xl border border-hairline bg-white px-3 py-2 font-numeric text-[11px] text-slate-800 outline-none focus:border-forest focus:ring-1 focus:ring-forest/20"
      />

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void parse()}
          disabled={busy === "parse"}
          className="inline-flex items-center gap-1.5 rounded-xl bg-forest px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-60"
        >
          {busy === "parse" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5" />
          )}
          Verify lines
        </button>
        {canPost && (
          <button
            type="button"
            onClick={() => void postVerified()}
            disabled={busy === "post" || verifiedCount === 0}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-600 bg-emerald-50 px-3 py-1.5 text-[11px] font-bold text-emerald-800 disabled:opacity-50"
          >
            {busy === "post" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
            Post {verifiedCount > 0 ? `${verifiedCount} verified` : "verified"}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setRaw("");
            setRows([]);
            setSummary(null);
            setError(null);
            setNotice(null);
          }}
          className="inline-flex items-center gap-1.5 rounded-xl border border-hairline px-3 py-1.5 text-[11px] font-bold text-slate-600"
        >
          <XCircle className="h-3.5 w-3.5" /> Clear
        </button>
      </div>

      {error && (
        <p className="mt-2 flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-800">
          <AlertTriangle className="h-3.5 w-3.5" /> {error}
        </p>
      )}
      {notice && (
        <p className="mt-2 flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-2 text-[11px] font-semibold text-emerald-800">
          <CheckCircle2 className="h-3.5 w-3.5" /> {notice}
        </p>
      )}

      {summary && (
        <div className="mt-2 flex flex-wrap gap-1.5 px-1 text-[10px] font-bold uppercase">
          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-800">
            {summary.verified ?? 0} verified
          </span>
          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-slate-700">
            {summary.duplicate ?? 0} duplicate
          </span>
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-900">
            {summary.unmatched ?? 0} unmatched
          </span>
          <span className="rounded-full bg-rose-100 px-2 py-0.5 text-rose-800">
            {summary.mismatch_suspected ?? 0} flagged
          </span>
        </div>
      )}

      {rows.length > 0 && (
        <ul className="mt-2 space-y-2">
          {rows.map((row) => (
            <li
              key={`${row.id}-${row.mpesaCode}`}
              className="rounded-xl border border-hairline bg-white px-3 py-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${STATUS_STYLE[row.status]}`}>
                    {STATUS_LABEL[row.status]}
                  </span>
                  <span className="font-numeric text-[11px] font-bold text-slate-800">
                    {row.mpesaCode || "—"}
                  </span>
                  <span className="font-numeric text-[11px] text-slate-600">
                    {money(row.amount, currency)}
                  </span>
                  {row.accountReference && (
                    <span className="font-numeric rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-900">
                      {row.accountReference}
                    </span>
                  )}
                  {row.detectedRail && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                      {row.detectedRail}
                    </span>
                  )}
                </div>
                <span className="text-[10px] font-semibold text-slate-500">
                  {row.matchedTenantName ? `→ ${row.matchedTenantName}` : "no match"}
                  {row.paymentId ? " · posted" : ""}
                </span>
              </div>
              <p className="mt-1 truncate text-[10px] text-slate-500">{row.rawLine}</p>
              {row.reasons && (
                <p className="mt-0.5 text-[10px] font-semibold text-amber-800">{row.reasons}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
