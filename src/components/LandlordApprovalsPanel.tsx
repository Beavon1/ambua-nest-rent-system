"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Gavel,
  Loader2,
  RefreshCw,
  Wrench,
} from "lucide-react";
import { formatKES } from "@/lib/format";
import { WORKFLOW_LABELS, type SubmissionKind, type WorkflowStage } from "@/lib/submission-meta";

interface ApprovalRow {
  id: string;
  source: "maintenance" | "mpesa" | "water" | "inspection" | "vacate" | "remittance";
  kind: SubmissionKind;
  workflow: WorkflowStage;
  title: string;
  detail: string;
  unitNumber: string;
  tenantName: string;
  createdAt: string;
  photos: string[];
  category?: string;
  scope?: string;
  amount?: number;
  adminNotes?: string;
  estimate?: number;
  deposit?: { refund: number; deductions: number; note: string } | null;
  landlord?: { decision: string; note: string; at: string } | null;
}

const DECISIONS: Record<
  string,
  { id: "approved" | "queried" | "rejected" | "on_hold" | "confirmed" | "disputed"; label: string }[]
> = {
  repair: [
    { id: "approved", label: "Approve" },
    { id: "queried", label: "Query" },
    { id: "rejected", label: "Reject" },
  ],
  deposit_settlement: [
    { id: "approved", label: "Approve refund" },
    { id: "queried", label: "Query" },
  ],
  checklist: [
    { id: "approved", label: "Approve" },
    { id: "queried", label: "Query" },
  ],
  turnover: [
    { id: "approved", label: "Approve" },
    { id: "queried", label: "Query" },
  ],
  vacate_intent: [
    { id: "approved", label: "Authorise notice" },
    { id: "on_hold", label: "Hold" },
  ],
  statement_ack: [
    { id: "confirmed", label: "Confirm receipt" },
    { id: "disputed", label: "Flag discrepancy" },
  ],
};

const ICONS: Record<string, React.ReactNode> = {
  repair: <Wrench className="h-3.5 w-3.5 text-emerald-700" />,
  deposit_settlement: <ClipboardCheck className="h-3.5 w-3.5 text-emerald-700" />,
  checklist: <ClipboardCheck className="h-3.5 w-3.5 text-emerald-700" />,
  turnover: <ClipboardCheck className="h-3.5 w-3.5 text-emerald-700" />,
  vacate_intent: <Gavel className="h-3.5 w-3.5 text-emerald-700" />,
  statement_ack: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />,
};

/**
 * Landlord approval queue rendered inside the token portal.
 *
 * Scoped server-side to the link's own plots, and only rows the agency has
 * already released (`pending_landlord_approval`) can be decided.
 */
export function LandlordApprovalsPanel({ token }: { token: string }) {
  const [rows, setRows] = useState<ApprovalRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/portal/${encodeURIComponent(token)}/submissions`, {
        cache: "no-store",
      });
      const data = (await response.json().catch(() => null)) as
        | { approvals?: ApprovalRow[]; error?: string }
        | null;
      if (response.ok) setRows(data?.approvals ?? []);
      else setError(data?.error || "Could not load approvals.");
    } catch {
      setError("Network problem — could not load approvals.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of the landlord's approval queue
    void load();
  }, [load]);

  const decide = async (
    row: ApprovalRow,
    decision: "approved" | "queried" | "rejected" | "on_hold" | "confirmed" | "disputed"
  ) => {
    setBusyId(row.id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/portal/${encodeURIComponent(token)}/approvals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: row.source,
          id: row.id,
          decision,
          note: notes[row.id] ?? "",
        }),
      });
      const data = (await response.json().catch(() => null)) as
        | { message?: string; error?: string }
        | null;
      if (!response.ok) {
        setError(data?.error || "That decision did not go through.");
        return;
      }
      setNotice(data?.message || "Decision recorded.");
      setNotes((prev) => ({ ...prev, [row.id]: "" }));
      await load();
    } catch {
      setError("Network problem — try again.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
            <ClipboardCheck className="h-4 w-4 text-emerald-700" />
            Approvals waiting for you
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Repairs, deposit settlements, notices and statements released by the agency. Your
            decision is recorded with your link, name and time.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      {error && (
        <p className="mt-3 flex items-start gap-1.5 rounded-xl bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-200">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
        </p>
      )}
      {notice && (
        <p className="mt-3 flex items-start gap-1.5 rounded-xl bg-emerald-50 px-2.5 py-2 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-200">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {notice}
        </p>
      )}

      {!loading && rows.length === 0 && (
        <p className="mt-3 rounded-xl bg-slate-50 px-2.5 py-4 text-center text-[11px] text-slate-500">
          Nothing is waiting for your approval right now.
        </p>
      )}

      <div className="mt-3 space-y-2">
        {rows.map((row) => {
          const options = DECISIONS[row.kind] ?? DECISIONS.repair;
          const badge = WORKFLOW_LABELS[row.workflow] ?? WORKFLOW_LABELS.pending_landlord_approval;
          return (
            <div key={`${row.source}-${row.id}`} className="rounded-xl border border-amber-200 bg-amber-50/40 p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <p className="flex items-center gap-1 text-[11px] font-extrabold text-slate-900">
                  {ICONS[row.kind] ?? ICONS.repair}
                  {row.title}
                </p>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ${badge.className}`}>
                  {badge.label}
                </span>
              </div>
              <p className="mt-0.5 text-[10px] text-slate-500">
                {row.unitNumber ? `Unit ${row.unitNumber}` : "Property"}
                {row.tenantName ? ` · ${row.tenantName}` : ""}
                {row.category ? ` · ${row.category}` : ""}
                {row.scope ? ` · ${row.scope}` : ""}
                {row.createdAt ? ` · ${new Date(row.createdAt).toLocaleDateString("en-KE")}` : ""}
              </p>
              {row.detail && <p className="mt-1 text-[11px] text-slate-700">{row.detail}</p>}

              <div className="mt-1 flex flex-wrap gap-3 text-[10px] font-semibold text-slate-600">
                {typeof row.estimate === "number" && row.estimate > 0 && (
                  <span>Estimate: {formatKES(row.estimate)}</span>
                )}
                {row.deposit && (
                  <>
                    <span>Refund: {formatKES(row.deposit.refund)}</span>
                    <span>Deductions: {formatKES(row.deposit.deductions)}</span>
                  </>
                )}
                {typeof row.amount === "number" && row.amount > 0 && (
                  <span>Net: {formatKES(row.amount)}</span>
                )}
              </div>

              {row.adminNotes && (
                <p className="mt-1 rounded bg-white px-1.5 py-1 text-[10px] text-slate-600 ring-1 ring-slate-200">
                  Agency note: {row.adminNotes}
                </p>
              )}

              {row.photos?.length > 0 && (
                <div className="mt-1 flex gap-1">
                  {row.photos.slice(0, 3).map((photo, index) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={index}
                      src={photo}
                      alt="Submission photo"
                      className="h-14 w-14 rounded border border-slate-200 object-cover"
                    />
                  ))}
                </div>
              )}

              {row.landlord && (
                <p className="mt-1 text-[10px] font-semibold text-slate-500">
                  Last decision: {row.landlord.decision}
                  {row.landlord.note ? ` — ${row.landlord.note}` : ""}
                </p>
              )}

              <div className="mt-2 space-y-1.5">
                <input
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] text-slate-900 focus:border-emerald-600 focus:outline-none"
                  placeholder="Optional note to the agency"
                  value={notes[row.id] ?? ""}
                  maxLength={300}
                  onChange={(event) =>
                    setNotes((prev) => ({ ...prev, [row.id]: event.target.value }))
                  }
                />
                <div className="flex flex-wrap gap-1.5">
                  {options.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      disabled={busyId === row.id}
                      onClick={() => void decide(row, option.id)}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold shadow-sm transition disabled:opacity-60 ${
                        option.id === "approved" || option.id === "confirmed"
                          ? "bg-[#064E3B] text-white hover:bg-[#053c2e]"
                          : option.id === "rejected"
                            ? "bg-rose-600 text-white hover:bg-rose-700"
                            : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {busyId === row.id && <Loader2 className="h-3 w-3 animate-spin" />}
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
