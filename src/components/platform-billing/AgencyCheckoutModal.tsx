"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  Phone,
  Printer,
  RefreshCw,
  Smartphone,
  X,
} from "lucide-react";
import { formatKES } from "@/lib/format";
import type { PlatformInvoice } from "./types";

type Phase =
  | "idle"
  | "sending"
  | "waiting"
  | "paid"
  | "failed"
  | "expired"
  | "timeout"
  | "error";

interface StatusResponse {
  status?: string;
  mpesaReceiptNumber?: string;
  resultDesc?: string;
  requeried?: boolean;
  lastQueriedAt?: string;
  error?: string;
  invoice?: { status?: string; receiptNumber?: string };
}

/**
 * Agency checkout for one platform invoice: STK Push to Till 9597373 with
 * live status polling, plus the manual Till fallback printed in full so the
 * payment can always be completed from the phone's M-Pesa menu.
 *
 * The modal is mounted per-invoice by its parent, which is what scopes the
 * generated Idempotency-Key to one checkout attempt: retries re-send the
 * same key and the server replays the same intent instead of re-prompting.
 */
export function AgencyCheckoutModal({
  invoice,
  defaultPhone,
  till,
  tillOwner,
  stkConfigured,
  onClose,
  onPaid,
}: {
  invoice: PlatformInvoice;
  defaultPhone: string;
  till: string;
  tillOwner: string;
  stkConfigured: boolean;
  onClose: () => void;
  onPaid: () => void;
}) {
  const [phone, setPhone] = useState(defaultPhone);
  const [phase, setPhase] = useState<Phase>("idle");
  const [reference, setReference] = useState(invoice.latestIntent?.reference ?? "");
  const [error, setError] = useState("");
  const [mpesaCode, setMpesaCode] = useState(invoice.mpesaReceiptNumber || "");
  const [receiptNumber, setReceiptNumber] = useState(invoice.receiptNumber || "");
  const [copied, setCopied] = useState("");
  const [requerying, setRequerying] = useState(false);
  const [checkNote, setCheckNote] = useState("");
  const freshIdempotencyKey = () =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `idem-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const [idempotencyKey, setIdempotencyKey] = useState(freshIdempotencyKey);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptsRef = useRef(0);
  const paidNotifiedRef = useRef(false);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const markPaid = useCallback(
    (status: StatusResponse) => {
      stopPolling();
      setPhase("paid");
      if (status.mpesaReceiptNumber) setMpesaCode(status.mpesaReceiptNumber);
      if (status.invoice?.receiptNumber) setReceiptNumber(status.invoice.receiptNumber);
      if (!paidNotifiedRef.current) {
        paidNotifiedRef.current = true;
        onPaid();
      }
    },
    [onPaid, stopPolling]
  );

  const startPolling = useCallback(
    (ref: string) => {
      stopPolling();
      attemptsRef.current = 0;
      pollRef.current = setInterval(async () => {
        attemptsRef.current += 1;
        if (attemptsRef.current > 40) {
          stopPolling();
          setPhase((current) => (current === "waiting" ? "timeout" : current));
          return;
        }
        try {
          const res = await fetch(
            `/api/payments/${encodeURIComponent(ref)}/status`,
            { cache: "no-store" }
          );
          if (!res.ok) return;
          const json = (await res.json()) as StatusResponse;
          if (json.status === "PAID" || json.invoice?.status === "PAID") {
            markPaid(json);
          } else if (json.status === "FAILED") {
            stopPolling();
            setPhase("failed");
            setError(json.resultDesc || "The M-Pesa prompt did not complete. You can pay manually to the Till below.");
          } else if (json.status === "EXPIRED") {
            stopPolling();
            setPhase("expired");
            setCheckNote(json.resultDesc || "The payment prompt expired.");
          } else if (json.status === "TIMED_OUT") {
            stopPolling();
            setPhase("timeout");
            setCheckNote(json.resultDesc || "The STK Push timed out without confirmation.");
          }
        } catch {
          // Transient network blip — the next tick retries.
        }
      }, 3000);
    },
    [markPaid, stopPolling]
  );

  /**
   * Server-side "Check Status / Re-query". The server sweeps expiry and asks
   * Daraja `stkpushquery` when appropriate; the client never supplies status.
   */
  const requery = async () => {
    const ref = reference || invoice.latestIntent?.reference || invoice.reference;
    if (!ref || requerying) return;
    setRequerying(true);
    setCheckNote("");
    try {
      const res = await fetch(`/api/payments/${encodeURIComponent(ref)}/requery`, {
        method: "POST",
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as StatusResponse;
      if (res.status === 429) {
        setCheckNote("Checked recently — please wait a moment before checking again.");
        return;
      }
      if (!res.ok) {
        setCheckNote(json.error || "Could not check M-Pesa right now — try again shortly.");
        return;
      }
      if (json.status === "PAID" || json.invoice?.status === "PAID") {
        markPaid(json);
        return;
      }
      if (json.status === "FAILED") {
        stopPolling();
        setPhase("failed");
        setError(json.resultDesc || "The M-Pesa prompt did not complete.");
        setCheckNote("Daraja reports the prompt failed.");
        return;
      }
      if (json.status === "TIMED_OUT") {
        stopPolling();
        setPhase("timeout");
      } else if (json.status === "EXPIRED") {
        stopPolling();
        setPhase("expired");
      } else if (phase === "expired" || phase === "timeout" || phase === "failed") {
        setPhase("waiting");
      }
      setCheckNote(
        json.resultDesc ||
          (json.requeried
            ? "Checked with M-Pesa — still awaiting PIN confirmation."
            : "Status refreshed — still awaiting confirmation.")
      );
    } catch {
      setCheckNote("Could not reach the server. Try again in a moment.");
    } finally {
      setRequerying(false);
    }
  };

  const sendStkPush = async () => {
    setError("");
    const cleaned = phone.replace(/[\s-]/g, "");
    if (!/^(?:\+?254|0)?[17]\d{8}$/.test(cleaned)) {
      setPhase("error");
      setError("Enter a valid Kenyan phone number, e.g. +254712345678.");
      return;
    }
    // A timed-out / expired / failed attempt must get a fresh key so the
    // server issues a new STK prompt instead of replaying the dead intent.
    const key =
      phase === "expired" || phase === "failed" || phase === "timeout"
        ? freshIdempotencyKey()
        : idempotencyKey;
    if (key !== idempotencyKey) setIdempotencyKey(key);
    setPhase("sending");
    try {
      const res = await fetch("/api/payments/stk-push", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify({ invoiceId: invoice.id, phone: cleaned }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        reference?: string;
        checkoutRequestId?: string;
        status?: string;
        fallbackMode?: string;
      };
      if (json.reference) setReference(json.reference);
      if (!res.ok || !json.ok) {
        setPhase("failed");
        setError(
          json.error ||
            "The STK Push could not be sent. Pay manually to the Till below using the invoice reference."
        );
        return;
      }
      if (json.fallbackMode === "manual_till" || !json.checkoutRequestId) {
        setPhase("timeout");
        setError(
          "STK Push is not available right now — pay manually to the Till below. Your payment reference is shown under the amount."
        );
        return;
      }
      setPhase("waiting");
      if (json.reference) startPolling(json.reference);
    } catch {
      setPhase("error");
      setError("Could not reach the server. Check your connection, then try again — or pay manually to the Till below.");
    }
  };

  const copyText = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied(""), 2000);
    } catch {
      setCopied("");
    }
  };

  const payReference = reference || invoice.reference;
  const busy = phase === "sending" || phase === "waiting";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Pay platform invoice"
    >
      <div className="max-h-[94vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <p className="text-sm font-extrabold text-slate-900">Pay Ambua Nest Realty</p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {invoice.description || "Platform invoice"} · {invoice.reference}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              stopPolling();
              onClose();
            }}
            className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-extrabold uppercase tracking-wide text-emerald-800">
                  M-Pesa Buy Goods Till
                </p>
                <p className="mt-0.5 text-2xl font-black tracking-wide text-forest">{till}</p>
                <p className="text-[11px] text-slate-600">{tillOwner} · Ambua Nest Realty</p>
              </div>
              <div className="text-right">
                <p className="text-[10px] font-extrabold uppercase tracking-wide text-slate-500">
                  Amount due
                </p>
                <p className="mt-0.5 text-xl font-black text-slate-900">
                  {formatKES(invoice.amount)}
                </p>
                <button
                  type="button"
                  onClick={() => void copyText("till", till)}
                  className="mt-1 inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-white px-2 py-1 text-[10px] font-bold text-emerald-800"
                >
                  {copied === "till" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copied === "till" ? "Copied" : "Copy Till"}
                </button>
              </div>
            </div>
            <p className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-700">
              Payment reference:
              <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-900">
                {payReference}
              </code>
              <button
                type="button"
                onClick={() => void copyText("ref", payReference)}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-white px-2 py-1 text-[10px] font-bold text-emerald-800"
              >
                {copied === "ref" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copied === "ref" ? "Copied" : "Copy"}
              </button>
            </p>
          </div>

          {phase === "paid" ? (
            <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-center">
              <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
              <p className="mt-2 text-sm font-extrabold text-emerald-900">Payment confirmed</p>
              <p className="mt-1 text-[11px] leading-relaxed text-emerald-800">
                {mpesaCode && (
                  <>
                    M-Pesa receipt <strong>{mpesaCode}</strong>
                    {receiptNumber ? ` · Receipt ${receiptNumber}` : ""}. Your plan is activated
                    automatically.
                  </>
                )}
                {!mpesaCode && "Your invoice is marked PAID."}
              </p>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <a
                  href={`/print/platform-receipt/${encodeURIComponent(payReference)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-forest px-3 py-2 text-[11px] font-bold text-white"
                >
                  <Printer className="h-3.5 w-3.5" /> A4 receipt
                </a>
                <a
                  href={`/print/platform-receipt/${encodeURIComponent(payReference)}?thermal=1`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-[11px] font-bold text-emerald-800"
                >
                  <Printer className="h-3.5 w-3.5" /> 80mm receipt
                </a>
                <a
                  href={`/print/platform-receipt/${encodeURIComponent(payReference)}?thermal=58`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-[11px] font-bold text-emerald-800"
                >
                  <Printer className="h-3.5 w-3.5" /> 58mm receipt
                </a>
                <button
                  type="button"
                  onClick={() => {
                    stopPolling();
                    onClose();
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-[11px] font-bold text-slate-700"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <>
              {!stkConfigured && (
                <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
                  STK Push prompts are not available right now. Pay manually to Till{" "}
                  <strong>{till}</strong> using the reference above — the payment reconciles
                  automatically from the M-Pesa confirmation.
                </p>
              )}
              <div>
                <label className="flex items-center gap-1.5 text-[11px] font-extrabold text-slate-800">
                  <Phone className="h-3.5 w-3.5 text-forest" /> Phone to prompt (+254…)
                </label>
                <input
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="+254712345678"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-semibold focus:border-emerald-600 focus:outline-none"
                />
                <p className="mt-1 text-[10px] text-slate-400">
                  The payer enters their M-Pesa PIN on that handset.
                </p>
              </div>

              <button
                type="button"
                onClick={() => void sendStkPush()}
                disabled={busy}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-forest px-4 py-3 text-sm font-extrabold text-white transition hover:bg-forest-deep disabled:opacity-60"
              >
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Smartphone className="h-4 w-4" />
                )}
                {phase === "waiting"
                  ? "Waiting for PIN confirmation…"
                  : `Send STK Push for ${formatKES(invoice.amount)}`}
              </button>

              {(phase === "waiting" ||
                phase === "timeout" ||
                phase === "expired" ||
                phase === "failed" ||
                phase === "error" ||
                phase === "idle") && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <p className="text-[10.5px] leading-relaxed text-slate-600">
                    Already entered your PIN or paid at the Till? Check with M-Pesa now.
                  </p>
                  <button
                    type="button"
                    onClick={() => void requery()}
                    disabled={requerying || busy || !payReference}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-emerald-800 transition hover:bg-emerald-50 disabled:opacity-50"
                  >
                    {requerying ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    Check Status / Re-query
                  </button>
                </div>
              )}
              {checkNote && (
                <p className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-600">
                  {checkNote}
                </p>
              )}
              {phase === "waiting" && (
                <p className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-forest" />
                  Checking M-Pesa automatically — keep this window open. Closing it is safe; the
                  payment will still appear here when you reopen billing.
                </p>
              )}
              {phase === "expired" && (
                <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                  That prompt expired without confirmation. Send a fresh prompt, or pay manually
                  to the Till below.
                </p>
              )}
              {phase === "timeout" && (
                <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                  The STK prompt timed out. If you already paid, use{" "}
                  <strong>Check Status / Re-query</strong> above — it will confirm from M-Pesa.
                  Otherwise pay manually below and keep the M-Pesa message. Your paid receipts stay
                  available.
                </p>
              )}
              {(phase === "failed" || phase === "error") && error && (
                <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800">
                  {error}
                </p>
              )}

              <div className="rounded-2xl border border-slate-200 bg-white p-3">
                <p className="text-[11px] font-extrabold text-slate-900">
                  Or pay manually to the Till
                </p>
                <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-slate-600">
                  <li>Open M-Pesa → <strong>Lipa na M-Pesa</strong> → <strong>Buy Goods Till</strong>.</li>
                  <li>Enter Till <strong>{till}</strong> ({tillOwner}).</li>
                  <li>Enter amount <strong>{formatKES(invoice.amount)}</strong>.</li>
                  <li>
                    If asked for an account/reference, enter{" "}
                    <code className="rounded bg-slate-100 px-1 font-mono font-bold text-slate-900">
                      {payReference}
                    </code>
                    .
                  </li>
                  <li>Enter your PIN and keep the M-Pesa confirmation SMS.</li>
                </ol>
                <p className="mt-2 text-[10px] text-slate-400">
                  Manual Till payments reconcile automatically by exact reference and amount;
                  partial or overpaid payments are held for billing-desk review.
                  <br />
                  Ambua Nest Realty · +254 722 712 935 · eldorethousefinder.helpdesk@gmail.com
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
