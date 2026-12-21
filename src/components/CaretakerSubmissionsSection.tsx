"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  RefreshCw,
  Send,
  Wrench,
  XCircle,
} from "lucide-react";
import { formatKES } from "@/lib/format";
import { PhotoLightbox } from "./MaintenancePhotos";
import {
  CHECKLIST_ITEMS,
  WORKFLOW_LABELS,
  type SubmissionKind,
  type WorkflowStage,
} from "@/lib/submission-meta";

interface SubmissionRow {
  id: string;
  source: "maintenance" | "mpesa" | "water" | "inspection" | "vacate" | "remittance";
  kind: SubmissionKind;
  workflow: WorkflowStage;
  title: string;
  detail: string;
  plotName: string;
  unitNumber: string;
  tenantName: string;
  createdAt: string;
  photos: string[];
  scope: string;
  category: string;
  amount: number;
  reference: string;
  adminNotes: string;
  estimate: number;
  submittedByName: string;
  priority: string;
  checklist: Record<string, "pass" | "attention" | "fail"> | null;
  deposit: { refund: number; deductions: number; note: string } | null;
  landlord: { decision: string; note: string; at: string; byName?: string } | null;
}

const FILTERS: { id: string; label: string }[] = [
  { id: "all", label: "All" },
  { id: "caretaker_submitted", label: "Needs admin review" },
  { id: "pending_landlord_approval", label: "With landlord" },
  { id: "closed", label: "Decided" },
];

/**
 * Admin review screen for structured caretaker submissions.
 *
 * Shows the full 3-stage chain (caretaker → admin → landlord) and lets the admin
 * release a row to the landlord, approve/reject it, set the move-out deposit
 * settlement, or apply the turnover (occupancy only).
 */
export function CaretakerSubmissionsSection({
  onToast,
}: {
  onToast: (type: "success" | "error" | "info", text: string) => void;
}) {
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [rows, setRows] = useState<SubmissionRow[]>([]);
  const [counts, setCounts] = useState({ total: 0, awaitingAdmin: 0, awaitingLandlord: 0, decided: 0 });
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [estimates, setEstimates] = useState<Record<string, string>>({});
  const [refunds, setRefunds] = useState<Record<string, string>>({});
  const [deductions, setDeductions] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/caretaker-submissions", { cache: "no-store" });
      const data = (await response.json().catch(() => null)) as
        | { submissions?: SubmissionRow[]; counts?: typeof counts; error?: string }
        | null;
      if (!response.ok) {
        setError(data?.error || "Could not load caretaker submissions.");
        return;
      }
      setRows(data?.submissions ?? []);
      if (data?.counts) setCounts(data.counts);
    } catch {
      setError("Network problem — could not load caretaker submissions.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of the agency's caretaker submissions
    void load();
  }, [load]);

  const act = async (
    row: SubmissionRow,
    action: "approve" | "reject" | "send_to_landlord" | "set_deposit" | "apply_turnover"
  ) => {
    setBusyId(row.id);
    try {
      const response = await fetch("/api/caretaker-submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: row.source,
          id: row.id,
          action,
          note: notes[row.id] ?? "",
          estimate: Number(estimates[row.id]) || 0,
          refund: Number(refunds[row.id]) || 0,
          deductions: Number(deductions[row.id]) || 0,
        }),
      });
      const data = (await response.json().catch(() => null)) as
        | { message?: string; error?: string }
        | null;
      if (!response.ok) {
        onToast("error", data?.error || "That action did not go through.");
        return;
      }
      onToast("success", data?.message || "Saved.");
      await load();
    } catch {
      onToast("error", "Network problem — try again.");
    } finally {
      setBusyId(null);
    }
  };

  const visible = rows.filter((row) => {
    if (filter === "all") return true;
    if (filter === "closed") {
      return ["approved", "rejected", "queried", "on_hold", "resolved"].includes(row.workflow);
    }
    return row.workflow === filter;
  });

  return (
    <div className="space-y-3">
      <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
              <ClipboardCheck className="h-4 w-4 text-emerald-700" />
              Caretaker submissions queue
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Repairs, M-Pesa pastes, meter readings, checklists and vacate intents filed from
              caretaker links — review here, then release to the landlord where approval is needed.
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

        <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            { label: "Total", value: counts.total, tone: "text-slate-900" },
            { label: "Needs review", value: counts.awaitingAdmin, tone: "text-sky-700" },
            { label: "With landlord", value: counts.awaitingLandlord, tone: "text-amber-700" },
            { label: "Decided", value: counts.decided, tone: "text-emerald-700" },
          ].map((stat) => (
            <div key={stat.label} className="rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5">
              <p className="text-[9px] font-bold uppercase tracking-wide text-slate-500">{stat.label}</p>
              <p className={`font-numeric text-sm font-black ${stat.tone}`}>{stat.value}</p>
            </div>
          ))}
        </div>

        <div className="mt-2.5 flex flex-wrap gap-1">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`rounded-lg px-2 py-1 text-[11px] font-bold ring-1 ${
                filter === item.id
                  ? "bg-[#064E3B] text-white ring-[#064E3B]"
                  : "bg-white text-slate-600 ring-slate-200 hover:bg-slate-50"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {error && (
          <p className="mt-2 flex items-start gap-1.5 rounded-xl bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-200">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
          </p>
        )}
      </div>

      {!loading && visible.length === 0 && (
        <p className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-[12px] text-slate-500 shadow-sm">
          No submissions in this filter yet.
        </p>
      )}

      <div className="space-y-2">
        {visible.map((row) => {
          const badge = WORKFLOW_LABELS[row.workflow] ?? WORKFLOW_LABELS.caretaker_submitted;
          const needsReview =
            row.workflow === "caretaker_submitted" || row.workflow === "tenant_submitted";
          const awaitingLandlord = row.workflow === "pending_landlord_approval";
          const canDecideRepair = row.source === "maintenance";
          const canSettleDeposit = row.source === "inspection";
          const canReleaseVacate = row.source === "vacate";
          return (
            <div key={`${row.source}-${row.kind}-${row.id}`} className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-1">
                <div>
                  <p className="flex items-center gap-1 text-[12px] font-extrabold text-slate-900">
                    <Wrench className="h-3.5 w-3.5 text-emerald-700" />
                    {row.title}
                  </p>
                  <p className="mt-0.5 text-[10px] text-slate-500">
                    {row.plotName || "Property"}
                    {row.unitNumber ? ` · Unit ${row.unitNumber}` : ""}
                    {row.tenantName ? ` · ${row.tenantName}` : ""}
                    {row.submittedByName ? ` · filed by ${row.submittedByName}` : ""}
                    {row.createdAt ? ` · ${new Date(row.createdAt).toLocaleString("en-KE")}` : ""}
                  </p>
                </div>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ${badge.className}`}>
                  {badge.label}
                </span>
              </div>

              {row.detail && <p className="mt-1 text-[11px] text-slate-700">{row.detail}</p>}

              <div className="mt-1 flex flex-wrap gap-2 text-[10px] font-semibold text-slate-600">
                {row.kind === "mpesa_paste" && (
                  <>
                    <span>Code: {row.reference}</span>
                    <span>Amount: {formatKES(row.amount)}</span>
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-900 ring-1 ring-amber-200">
                      Reconcile in M-Pesa Reconciliation
                    </span>
                  </>
                )}
                {row.category && <span>Category: {row.category}</span>}
                {row.scope && <span>Scope: {row.scope}</span>}
                {row.priority && <span>Priority: {row.priority}</span>}
                {row.estimate > 0 && <span>Estimate: {formatKES(row.estimate)}</span>}
                {row.deposit && (
                  <>
                    <span>Refund: {formatKES(row.deposit.refund)}</span>
                    <span>Deductions: {formatKES(row.deposit.deductions)}</span>
                  </>
                )}
              </div>

              {row.checklist && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {CHECKLIST_ITEMS.filter((item) => row.checklist?.[item.key]).map((item) => (
                    <span
                      key={item.key}
                      className={`rounded px-1.5 py-0.5 text-[9px] font-bold ring-1 ${
                        row.checklist?.[item.key] === "pass"
                          ? "bg-emerald-50 text-emerald-800 ring-emerald-200"
                          : row.checklist?.[item.key] === "attention"
                            ? "bg-amber-50 text-amber-900 ring-amber-200"
                            : "bg-rose-50 text-rose-800 ring-rose-200"
                      }`}
                    >
                      {item.label}: {row.checklist?.[item.key]}
                    </span>
                  ))}
                </div>
              )}

              {row.photos?.length > 0 && (
                <div className="mt-1 flex gap-1">
                  {row.photos.slice(0, 3).map((photo, index) => (
                    <button
                      key={index}
                      type="button"
                      onClick={() => setLightboxSrc(photo)}
                      className="h-16 w-16 overflow-hidden rounded border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      aria-label="View photo full-screen"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={photo} alt="Submission photo" className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
              )}

              {row.landlord && (
                <p className="mt-1 rounded bg-slate-50 px-1.5 py-1 text-[10px] font-semibold text-slate-600">
                  Landlord {row.landlord.decision}
                  {row.landlord.note ? ` — ${row.landlord.note}` : ""}
                </p>
              )}

              {row.source !== "mpesa" && (needsReview || awaitingLandlord) && (
                <div className="mt-2 space-y-1.5">
                  <div className="flex flex-wrap gap-1.5">
                    <input
                      className="min-w-[160px] flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] focus:border-emerald-600 focus:outline-none"
                      placeholder="Admin note (visible to the landlord)"
                      value={notes[row.id] ?? ""}
                      maxLength={300}
                      onChange={(event) => setNotes((prev) => ({ ...prev, [row.id]: event.target.value }))}
                    />
                    {canDecideRepair && (
                      <input
                        className="w-28 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] focus:border-emerald-600 focus:outline-none"
                        placeholder="Estimate"
                        inputMode="decimal"
                        value={estimates[row.id] ?? ""}
                        onChange={(event) => setEstimates((prev) => ({ ...prev, [row.id]: event.target.value }))}
                      />
                    )}
                  </div>

                  {canSettleDeposit && (
                    <div className="flex flex-wrap gap-1.5">
                      <input
                        className="w-28 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px]"
                        placeholder="Refund"
                        inputMode="decimal"
                        value={refunds[row.id] ?? ""}
                        onChange={(event) => setRefunds((prev) => ({ ...prev, [row.id]: event.target.value }))}
                      />
                      <input
                        className="w-28 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px]"
                        placeholder="Deductions"
                        inputMode="decimal"
                        value={deductions[row.id] ?? ""}
                        onChange={(event) => setDeductions((prev) => ({ ...prev, [row.id]: event.target.value }))}
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5">
                    {needsReview && (
                      <button
                        type="button"
                        disabled={busyId === row.id}
                        onClick={() => void act(row, "send_to_landlord")}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1.5 text-[11px] font-bold text-white shadow-sm hover:bg-amber-600 disabled:opacity-60"
                      >
                        {busyId === row.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                        Send to landlord
                      </button>
                    )}
                    {canSettleDeposit && (
                      <button
                        type="button"
                        disabled={busyId === row.id}
                        onClick={() => void act(row, "set_deposit")}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                      >
                        Save deposit &amp; release
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyId === row.id}
                      onClick={() => void act(row, "approve")}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#064E3B] px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-[#053c2e] disabled:opacity-60"
                    >
                      <CheckCircle2 className="h-3 w-3" /> Approve
                    </button>
                    <button
                      type="button"
                      disabled={busyId === row.id}
                      onClick={() => void act(row, "reject")}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-60"
                    >
                      <XCircle className="h-3 w-3" /> Reject
                    </button>
                    {row.kind === "turnover" && (
                      <button
                        type="button"
                        disabled={busyId === row.id}
                        onClick={() => void act(row, "apply_turnover")}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                      >
                        Mark unit vacant
                      </button>
                    )}
                    {canReleaseVacate && !needsReview && (
                      <span className="inline-flex items-center rounded-lg bg-slate-50 px-2 py-1.5 text-[10px] font-semibold text-slate-500">
                        Notice release handled by the notices tab
                      </span>
                    )}
                  </div>
                </div>
              )}

              {row.source === "mpesa" && row.workflow === "caretaker_submitted" && (
                <p className="mt-1.5 rounded bg-amber-50 px-1.5 py-1 text-[10px] font-semibold text-amber-900 ring-1 ring-amber-200">
                  This paste is waiting in M-Pesa Reconciliation. Approving it there is the only way
                  rent becomes Paid — commission is recalculated by that flow, never by this screen.
                </p>
              )}
            </div>
          );
        })}
      </div>

      <p className="text-[10px] text-slate-400">
        Admin-only actions kept off the portal: deleting payments, issuing formal eviction notices,
        editing rates or commission, and revoking links.
      </p>
      {lightboxSrc && (
        <PhotoLightbox
          src={lightboxSrc}
          alt="Submission photo"
          onClose={() => setLightboxSrc(null)}
        />
      )}
    </div>
  );
}
