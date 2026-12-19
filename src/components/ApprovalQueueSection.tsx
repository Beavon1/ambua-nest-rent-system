"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Loader2,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import type { PendingApprovalItem } from "@/lib/types";

interface ApprovalQueueSectionProps {
  /** Queue + counter from the workspace payload (server-rendered first paint). */
  initialApprovals: PendingApprovalItem[];
  canApprove: boolean;
  staffRoleLabel: string;
  onToast: (type: "success" | "error" | "info", message: string) => void;
  /** Called after a decision so the dashboard can refresh balances. */
  onDecided?: () => void;
}

const STATUS_TABS = [
  { id: "pending_approval", label: "Awaiting approval" },
  { id: "approved", label: "Approved" },
  { id: "rejected", label: "Rejected" },
] as const;

type StatusTab = (typeof STATUS_TABS)[number]["id"];

function money(value: unknown): string {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "";
  return `KES ${n.toLocaleString("en-KE")}`;
}

/** Renders the stored payload as readable key/value rows. */
function payloadRows(item: PendingApprovalItem): Array<[string, string]> {
  const payload = item.payload ?? {};
  const rows: Array<[string, string]> = [];
  const label = (key: string) =>
    key
      .replace(/([A-Z])/g, " $1")
      .replace(/^./, (c) => c.toUpperCase())
      .trim();

  for (const [key, value] of Object.entries(payload)) {
    if (value === null || value === undefined || value === "") continue;
    if (typeof value === "boolean") {
      rows.push([label(key), value ? "Yes" : "No"]);
      continue;
    }
    if (typeof value === "number") {
      rows.push([
        label(key),
        key.toLowerCase().includes("rent") ||
        key.toLowerCase().includes("amount") ||
        key.toLowerCase().includes("deposit") ||
        key.toLowerCase().includes("arrears")
          ? money(value)
          : String(value),
      ]);
      continue;
    }
    if (typeof value === "object") continue;
    rows.push([label(key), String(value)]);
  }
  return rows;
}

export function ApprovalQueueSection({
  initialApprovals,
  canApprove,
  staffRoleLabel,
  onToast,
  onDecided,
}: ApprovalQueueSectionProps) {
  const [items, setItems] = useState<PendingApprovalItem[]>(initialApprovals);
  const [status, setStatus] = useState<StatusTab>("pending_approval");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string>("");
  const [expanded, setExpanded] = useState<string>("");
  const [note, setNote] = useState<Record<string, string>>({});

  const load = useCallback(
    async (nextStatus: StatusTab) => {
      setLoading(true);
      try {
        const response = await fetch(`/api/approvals?status=${nextStatus}`, {
          cache: "no-store",
        });
        if (!response.ok) throw new Error("failed");
        const data = (await response.json()) as { approvals: PendingApprovalItem[] };
        setItems(data.approvals ?? []);
      } catch {
        onToast("error", "Could not load the approval queue.");
      } finally {
        setLoading(false);
      }
    },
    [onToast]
  );

  useEffect(() => {
    // The first paint already has the server-rendered pending queue; other
    // tabs are fetched when selected. Deferred a tick so the fetch never
    // triggers a synchronous setState inside the effect body.
    const timer = setTimeout(() => {
      if (status === "pending_approval" && initialApprovals.length) return;
      void load(status);
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const pendingCount = useMemo(
    () => items.filter((item) => item.status === "pending_approval").length,
    [items]
  );

  const decide = async (item: PendingApprovalItem, action: "approve" | "reject") => {
    setBusyId(item.id);
    try {
      const response = await fetch(`/api/approvals/${item.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, note: note[item.id] ?? "" }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
      };
      if (!response.ok || !data.ok) {
        onToast("error", data.error || "The decision could not be saved.");
        return;
      }
      onToast("success", data.message || (action === "approve" ? "Approved." : "Rejected."));
      setItems((prev) =>
        prev.map((row) =>
          row.id === item.id
            ? {
                ...row,
                status: action === "approve" ? "approved" : "rejected",
                reviewNote: note[item.id] ?? "",
              }
            : row
        )
      );
      setExpanded("");
      onDecided?.();
      if (status === "pending_approval") void load(status);
    } catch {
      onToast("error", "Network error while saving the decision.");
    } finally {
      setBusyId("");
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
            <ClipboardCheck className="h-4.5 w-4.5" />
          </span>
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">
              CEO Approval Queue
              {pendingCount > 0 && (
                <span className="ml-2 rounded-full bg-amber-500 px-2 py-0.5 text-[10px] font-black text-white">
                  {pendingCount}
                </span>
              )}
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Maker-Checker: every field-agent submission lands here before it touches the live
              ledger. Signed in as {staffRoleLabel}.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void load(status)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setStatus(tab.id)}
            className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition ${
              status === tab.id
                ? "bg-[#064E3B] text-white"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {!canApprove && (
        <p className="mt-3 flex items-start gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
          Only the agency owner (CEO) can approve or reject submissions. You can follow their
          progress here.
        </p>
      )}

      {loading && items.length === 0 ? (
        <div className="mt-4 flex items-center gap-2 text-[11px] text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading submissions…
        </div>
      ) : items.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-6 text-center text-[11px] text-slate-500">
          <CheckCircle2 className="mx-auto mb-1.5 h-5 w-5 text-emerald-500" />
          Nothing {status === "pending_approval" ? "waiting for approval" : status} right now.
        </div>
      ) : (
        <ul className="mt-3 space-y-2">
          {items.map((item) => {
            const isOpen = expanded === item.id;
            const isBusy = busyId === item.id;
            return (
              <li
                key={item.id}
                className="rounded-xl border border-slate-200 bg-white p-3 shadow-xs"
              >
                <button
                  type="button"
                  onClick={() => setExpanded(isOpen ? "" : item.id)}
                  className="flex w-full items-start justify-between gap-3 text-left"
                >
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-1.5 text-[11px] font-black text-slate-900">
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[9.5px] uppercase tracking-wide text-emerald-800">
                        {item.kindLabel}
                      </span>
                      {item.plotName && (
                        <span className="text-slate-500">{item.plotName}</span>
                      )}
                      {item.tenantName && (
                        <span className="text-slate-400">· {item.tenantName}</span>
                      )}
                    </p>
                    <p className="mt-1 break-words text-[12px] font-semibold text-slate-700">
                      {item.summary}
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[10px] text-slate-500">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {new Date(item.createdAt).toLocaleString("en-KE", {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </span>
                      <span>· {item.makerCheckerLine}</span>
                      {item.status !== "pending_approval" && (
                        <span
                          className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${
                            item.status === "approved"
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-rose-100 text-rose-800"
                          }`}
                        >
                          {item.status.replace("_", " ")}
                        </span>
                      )}
                    </p>
                    {item.status !== "pending_approval" && item.reviewNote && (
                      <p className="mt-1 text-[10.5px] italic text-slate-500">
                        Note: {item.reviewNote}
                      </p>
                    )}
                  </div>
                  <ChevronDown
                    className={`mt-1 h-4 w-4 shrink-0 text-slate-400 transition ${
                      isOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {isOpen && (
                  <div className="mt-3 border-t border-slate-100 pt-3">
                    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-2">
                      {payloadRows(item).map(([key, value]) => (
                        <div key={key} className="flex justify-between gap-3">
                          <dt className="text-slate-500">{key}</dt>
                          <dd className="max-w-[60%] truncate text-right font-semibold text-slate-800">
                            {value}
                          </dd>
                        </div>
                      ))}
                    </dl>

                    {item.status === "pending_approval" && canApprove && (
                      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-start">
                        <input
                          value={note[item.id] ?? ""}
                          onChange={(event) =>
                            setNote((prev) => ({ ...prev, [item.id]: event.target.value }))
                          }
                          placeholder="Optional note for the field agent (kept on the audit trail)"
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-[11px] text-slate-800 focus:border-emerald-600 focus:outline-none"
                        />
                        <div className="flex shrink-0 gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void decide(item, "approve")}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-3 py-2 text-[11px] font-bold text-white hover:bg-[#047857] disabled:opacity-60"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            )}
                            Approve &amp; commit
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void decide(item, "reject")}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 px-3 py-2 text-[11px] font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Reject
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default ApprovalQueueSection;
