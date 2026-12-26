"use client";

import React, { useState } from "react";
import { Ban, ShieldAlert } from "lucide-react";
import { api, card, errorText, Pill, quietButton } from "@/components/ui-kit";

export interface UnlockAuditRow {
  id: string;
  requestId: string;
  scoutId: string;
  scoutName?: string;
  method: string;
  listingCode: string;
  unlockedAt: string | Date;
}

export interface ScoutPenaltyRow {
  id: string;
  scoutId: string;
  scoutName?: string;
  strikeCount: number;
  unlocksSuspendedUntil: string | Date | null;
  lastReason: string;
  updatedAt: string | Date;
}

function fmt(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" });
}

export function AdminUnlockAuditTable({
  unlocks,
  penalties,
  onChanged,
}: {
  unlocks: UnlockAuditRow[];
  penalties: ScoutPenaltyRow[];
  onChanged: () => void | Promise<void>;
}) {
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");

  const applyPenalty = async (
    requestId: string,
    scoutId: string,
    options: { incrementStrike?: boolean; suspendDays?: number }
  ) => {
    const reason = prompt("Reason for penalty (recorded in audit log):") ?? "";
    setBusyId(scoutId);
    setError("");
    try {
      const body: Record<string, unknown> = {
        scoutId,
        reason,
        incrementStrike: Boolean(options.incrementStrike),
      };
      if (options.suspendDays && options.suspendDays > 0) {
        body.unlocksSuspendedUntil = new Date(
          Date.now() + options.suspendDays * 24 * 60 * 60 * 1000
        ).toISOString();
      }
      await api(`/api/admin/house-requests/${requestId}/penalties`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      await onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId("");
    }
  };

  const penaltyByScout = new Map(penalties.map((p) => [p.scoutId, p]));

  return (
    <div className="space-y-4">
      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          {error}
        </div>
      ) : null}

      <div className={`${card} overflow-x-auto p-4`}>
        <h3 className="mb-3 text-sm font-semibold text-slate-900">
          Phone Unlock Audit &amp; Scout Penalties
        </h3>
        {unlocks.length === 0 ? (
          <p className="text-xs text-slate-500">No phone unlocks recorded yet.</p>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Scout</th>
                <th className="py-2 pr-3">Method</th>
                <th className="py-2 pr-3">Listing Code</th>
                <th className="py-2 pr-3">Unlocked At</th>
                <th className="py-2 pr-3">Strikes</th>
                <th className="py-2 pr-3">Suspended Until</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {unlocks.map((row) => {
                const penalty = penaltyByScout.get(row.scoutId);
                return (
                  <tr key={row.id}>
                    <td className="py-2 pr-3 font-medium text-slate-800">
                      {row.scoutName || row.scoutId}
                    </td>
                    <td className="py-2 pr-3">
                      <Pill tone={row.method === "matching_listing" ? "emerald" : "amber"}>
                        {row.method}
                      </Pill>
                    </td>
                    <td className="py-2 pr-3 font-mono text-slate-600">
                      {row.listingCode || "—"}
                    </td>
                    <td className="py-2 pr-3 text-slate-600">{fmt(row.unlockedAt)}</td>
                    <td className="py-2 pr-3 font-semibold text-slate-800">
                      {penalty?.strikeCount ?? 0}
                    </td>
                    <td className="py-2 pr-3 text-slate-600">
                      {fmt(penalty?.unlocksSuspendedUntil)}
                    </td>
                    <td className="py-2">
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={busyId === row.scoutId}
                          onClick={() =>
                            void applyPenalty(row.requestId, row.scoutId, {
                              incrementStrike: true,
                            })
                          }
                          className={`${quietButton} inline-flex items-center gap-1 px-2 py-1 text-[11px]`}
                        >
                          <ShieldAlert className="h-3 w-3" /> +1 Strike
                        </button>
                        <button
                          type="button"
                          disabled={busyId === row.scoutId}
                          onClick={() =>
                            void applyPenalty(row.requestId, row.scoutId, {
                              suspendDays: 7,
                            })
                          }
                          className={`${quietButton} inline-flex items-center gap-1 px-2 py-1 text-[11px] text-rose-700`}
                        >
                          <Ban className="h-3 w-3" /> Suspend 7d
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
