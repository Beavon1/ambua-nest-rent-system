"use client";

import React, { useState } from "react";
import { compressPhoto } from "@/lib/compress-image";
import { Field, api, errorText, field, primaryButton, quietButton } from "./ui-kit";

export const EXPENSE_LABELS: Record<string, string> = {
  repair: "Repair",
  plumbing: "Plumbing",
  electrical: "Electrical",
  cleaning: "Cleaning",
  security: "Security",
  garbage: "Garbage",
  utilities: "Utility bill",
  other: "Other",
};

/** Records a plot expense with an optional receipt photo. */
export function ExpenseForm({
  endpoint,
  plots,
  units = [],
  period,
  onSaved,
}: {
  endpoint: string;
  plots: Array<{ id: string; name: string }>;
  units?: Array<{ id: string; plotId: string; label: string }>;
  period: string;
  onSaved: () => void;
}) {
  const [plotId, setPlotId] = useState(plots[0]?.id ?? "");
  const [tenantId, setTenantId] = useState("");
  const [month, setMonth] = useState(period);
  const [category, setCategory] = useState("repair");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [receipt, setReceipt] = useState<{ dataUrl: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const plotUnits = units.filter((unit) => unit.plotId === plotId);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(endpoint, {
        method: "POST",
        body: JSON.stringify({
          plotId,
          tenantId,
          billingPeriod: month,
          category,
          description,
          amount: Number(amount),
          receipt: receipt ?? undefined,
        }),
      });
      setDescription("");
      setAmount("");
      setReceipt(null);
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
      {plots.length > 1 ? (
        <Field label="Plot">
          <select
            className={field}
            value={plotId}
            onChange={(e) => {
              setPlotId(e.target.value);
              setTenantId("");
            }}
          >
            {plots.map((plot) => (
              <option key={plot.id} value={plot.id}>
                {plot.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {plotUnits.length ? (
        <Field label="Unit">
          <select className={field} value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
            <option value="">Whole plot</option>
            {plotUnits.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.label}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <Field label="Payout month">
        <input className={field} type="month" required value={month} onChange={(e) => setMonth(e.target.value)} />
      </Field>
      <Field label="Type">
        <select className={field} value={category} onChange={(e) => setCategory(e.target.value)}>
          {Object.entries(EXPENSE_LABELS).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Amount (KES)">
        <input
          className={`${field} num`}
          type="number"
          inputMode="decimal"
          min="1"
          step="0.01"
          required
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </Field>
      <Field label="What was it for?">
        <input
          className={field}
          required
          minLength={3}
          maxLength={400}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Replaced kitchen tap, unit 4"
        />
      </Field>
      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        <label className={`${quietButton} cursor-pointer`}>
          {receipt ? "Change receipt" : "Attach receipt"}
          <input
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              setError("");
              try {
                setReceipt(await compressPhoto(file));
              } catch (err) {
                setError(errorText(err));
              }
            }}
          />
        </label>
        {receipt ? <span className="truncate text-xs text-slate-600">{receipt.name}</span> : null}
        <button type="submit" disabled={busy || !plotId} className={`${primaryButton} ml-auto`}>
          {busy ? "Saving…" : "Save expense"}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-sm font-medium text-rose-700 sm:col-span-2">
          {error}
        </p>
      ) : null}
    </form>
  );
}
