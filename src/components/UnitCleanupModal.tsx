"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import type { TenantLedgerItem } from "@/lib/types";
import type { UnitCleanupPreview } from "@/lib/unit-registry";
import { formatKES, formatPeriodLabel, formatShortDate } from "@/lib/format";
import { isLiveUnitStatus, unitKey } from "@/lib/unit-key";
import { DialogError, LedgerDialog, ReasonField, readJson } from "./LedgerDialog";

/** Live records that share a plot and unit number, grouped per unit. */
export function findDuplicateUnits(tenants: TenantLedgerItem[]): TenantLedgerItem[][] {
  const groups = new Map<string, TenantLedgerItem[]>();
  for (const tenant of tenants) {
    if (!isLiveUnitStatus(tenant.status)) continue;
    const key = `${tenant.plotId}|${unitKey(tenant.unitNumber)}`;
    groups.set(key, [...(groups.get(key) ?? []), tenant]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

export function DuplicateUnitsBanner({
  groups,
  onClean,
}: {
  groups: TenantLedgerItem[][];
  onClean: (tenant: TenantLedgerItem) => void;
}) {
  if (groups.length === 0) return null;
  return (
    <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4">
      <p className="flex items-center gap-2 text-sm font-bold text-amber-950">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        Duplicate units ({groups.length})
      </p>
      <ul className="mt-2 divide-y divide-amber-200">
        {groups.map((group) => (
          <li key={group[0].id} className="py-2.5 text-xs text-amber-950">
            <p className="font-semibold">
              {group[0].plotName}, Unit {group[0].unitNumber}
            </p>
            <ul className="mt-1.5 space-y-1.5">
              {group.map((tenant) => (
                <li key={tenant.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {tenant.fullName} · {formatKES(tenant.monthlyRent)}/month · {tenant.status}
                  </span>
                  {tenant.status === "vacant" ? (
                    <button
                      type="button"
                      onClick={() => onClean(tenant)}
                      className="rounded-lg bg-amber-900 px-3 py-1.5 font-bold text-white hover:bg-amber-950"
                    >
                      Merge / Delete
                    </button>
                  ) : (
                    <span className="text-amber-800">Occupied, kept</span>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function UnitCleanupModal({
  unit,
  tenants,
  onClose,
  onDone,
}: {
  unit: TenantLedgerItem;
  tenants: TenantLedgerItem[];
  onClose: () => void;
  onDone: (message: string) => Promise<void>;
}) {
  const [preview, setPreview] = useState<UnitCleanupPreview | null>(null);
  /** paymentId → tenant id that receives it, or "void". */
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const json = await readJson<UnitCleanupPreview>(
          await fetch(`/api/tenants/${encodeURIComponent(unit.id)}/cleanup`, {
            cache: "no-store",
          }),
          "Could not load this unit."
        );
        if (live) setPreview(json);
      } catch (err) {
        if (live) setError(err instanceof Error ? err.message : "Could not load this unit.");
      }
    })();
    return () => {
      live = false;
    };
  }, [unit.id]);

  const duplicateIds = new Set(preview?.duplicates.map((row) => row.id));
  // The occupant of the same unit first, then everyone else on the plot.
  const receivers = tenants
    .filter((row) => row.plotId === unit.plotId && row.id !== unit.id && row.status !== "vacant")
    .sort((a, b) => Number(duplicateIds.has(b.id)) - Number(duplicateIds.has(a.id)));
  const undecided = preview?.payments.filter((row) => !choices[row.paymentId]).length ?? 0;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!preview) return;
    setError("");
    if (undecided > 0) return setError("Choose what happens to every payment first.");
    if (reason.trim().length < 5) return setError("Give a short reason for the audit trail.");
    setSaving(true);
    try {
      const result = await readJson<{ reassigned: number; voided: number }>(
        await fetch(`/api/tenants/${encodeURIComponent(unit.id)}/cleanup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reason: reason.trim(),
            payments: preview.payments.map((row) =>
              choices[row.paymentId] === "void"
                ? { paymentId: row.paymentId, action: "void" }
                : {
                    paymentId: row.paymentId,
                    action: "reassign",
                    toTenantId: choices[row.paymentId],
                  }
            ),
          }),
        }),
        "Could not remove the unit."
      );
      await onDone(
        `Deleted duplicate Unit ${unit.unitNumber}.` +
          (result.reassigned ? ` ${result.reassigned} payment(s) moved.` : "") +
          (result.voided ? ` ${result.voided} voided.` : "")
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the unit.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <LedgerDialog
      title={`Merge / delete Unit ${unit.unitNumber}`}
      subtitle={`${unit.plotName} · ${unit.fullName} · ${formatKES(unit.monthlyRent)}/month · ${unit.status}`}
      onClose={onClose}
    >
      {!preview && !error && (
        <p className="flex items-center gap-2 py-6 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Checking payments on this unit…
        </p>
      )}
      {!preview && <DialogError text={error} />}
      {preview?.blocker && <DialogError text={preview.blocker} />}
      {preview && !preview.blocker && (
        <form onSubmit={submit} className="space-y-4">
          {preview.duplicates.map((row) => (
            <p key={row.id} className="rounded-xl bg-emerald-50 px-3.5 py-3 text-xs text-emerald-950">
              Stays on file: <strong>{row.fullName}</strong>, Unit {row.unitNumber},{" "}
              {formatKES(row.monthlyRent)}/month ({row.status})
            </p>
          ))}
          {preview.payments.length === 0 ? (
            <p className="text-sm text-slate-700">
              This unit has no payments, so it can be deleted directly.
            </p>
          ) : (
            <div>
              <p className="text-sm text-slate-700">
                This unit still carries {preview.payments.length} payment
                {preview.payments.length === 1 ? "" : "s"}. Move each one to the tenant who paid, or
                void it.
              </p>
              <ul className="mt-3 space-y-2">
                {preview.payments.map((row) => (
                  <li key={row.paymentId} className="rounded-xl border border-slate-200 p-3 text-xs">
                    <p className="font-semibold text-slate-900">
                      <span className="font-numeric">{formatKES(row.amount)}</span>
                      {row.mpesaCode && ` · ${row.mpesaCode}`}
                    </p>
                    <p className="text-slate-500">
                      Paid {formatShortDate(row.paymentDate)} for{" "}
                      {formatPeriodLabel(row.billingPeriod)}
                    </p>
                    <select
                      value={choices[row.paymentId] ?? ""}
                      onChange={(event) =>
                        setChoices((prev) => ({ ...prev, [row.paymentId]: event.target.value }))
                      }
                      aria-label={`What to do with ${row.mpesaCode || formatKES(row.amount)}`}
                      className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-semibold text-slate-900"
                    >
                      <option value="">Choose…</option>
                      {receivers.map((tenant) => (
                        <option key={tenant.id} value={tenant.id}>
                          Move to {tenant.fullName}, Unit {tenant.unitNumber}
                          {tenant.status === "vacated" ? " (vacated)" : ""}
                        </option>
                      ))}
                      <option value="void">Void this payment</option>
                    </select>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ReasonField
            value={reason}
            onChange={setReason}
            placeholder="e.g. Unit A3 was added twice"
          />
          <DialogError text={error} />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || undecided > 0}
              className="inline-flex items-center gap-2 rounded-xl bg-red-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Delete unit
            </button>
          </div>
        </form>
      )}
    </LedgerDialog>
  );
}
