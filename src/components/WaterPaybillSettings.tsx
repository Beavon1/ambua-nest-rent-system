"use client";

import React, { useCallback, useState } from "react";
import {
  Check,
  CreditCard,
  Droplets,
  Loader2,
  Pencil,
  Save,
  Settings2,
  X,
} from "lucide-react";

export interface WaterPaybillPlot {
  id: string;
  name: string;
  waterPaybillBusinessNo: string;
  waterPaybillAccountNo: string;
}

interface ToastFn {
  (type: "success" | "error" | "info", message: string): void;
}

const FALLBACK_AGENCY_PAYBILL = "522533";

/** Saves the water Paybill settings through the property (plot) endpoint. */
async function saveWaterPaybill(
  plotId: string,
  payload: { waterPaybillBusinessNo: string; waterPaybillAccountNo: string }
): Promise<{ ok: boolean; error?: string; plot?: WaterPaybillPlot }> {
  const response = await fetch(`/api/properties/${encodeURIComponent(plotId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
    plot?: WaterPaybillPlot;
  };
  if (!response.ok) {
    return { ok: false, error: data.error || "Could not save the water Paybill." };
  }
  return { ok: true, plot: data.plot };
}

/* ------------------------------------------------------------------------- */
/* Inline editor                                                              */
/* ------------------------------------------------------------------------- */

export function WaterPaybillEditor({
  plot,
  agencyPaybillNumber,
  onSaved,
  onToast,
  compact = false,
  readOnly = false,
}: {
  plot: WaterPaybillPlot;
  agencyPaybillNumber?: string;
  onSaved?: (plot: WaterPaybillPlot) => void | Promise<void>;
  onToast: ToastFn;
  compact?: boolean;
  /** Only the agency admin may change the Paybill (enforced by the API). */
  readOnly?: boolean;
}) {
  const [businessNo, setBusinessNo] = useState(plot.waterPaybillBusinessNo || "");
  const [accountNo, setAccountNo] = useState(plot.waterPaybillAccountNo || "");
  const [saving, setSaving] = useState(false);

  const agencyPaybill = (agencyPaybillNumber || "").trim() || FALLBACK_AGENCY_PAYBILL;
  const dirty =
    (businessNo || "").trim() !== (plot.waterPaybillBusinessNo || "").trim() ||
    (accountNo || "").trim() !== (plot.waterPaybillAccountNo || "").trim();

  const save = useCallback(async () => {
    setSaving(true);
    try {
      const result = await saveWaterPaybill(plot.id, {
        waterPaybillBusinessNo: businessNo,
        waterPaybillAccountNo: accountNo,
      });
      if (!result.ok) {
        onToast("error", result.error || "Could not save the water Paybill.");
        return;
      }
      onToast(
        "success",
        `Water Paybill saved for ${plot.name}: business ${
          (businessNo || "").trim() || agencyPaybill
        } / account ${(accountNo || "").trim() || "unit number fallback"}.`
      );
      if (result.plot && onSaved) await onSaved(result.plot);
    } catch {
      onToast("error", "Network error while saving the water Paybill.");
    } finally {
      setSaving(false);
    }
  }, [plot.id, plot.name, businessNo, accountNo, agencyPaybill, onToast, onSaved]);

  return (
    <div
      className={
        compact
          ? "rounded-xl border border-sky-200 bg-sky-50/60 p-3"
          : "rounded-2xl border border-sky-200 bg-white p-4"
      }
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
            <Droplets className="h-3.5 w-3.5 text-sky-600" />
            Water Paybill Settings — {plot.name}
          </h4>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Used in every water bill and arrears reminder for this property.
          </p>
        </div>
        {dirty && (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
            Unsaved
          </span>
        )}
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="text-[10px] font-bold tracking-wide text-slate-500 uppercase">
            Water paybill business number
          </span>
          <input
            value={businessNo}
            onChange={(event) => setBusinessNo(event.target.value.slice(0, 50))}
            placeholder={agencyPaybill}
            disabled={readOnly}
            inputMode="numeric"
            className="font-numeric mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 focus:outline-none"
          />
        </label>
        <label className="block">
          <span className="text-[10px] font-bold tracking-wide text-slate-500 uppercase">
            Default water account number
          </span>
          <input
            value={accountNo}
            onChange={(event) => setAccountNo(event.target.value.slice(0, 100))}
            placeholder="e.g. CHINESE-PLOT or ELD/12345"
            disabled={readOnly}
            className="font-numeric mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 focus:outline-none"
          />
        </label>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[10px] leading-relaxed text-slate-500">
          {readOnly && (
            <span className="mb-1 block font-bold text-amber-700">
              Read-only — only the agency admin can change the water Paybill.
            </span>
          )}
          Blank business number → agency Paybill <strong>{agencyPaybill}</strong>.
          Blank account number → the tenant&apos;s unit number. A tenant with its
          own meter account always overrides the plot default.
        </p>
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || !dirty || readOnly}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#047857] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="h-3.5 w-3.5" />
          )}
          Save Paybill
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Modal wrapper (used from a property card)                                  */
/* ------------------------------------------------------------------------- */

export function WaterPaybillModal({
  plot,
  agencyPaybillNumber,
  onClose,
  onSaved,
  onToast,
  readOnly = false,
}: {
  plot: WaterPaybillPlot;
  agencyPaybillNumber?: string;
  onClose: () => void;
  onSaved?: (plot: WaterPaybillPlot) => void | Promise<void>;
  onToast: ToastFn;
  readOnly?: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/80 px-5 py-3">
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
            <Settings2 className="h-4 w-4 text-sky-600" />
            Water Paybill — {plot.name}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
            aria-label="Close water paybill settings"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-5">
          <WaterPaybillEditor
            key={`${plot.id}-${plot.waterPaybillBusinessNo}-${plot.waterPaybillAccountNo}`}
            plot={plot}
            agencyPaybillNumber={agencyPaybillNumber}
            onToast={onToast}
            onSaved={onSaved}
            readOnly={readOnly}
          />
          <button
            type="button"
            onClick={onClose}
            className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <Check className="h-3.5 w-3.5" />
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Compact card badge (property cards / lists)                                */
/* ------------------------------------------------------------------------- */

export function WaterPaybillSummary({
  plot,
  agencyPaybillNumber,
  onEdit,
  readOnly = false,
}: {
  plot: WaterPaybillPlot;
  agencyPaybillNumber?: string;
  onEdit: (plot: WaterPaybillPlot) => void;
  readOnly?: boolean;
}) {
  const agencyPaybill = (agencyPaybillNumber || "").trim() || FALLBACK_AGENCY_PAYBILL;
  const business = (plot.waterPaybillBusinessNo || "").trim();
  const account = (plot.waterPaybillAccountNo || "").trim();

  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-100 bg-sky-50/70 px-3 py-2">
      <div className="min-w-0">
        <p className="flex items-center gap-1 text-[10px] font-bold tracking-wide text-sky-800 uppercase">
          <CreditCard className="h-3 w-3" />
          Water Paybill
        </p>
        <p className="font-numeric mt-0.5 truncate text-[11px] font-semibold text-slate-800">
          Business {business || agencyPaybill}
          {!business && <span className="text-slate-400"> (agency)</span>}
          {" · "}
          Account {account || "unit number"}
          {!account && <span className="text-slate-400"> (fallback)</span>}
        </p>
      </div>
      {!readOnly && (
        <button
          type="button"
          onClick={() => onEdit(plot)}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-sky-200 bg-white px-2 py-1 text-[10px] font-bold text-sky-900 hover:bg-sky-100"
        >
          <Pencil className="h-3 w-3" />
          Edit
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Header strip for the Water Bills tab                                       */
/* ------------------------------------------------------------------------- */

export function WaterPaybillSettingsStrip({
  plots,
  agencyPaybillNumber,
  onToast,
  onChanged,
  readOnly = false,
}: {
  plots: WaterPaybillPlot[];
  agencyPaybillNumber?: string;
  onToast: ToastFn;
  onChanged?: () => void | Promise<void>;
  readOnly?: boolean;
}) {
  const [selectedId, setSelectedId] = useState(plots[0]?.id ?? "");
  const selected = plots.find((plot) => plot.id === selectedId) ?? plots[0] ?? null;

  if (plots.length === 0) return null;

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
            <Settings2 className="h-4 w-4 text-sky-600" />
            Water Paybill Settings
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Configure the Paybill business number and default account for each
            property. Reminders pick these up immediately.
          </p>
        </div>
        <label className="block">
          <span className="sr-only">Property</span>
          <select
            value={selected?.id ?? ""}
            onChange={(event) => setSelectedId(event.target.value)}
            className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 focus:outline-none"
          >
            {plots.map((plot) => (
              <option key={plot.id} value={plot.id}>
                {plot.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {selected && (
        <div className="mt-4">
          <WaterPaybillEditor
            key={`${selected.id}-${selected.waterPaybillBusinessNo}-${selected.waterPaybillAccountNo}`}
            plot={selected}
            agencyPaybillNumber={agencyPaybillNumber}
            onToast={onToast}
            onSaved={onChanged}
            compact
            readOnly={readOnly}
          />
        </div>
      )}

      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-[11px]">
          <thead className="border-b border-slate-200 text-[10px] font-bold tracking-wide text-slate-500 uppercase">
            <tr>
              <th className="py-1.5 pr-3">Property</th>
              <th className="py-1.5 pr-3">Business No</th>
              <th className="py-1.5">Default account</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {plots.map((plot) => (
              <tr key={`row-${plot.id}`}>
                <td className="py-1.5 pr-3 font-semibold text-slate-800">{plot.name}</td>
                <td className="font-numeric py-1.5 pr-3 text-slate-700">
                  {plot.waterPaybillBusinessNo || (
                    <span className="text-slate-400">
                      {`${(agencyPaybillNumber || "").trim() || FALLBACK_AGENCY_PAYBILL} (agency)`}
                    </span>
                  )}
                </td>
                <td className="font-numeric py-1.5 text-slate-700">
                  {plot.waterPaybillAccountNo || (
                    <span className="text-slate-400">unit number</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
