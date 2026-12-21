"use client";

import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Loader2,
  Upload,
  XCircle,
} from "lucide-react";
import { formatKES } from "@/lib/format";

/**
 * "Paste Bulk Bank / M-Pesa SMS" — the landlord portal's mixed-account import.
 *
 * The landlord pastes a whole wall of bank / M-Pesa SMS messages; the server
 * parses, deduplicates and matches them against the landlord's own tenants.
 * Every row lands in the preview table with one of three review states:
 *
 *   Matched Tenant            — checked by default, plot & unit auto-selected
 *   Needs Unit Selection      — unchecked, choose plot & unit to confirm
 *   Ignore — Shop / Non-Rent  — unchecked so shop inflows are skipped unless
 *                               a unit is assigned manually
 *   Already Imported          — the transaction code exists in the database
 *
 * Nothing is written until "Import Selected Rent Payments" is pressed.
 */

type SmsState = "matched" | "needs_unit" | "shop" | "already_imported";

interface RosterEntry {
  tenantId: string;
  unitNumber: string;
  fullName: string;
  status: string;
}

interface PlotOption {
  plotId: string;
  name: string;
  roster: RosterEntry[];
}

interface SmsRow {
  key: string;
  rawLine: string;
  code: string;
  amount: number;
  paymentDate: string;
  senderName: string;
  rail: string;
  state: SmsState;
  reason: string;
  suggestedPlotId: string;
  suggestedTenantId: string;
  /** Client review state. */
  checked: boolean;
  plotId: string;
  tenantId: string;
}

interface SummaryCounts {
  matched: number;
  needs_unit: number;
  shop: number;
  already_imported: number;
}

interface LandlordBulkImportCardProps {
  token: string;
  plots: PlotOption[];
  onImported: () => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

const STATE_LABEL: Record<SmsState, string> = {
  matched: "Matched Tenant",
  needs_unit: "Needs Unit Selection",
  shop: "Ignore — Shop / Non-Rent",
  already_imported: "Already Imported",
};

const STATE_STYLE: Record<SmsState, string> = {
  matched: "bg-emerald-100 text-emerald-800",
  needs_unit: "bg-amber-100 text-amber-900",
  shop: "bg-slate-200 text-slate-700",
  already_imported: "bg-rose-50 text-rose-700",
};

export function LandlordBulkImportCard({
  token,
  plots,
  onImported,
  onToast,
}: LandlordBulkImportCardProps) {
  const [open, setOpen] = useState(true);
  const [raw, setRaw] = useState("");
  const [rows, setRows] = useState<SmsRow[]>([]);
  const [summary, setSummary] = useState<SummaryCounts | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const rosterFor = (plotId: string): RosterEntry[] =>
    plots.find((plot) => plot.plotId === plotId)?.roster.filter(
      (entry) => entry.status === "active"
    ) ?? [];

  const importable = useMemo(
    () =>
      rows.filter(
        (row) =>
          row.checked &&
          Boolean(row.tenantId) &&
          row.amount > 0 &&
          row.state !== "already_imported"
      ),
    [rows]
  );
  const importTotal = importable.reduce((sum, row) => sum + row.amount, 0);

  const parse = async () => {
    if (!raw.trim()) {
      setError("Paste at least one SMS message first.");
      return;
    }
    setBusy("parse");
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/portal/${encodeURIComponent(token)}/bulk-import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "parse", raw }),
      });
      const data = (await res.json().catch(() => null)) as {
        rows?: Array<Omit<SmsRow, "checked" | "plotId" | "tenantId">>;
        summary?: SummaryCounts;
        message?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data?.error || "Failed to parse the pasted messages");
      setRows(
        (data.rows ?? []).map((row) => ({
          ...row,
          checked: row.state === "matched" && row.amount > 0,
          plotId: row.suggestedPlotId,
          tenantId: row.suggestedTenantId,
        }))
      );
      setSummary(data.summary ?? null);
      setNotice(data.message ?? "Messages parsed.");
      setRaw("");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to parse the pasted messages";
      setError(message);
      onToast("error", message);
    } finally {
      setBusy("");
    }
  };

  const setRowState = (key: string, patch: Partial<SmsRow>) => {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const importSelected = async () => {
    if (!importable.length) {
      setError("Tick at least one row with a unit first.");
      return;
    }
    setBusy("import");
    setError(null);
    try {
      const res = await fetch(`/api/portal/${encodeURIComponent(token)}/bulk-import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import",
          rows: importable.map((row) => ({
            code: row.code,
            amount: row.amount,
            paymentDate: row.paymentDate,
            senderName: row.senderName,
            rail: row.rail,
            plotId: row.plotId,
            tenantId: row.tenantId,
            rawLine: row.rawLine,
          })),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        imported?: number;
        importedAmount?: number;
        message?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data?.error || "Failed to import the selected rows");
      onToast(
        "success",
        data.message ||
          `Imported ${data.imported ?? 0} rent payment(s).`
      );
      setRows([]);
      setSummary(null);
      setNotice(null);
      await onImported();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to import the selected rows";
      setError(message);
      onToast("error", message);
    } finally {
      setBusy("");
    }
  };

  const clearAll = () => {
    setRaw("");
    setRows([]);
    setSummary(null);
    setError(null);
    setNotice(null);
  };

  const unitDisabled = (row: SmsRow) =>
    row.state === "already_imported" || !row.plotId;

  const checkboxDisabled = (row: SmsRow) =>
    row.state === "already_imported" ||
    row.amount <= 0 ||
    (row.state !== "matched" && !row.tenantId);

  return (
    <section
      aria-label="Paste Bulk Bank / M-Pesa SMS"
      className="rounded-2xl border border-slate-200 bg-white shadow-sm"
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 p-3.5 text-left sm:p-4"
      >
        <span className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
            <ClipboardList className="h-4 w-4 text-[#064E3B]" aria-hidden="true" />
            Paste Bulk Bank / M-Pesa SMS
          </span>
          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-700">
            Mixed account
          </span>
        </span>
        {open ? (
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
        )}
      </button>

      {open && (
        <div className="space-y-3 border-t border-slate-100 p-3.5 sm:p-4">
          <p className="text-[11px] leading-relaxed text-slate-600">
            For bank accounts that mix shop customer payments with rent across your
            plots (e.g. HFCB). Paste the SMS messages, one per line — each one is
            parsed, deduplicated against codes already in the system, and matched
            against your active tenants before anything is recorded.
          </p>

          <textarea
            value={raw}
            onChange={(event) => setRaw(event.target.value)}
            rows={6}
            placeholder={
              "TD49K8M2PQ Confirmed. Ksh15,000.00 received from GRACE WANJIKU 0712345678 on 3/12/26 Account HFCB-04\nEquity Bank: Confirmed. KES 8,500.00 credited to A/C 0140... Ref EQB904821 from NJOKU STORES on 03/12/2026"
            }
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-[11px] text-slate-800 outline-none focus:border-[#064E3B] focus:ring-2 focus:ring-emerald-100"
          />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void parse()}
              disabled={busy === "parse"}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-3.5 py-2 text-[11px] font-bold text-white hover:bg-[#047857] disabled:opacity-60"
            >
              {busy === "parse" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Parse &amp; Match Messages
            </button>
            {(rows.length > 0 || raw) && (
              <button
                type="button"
                onClick={clearAll}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-[11px] font-bold text-slate-600 hover:bg-slate-50"
              >
                <XCircle className="h-3.5 w-3.5" aria-hidden="true" /> Clear
              </button>
            )}
          </div>

          {error && (
            <p className="flex items-start gap-1.5 rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-800">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {error}
            </p>
          )}
          {notice && (
            <p className="flex items-start gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-2 text-[11px] font-semibold text-emerald-800">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {notice}
            </p>
          )}

          {summary && (
            <div className="flex flex-wrap gap-1.5 text-[10px] font-bold uppercase">
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-800">
                {summary.matched} matched
              </span>
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-900">
                {summary.needs_unit} need unit
              </span>
              <span className="rounded-full bg-slate-200 px-2 py-0.5 text-slate-700">
                {summary.shop} shop / non-rent
              </span>
              <span className="rounded-full bg-rose-50 px-2 py-0.5 text-rose-700">
                {summary.already_imported} already imported
              </span>
            </div>
          )}

          {rows.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full min-w-[46rem] text-left text-[11px]">
                <thead className="bg-slate-50 text-[9.5px] font-bold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-2 py-2">
                      <span className="sr-only">Select</span>
                    </th>
                    <th className="px-2 py-2">State</th>
                    <th className="px-2 py-2">Message</th>
                    <th className="px-2 py-2">Property</th>
                    <th className="px-2 py-2">Unit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((row) => {
                    const units = rosterFor(row.plotId);
                    return (
                      <tr
                        key={row.key}
                        className={`align-top ${
                          row.state === "already_imported" ? "opacity-60" : ""
                        }`}
                      >
                        <td className="px-2 py-2.5">
                          <input
                            type="checkbox"
                            aria-label={`Select ${row.code || row.rawLine.slice(0, 20)}`}
                            checked={row.checked}
                            disabled={checkboxDisabled(row)}
                            title={
                              checkboxDisabled(row)
                                ? row.amount <= 0
                                  ? "No amount detected — cannot be imported"
                                  : row.state === "already_imported"
                                    ? "Already imported"
                                    : "Choose a unit first"
                                : undefined
                            }
                            onChange={(event) =>
                              setRowState(row.key, { checked: event.target.checked })
                            }
                            className="h-4 w-4 rounded border-slate-300 text-[#064E3B] focus:ring-[#064E3B] disabled:cursor-not-allowed"
                          />
                        </td>
                        <td className="px-2 py-2.5">
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 text-[9.5px] font-bold ${STATE_STYLE[row.state]}`}
                          >
                            {STATE_LABEL[row.state]}
                          </span>
                          {row.reason && (
                            <p className="mt-1 max-w-[14rem] text-[9.5px] leading-snug text-slate-500">
                              {row.reason}
                            </p>
                          )}
                        </td>
                        <td className="px-2 py-2.5">
                          <p className="font-mono text-[10.5px] font-bold text-slate-800">
                            {row.code || "no code"}
                          </p>
                          <p className="font-numeric text-[11px] font-bold text-slate-900">
                            {formatKES(row.amount)}
                            {row.paymentDate ? (
                              <span className="ml-1.5 font-normal text-slate-500">
                                {row.paymentDate}
                              </span>
                            ) : null}
                          </p>
                          {row.senderName && (
                            <p className="text-[10px] text-slate-600">from {row.senderName}</p>
                          )}
                          <p
                            className="mt-0.5 max-w-[18rem] truncate text-[9.5px] text-slate-400"
                            title={row.rawLine}
                          >
                            {row.rawLine}
                          </p>
                        </td>
                        <td className="px-2 py-2.5">
                          {row.state === "already_imported" ? (
                            <span className="text-[10px] text-slate-400">—</span>
                          ) : (
                            <select
                              aria-label="Property"
                              value={row.plotId}
                              onChange={(event) => {
                                const plotId = event.target.value;
                                const stillValid = rosterFor(plotId).some(
                                  (entry) => entry.tenantId === row.tenantId
                                );
                                setRowState(row.key, {
                                  plotId,
                                  tenantId: stillValid ? row.tenantId : "",
                                });
                              }}
                              className="w-full max-w-[11rem] rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[10.5px] font-semibold text-slate-800 outline-none focus:border-[#064E3B]"
                            >
                              <option value="">Choose property…</option>
                              {plots.map((plot) => (
                                <option key={plot.plotId} value={plot.plotId}>
                                  {plot.name}
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td className="px-2 py-2.5">
                          {row.state === "already_imported" ? (
                            <span className="text-[10px] text-slate-400">—</span>
                          ) : (
                            <select
                              aria-label="Unit"
                              value={row.tenantId}
                              disabled={unitDisabled(row)}
                              onChange={(event) =>
                                setRowState(row.key, { tenantId: event.target.value })
                              }
                              className="w-full max-w-[13rem] rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[10.5px] font-semibold text-slate-800 outline-none focus:border-[#064E3B] disabled:bg-slate-50 disabled:text-slate-400"
                            >
                              <option value="">
                                {row.plotId ? "Choose unit…" : "Choose property first"}
                              </option>
                              {units.map((entry) => (
                                <option key={entry.tenantId} value={entry.tenantId}>
                                  Unit {entry.unitNumber} — {entry.fullName}
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {rows.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[10.5px] font-semibold text-slate-500">
                {importable.length} selected
                {importable.length > 0 ? ` · ${formatKES(importTotal)}` : ""} — shop /
                non-rent rows stay skipped unless you assign a unit.
              </p>
              <button
                type="button"
                onClick={() => void importSelected()}
                disabled={busy === "import" || importable.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy === "import" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Import Selected Rent Payments
                {importable.length > 0 ? ` (${importable.length})` : ""}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
