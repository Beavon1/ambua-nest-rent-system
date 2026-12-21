"use client";

import React, { useState } from "react";
import { CheckCircle2, Flag, Loader2 } from "lucide-react";
import { formatDateTimeKE, formatKES, formatShortDate } from "@/lib/format";

export interface VerifiablePayment {
  id: string;
  tenantName: string;
  unitNumber: string;
  amount: number;
  paymentDate: string;
  billingPeriod: string;
  paymentMethod: string;
  mpesaCode: string;
  transactionTime?: string;
  transactionAt?: string;
  payerName?: string;
  approvalStage?: string;
  approvalStatus?: string;
  approvedAt?: string;
  approvedByName?: string;
  verificationCode?: string;
}

interface Props {
  token: string;
  payments: VerifiablePayment[];
  onChanged: () => Promise<void> | void;
}

/** Local view of a payment after the landlord acts, so the badge updates at once. */
interface Override {
  approvalStage: string;
  approvalStatus: string;
  approvedAt: string;
  approvedByName: string;
  verificationCode?: string;
}

type Tone = "verified" | "awaiting" | "earlier" | "flagged" | "voided";

function statusOf(p: VerifiablePayment): { tone: Tone; label: string } {
  if (p.approvalStatus === "rejected") return { tone: "flagged", label: "Flagged" };
  if (p.approvalStage === "voided") return { tone: "voided", label: "Voided" };
  if (p.approvalStage === "final_approved") return { tone: "verified", label: "Verified" };
  if (p.approvalStage === "agency_reviewed") return { tone: "awaiting", label: "Awaiting your approval" };
  return { tone: "earlier", label: "Agency review pending" };
}

const TONE_CLASS: Record<Tone, string> = {
  verified: "bg-emerald-100 text-emerald-900 ring-emerald-300",
  awaiting: "bg-amber-100 text-amber-900 ring-amber-300",
  earlier: "bg-slate-100 text-slate-700 ring-slate-300",
  flagged: "bg-rose-100 text-rose-900 ring-rose-300",
  voided: "bg-slate-200 text-slate-600 ring-slate-400",
};

/**
 * M-Pesa receipts for one plot in the landlord portal. Payments waiting on the
 * landlord show "Approve / Confirm Code" and "Flag / Reject" (with a reason).
 */
export function PaymentVerificationList({ token, payments, onChanged }: Props) {
  const [overrides, setOverrides] = useState<Record<string, Override>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [rowError, setRowError] = useState<Record<string, string>>({});

  const effective = (p: VerifiablePayment): VerifiablePayment => {
    const o = overrides[p.id];
    return o ? { ...p, ...o } : p;
  };

  const pendingCount = payments.filter(
    (p) => effective(p).approvalStage === "agency_reviewed" && effective(p).approvalStatus !== "rejected"
  ).length;

  const act = async (p: VerifiablePayment, decision: "confirmed" | "rejected", note = "") => {
    setBusyId(p.id);
    setRowError((prev) => ({ ...prev, [p.id]: "" }));
    try {
      const res = await fetch(`/api/portal/${encodeURIComponent(token)}/approvals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "payment", id: p.id, decision, note }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        workflow?: string;
        verificationCode?: string;
        approvedAt?: string;
        approvedByName?: string;
      };
      if (!res.ok) {
        setRowError((prev) => ({ ...prev, [p.id]: data.error || "Could not save your decision." }));
        return;
      }
      const isConfirm = decision === "confirmed";
      setOverrides((prev) => ({
        ...prev,
        [p.id]: {
          approvalStage: isConfirm ? "final_approved" : "under_review",
          approvalStatus: isConfirm ? "approved" : "rejected",
          approvedAt: isConfirm ? data.approvedAt || new Date().toISOString() : "",
          approvedByName: isConfirm ? data.approvedByName || "Landlord" : "",
          verificationCode: data.verificationCode || prev[p.id]?.verificationCode,
        },
      }));
      setRejectingId(null);
      setReason("");
      await onChanged();
    } catch {
      setRowError((prev) => ({ ...prev, [p.id]: "Network problem — please try again." }));
    } finally {
      setBusyId(null);
    }
  };

  if (payments.length === 0) return null;

  return (
    <details
      open={pendingCount > 0}
      className="mt-2 rounded-lg border border-slate-100 bg-slate-50/60 p-2"
    >
      <summary className="cursor-pointer text-[10.5px] font-bold text-slate-600">
        M-Pesa receipts ({payments.length})
        {pendingCount > 0 && (
          <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] text-amber-900">
            {pendingCount} awaiting your approval
          </span>
        )}
      </summary>

      <ul className="mt-2 space-y-2">
        {payments.map((raw) => {
          const p = effective(raw);
          const status = statusOf(p);
          const awaiting = p.approvalStage === "agency_reviewed" && p.approvalStatus !== "rejected";
          const busy = busyId === p.id;
          const when = p.transactionAt
            ? formatDateTimeKE(p.transactionAt)
            : `${formatShortDate(p.paymentDate)}${p.transactionTime ? ` · ${p.transactionTime}` : ""}`;

          return (
            <li key={p.id} className="rounded-lg border border-slate-200 bg-white p-2.5 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {p.mpesaCode ? (
                    <span className="font-mono rounded-md bg-slate-900 px-2 py-0.5 text-[11px] font-bold tracking-wider text-white">
                      {p.mpesaCode}
                    </span>
                  ) : (
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-500">
                      No M-Pesa code
                    </span>
                  )}
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase ring-1 ${TONE_CLASS[status.tone]}`}
                  >
                    {status.tone === "verified" && <CheckCircle2 className="mr-1 inline h-3 w-3" />}
                    {status.label}
                  </span>
                </div>
                <span className="font-numeric font-bold text-emerald-700">{formatKES(p.amount)}</span>
              </div>

              <p className="mt-1 text-slate-600">
                <span className="font-numeric font-semibold text-slate-800">{when}</span>
                {" · "}
                {p.unitNumber} · {p.tenantName}
                {p.payerName ? ` · paid by ${p.payerName}` : ""}
              </p>

              {p.approvalStage === "final_approved" && p.approvedByName && (
                <p className="mt-0.5 text-[10px] text-emerald-800">
                  Verified by {p.approvedByName}
                  {p.approvedAt ? ` · ${formatDateTimeKE(p.approvedAt)}` : ""}
                  {p.verificationCode ? ` · Code ${p.verificationCode}` : ""}
                </p>
              )}

              {awaiting && (
                <div className="mt-2">
                  {rejectingId === p.id ? (
                    <div className="space-y-1.5">
                      <input
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="Reason for flagging (required)"
                        className="w-full rounded-md border border-rose-200 px-2 py-1.5 text-[11px] focus:outline-none"
                      />
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={busy || reason.trim().length < 3}
                          onClick={() => void act(raw, "rejected", reason.trim())}
                          className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-60"
                        >
                          {busy && <Loader2 className="h-3 w-3 animate-spin" />}
                          Send flag
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRejectingId(null);
                            setReason("");
                          }}
                          className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-600"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void act(raw, "confirmed")}
                        className="inline-flex items-center gap-1 rounded-md bg-[#064E3B] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#053c2e] disabled:opacity-60"
                      >
                        {busy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3 w-3" />
                        )}
                        Approve / Confirm Code
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setRejectingId(p.id);
                          setReason("");
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                      >
                        <Flag className="h-3 w-3" />
                        Flag / Reject
                      </button>
                    </div>
                  )}
                </div>
              )}

              {rowError[p.id] && (
                <p className="mt-1.5 text-[10.5px] font-semibold text-rose-700">{rowError[p.id]}</p>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
