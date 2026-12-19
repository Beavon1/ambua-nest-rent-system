"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, Zap } from "lucide-react";

/**
 * Power & water bill editor.
 *
 * Caretakers and office staff read meters, so they type the monthly power bill
 * here (with the meter number and, optionally, the prepaid token). Changing
 * *who* a utility is billed to is an owner/office decision and is only shown
 * when the server says the actor may do it.
 *
 * The panel never computes commission: rent is the only commissionable line,
 * water and power are pass-through, and that rule lives server-side.
 */

interface UnitBill {
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  monthlyRent: number;
  rent: number;
  rentArrears: number;
  penalty: number;
  totalDue: number;
  water: {
    currentBill: number;
    arrears: number;
    totalDue: number;
    meterNo: string;
    responsibilityLabel: string;
    tenantPayable: boolean;
  };
  power: {
    currentBill: number;
    arrears: number;
    totalDue: number;
    billingMonth: string;
    meterNo: string;
    token: string;
    responsibilityLabel: string;
    tenantPayable: boolean;
  };
}

interface PlotOption {
  id: string;
  name: string;
}

const cardClass =
  "rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const labelClass = "mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500";
const inputClass =
  "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-800 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-200 disabled:bg-slate-100";

function money(value: number) {
  return `KES ${Math.round(Number(value) || 0).toLocaleString("en-KE")}`;
}

export function UtilityBillsPanel() {
  const [plots, setPlots] = useState<PlotOption[]>([]);
  const [plotId, setPlotId] = useState("");
  const [units, setUnits] = useState<UnitBill[]>([]);
  const [responsibility, setResponsibility] = useState({ water: "", power: "" });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [canSetResponsibility, setCanSetResponsibility] = useState(false);

  const [draft, setDraft] = useState<
    Record<string, { amount: string; meterNo: string; token: string }>
  >({});

  const loadPlots = useCallback(async () => {
    const res = await fetch("/api/plots", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { plots?: PlotOption[] } | PlotOption[];
    const list = Array.isArray(data) ? data : (data.plots ?? []);
    setPlots(list.map((plot) => ({ id: plot.id, name: plot.name })));
    if (!plotId && list.length) setPlotId(list[0].id);
  }, [plotId]);

  const loadPlot = useCallback(async (id: string) => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/utilities?plotId=${encodeURIComponent(id)}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Failed to load utility bills");
      const data = (await res.json()) as {
        units?: UnitBill[];
        plot?: { waterResponsibility: string; powerResponsibility: string };
        canSetResponsibility?: boolean;
      };
      setUnits(data.units ?? []);
      setResponsibility({
        water: data.plot?.waterResponsibility || "",
        power: data.plot?.powerResponsibility || "",
      });
      setCanSetResponsibility(Boolean(data.canSetResponsibility));
      setDraft({});
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load utility bills");
    } finally {
      setLoading(false);
    }
  }, []);

  // Deferred so the first render is not blocked by three sequential setState
  // calls from inside the effect body (React Compiler lint rule).
  useEffect(() => {
    const timer = setTimeout(() => void loadPlots(), 0);
    return () => clearTimeout(timer);
  }, [loadPlots]);

  useEffect(() => {
    if (!plotId) return;
    const timer = setTimeout(() => void loadPlot(plotId), 0);
    return () => clearTimeout(timer);
  }, [plotId, loadPlot]);

  const savePower = async (unit: UnitBill) => {
    const entry = draft[unit.tenantId];
    const amount = entry?.amount ?? String(unit.power.currentBill || "");
    setBusy(unit.tenantId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/utilities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_power",
          tenantId: unit.tenantId,
          amount: Number(amount) || 0,
          meterNo: entry?.meterNo ?? unit.power.meterNo,
          token: entry?.token ?? unit.power.token,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to save the power bill");
      setNotice(`Power bill saved for unit ${unit.unitNumber}.`);
      await loadPlot(plotId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the power bill");
    } finally {
      setBusy("");
    }
  };

  const saveResponsibility = async (kind: "water" | "power") => {
    const value = responsibility[kind];
    if (!plotId || !value) return;
    setBusy(`resp-${kind}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/utilities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_responsibility",
          plotId,
          kind,
          responsibility: value,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to save responsibility");
      setNotice(`${kind === "water" ? "Water" : "Power"} billing responsibility updated.`);
      await loadPlot(plotId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save responsibility");
    } finally {
      setBusy("");
    }
  };

  return (
    <section className={`${cardClass} mt-4`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-amber-600" />
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">Power &amp; water bills</h2>
            <p className="text-[11px] text-slate-500">
              Utilities are pass-through: they never touch the commission base.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadPlot(plotId)}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3 w-3" /> Refresh
        </button>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <label className={labelClass}>Plot</label>
          <select
            className={inputClass}
            value={plotId}
            onChange={(event) => setPlotId(event.target.value)}
          >
            <option value="">Select a plot…</option>
            {plots.map((plot) => (
              <option key={plot.id} value={plot.id}>
                {plot.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass}>Water billed to</label>
          <div className="flex gap-1">
            <select
              className={inputClass}
              value={responsibility.water}
              disabled={!canSetResponsibility}
              onChange={(event) =>
                setResponsibility((prev) => ({ ...prev, water: event.target.value }))
              }
            >
              <option value="">Plot default</option>
              <option value="tenant">Tenant</option>
              <option value="landlord">Landlord</option>
              <option value="agency">Agency</option>
            </select>
            {canSetResponsibility && (
              <button
                type="button"
                onClick={() => void saveResponsibility("water")}
                disabled={busy === "resp-water"}
                className="rounded-lg border border-slate-300 px-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {busy === "resp-water" ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
              </button>
            )}
          </div>
        </div>
        <div>
          <label className={labelClass}>Power billed to</label>
          <div className="flex gap-1">
            <select
              className={inputClass}
              value={responsibility.power}
              disabled={!canSetResponsibility}
              onChange={(event) =>
                setResponsibility((prev) => ({ ...prev, power: event.target.value }))
              }
            >
              <option value="">Plot default</option>
              <option value="tenant">Tenant</option>
              <option value="landlord">Landlord</option>
              <option value="agency">Agency</option>
            </select>
            {canSetResponsibility && (
              <button
                type="button"
                onClick={() => void saveResponsibility("power")}
                disabled={busy === "resp-power"}
                className="rounded-lg border border-slate-300 px-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {busy === "resp-power" ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <p className="mt-3 flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-800">
          <AlertTriangle className="h-3.5 w-3.5" /> {error}
        </p>
      )}
      {notice && (
        <p className="mt-3 flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-2 text-[11px] font-semibold text-emerald-800">
          <CheckCircle2 className="h-3.5 w-3.5" /> {notice}
        </p>
      )}

      {loading ? (
        <p className="mt-4 flex items-center gap-2 text-[11px] text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading units…
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-[11px]">
            <thead>
              <tr className="border-b border-slate-200 text-[10px] uppercase tracking-wide text-slate-500">
                <th className="py-1.5 pr-2">Unit</th>
                <th className="py-1.5 pr-2">Tenant</th>
                <th className="py-1.5 pr-2">Rent</th>
                <th className="py-1.5 pr-2">Power (bill / arrears)</th>
                <th className="py-1.5 pr-2">Meter</th>
                <th className="py-1.5 pr-2">Token</th>
                <th className="py-1.5 pr-2">Water</th>
                <th className="py-1.5 pr-2">Total due</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody>
              {units.map((unit) => {
                const entry = draft[unit.tenantId] ?? {
                  amount: String(unit.power.currentBill || ""),
                  meterNo: unit.power.meterNo,
                  token: unit.power.token,
                };
                return (
                  <tr key={unit.tenantId} className="border-b border-slate-100 last:border-0">
                    <td className="py-1.5 pr-2 font-bold text-slate-800">{unit.unitNumber}</td>
                    <td className="py-1.5 pr-2 text-slate-700">{unit.tenantName}</td>
                    <td className="py-1.5 pr-2 text-slate-600">{money(unit.rent)}</td>
                    <td className="py-1.5 pr-2">
                      <div className="flex items-center gap-1">
                        <input
                          className={`${inputClass} w-24`}
                          inputMode="decimal"
                          value={entry.amount}
                          onChange={(event) =>
                            setDraft((prev) => ({
                              ...prev,
                              [unit.tenantId]: { ...entry, amount: event.target.value },
                            }))
                          }
                        />
                        <span className="text-slate-500">{money(unit.power.arrears)}</span>
                      </div>
                    </td>
                    <td className="py-1.5 pr-2">
                      <input
                        className={`${inputClass} w-24`}
                        value={entry.meterNo}
                        onChange={(event) =>
                          setDraft((prev) => ({
                            ...prev,
                            [unit.tenantId]: { ...entry, meterNo: event.target.value },
                          }))
                        }
                      />
                    </td>
                    <td className="py-1.5 pr-2">
                      <input
                        className={`${inputClass} w-24`}
                        value={entry.token}
                        onChange={(event) =>
                          setDraft((prev) => ({
                            ...prev,
                            [unit.tenantId]: { ...entry, token: event.target.value },
                          }))
                        }
                      />
                    </td>
                    <td className="py-1.5 pr-2 text-slate-600">
                      {money(unit.water.totalDue)}
                      <span className="ml-1 text-[10px] text-slate-400">
                        {unit.water.responsibilityLabel}
                      </span>
                    </td>
                    <td className="py-1.5 pr-2 font-bold text-slate-800">
                      {money(unit.totalDue)}
                    </td>
                    <td className="py-1.5">
                      <button
                        type="button"
                        onClick={() => void savePower(unit)}
                        disabled={busy === unit.tenantId}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        {busy === unit.tenantId ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          "Save"
                        )}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {units.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-3 text-center text-[11px] text-slate-500">
                    No active units on this plot.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
