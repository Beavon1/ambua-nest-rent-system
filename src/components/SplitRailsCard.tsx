"use client";

import React, { useState } from "react";
import { CheckCircle2, Loader2, Receipt, Smartphone } from "lucide-react";

/**
 * Workspace split payment rails (migration 0033).
 *
 *   Rent rail      where tenants' RENT goes (landlord Paybill on direct plots,
 *                  the agency's own receiving rail when it collects).
 *   Penalty rail   late penalties, viewing/commitment fees and agency charges —
 *                  always the signed-in agency's OWN till/paybill. There is no
 *                  platform fallback: an unset rail is shown as unset.
 *
 * Saves through `PATCH /api/agency`, which is CEO-only (`edit_branding`). No
 * ledger, commission, viewing/commitment-fee or receipt logic is touched.
 */
export interface SplitRailValues {
  rentPaybill: string;
  rentTill: string;
  rentAccountName: string;
  penaltyTill: string;
  penaltyPaybill: string;
  penaltyAccountName: string;
}

const inputClass =
  "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-[12px] text-slate-900 outline-none focus:border-emerald-600 disabled:bg-slate-50";

function Field({
  label,
  hint,
  value,
  disabled,
  onChange,
  placeholder,
  maxLength = 40,
}: {
  label: string;
  hint?: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
}) {
  return (
    <label className="block">
      <span className="text-[10.5px] font-black uppercase tracking-wide text-slate-500">{label}</span>
      <input
        className={inputClass}
        value={value}
        maxLength={maxLength}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
      {hint ? <span className="mt-1 block text-[10px] text-slate-500">{hint}</span> : null}
    </label>
  );
}

export function SplitRailsCard({
  initial,
  canEdit,
  onSaved,
}: {
  initial: SplitRailValues;
  canEdit: boolean;
  onSaved?: () => void;
}) {
  const [form, setForm] = useState<SplitRailValues>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const set = (key: keyof SplitRailValues, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setSaved(false);
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      const res = await fetch("/api/agency", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not save the payment rails.");
      setSaved(true);
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the payment rails.");
    } finally {
      setSaving(false);
    }
  };

  const disabled = !canEdit || saving;
  const preview = [
    form.rentPaybill || form.rentTill
      ? `Rent → ${form.rentPaybill ? `Paybill ${form.rentPaybill}` : `Till ${form.rentTill}`}${
          form.rentAccountName ? ` · Account: ${form.rentAccountName}` : ""
        }`
      : "Rent → each property's own rail / the agency receiving rail",
    form.penaltyTill
      ? `Penalties & agency fees → Till ${form.penaltyTill}${
          form.penaltyAccountName ? ` (${form.penaltyAccountName})` : ""
        }`
      : form.penaltyPaybill
        ? `Penalties & agency fees → Paybill ${form.penaltyPaybill}${
            form.penaltyAccountName ? ` (${form.penaltyAccountName})` : ""
          }`
        : "Penalties & agency fees → not configured, confirm with the agency office",
  ];

  return (
    <form onSubmit={save} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-[15px] font-black text-slate-900">
            <Receipt className="h-4 w-4 text-emerald-700" />
            Split payment rails — Rent vs Penalties &amp; Agency Fees
          </h2>
          <p className="mt-1 text-[11.5px] text-slate-600">
            Rent and penalties never share a destination. WhatsApp AI replies, prompts and tenant
            instructions read these rails, and any property can override them.
          </p>
        </div>
        {!canEdit ? (
          <span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-bold text-slate-600">
            Owner only
          </span>
        ) : null}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <fieldset className="rounded-xl border border-hairline p-3">
          <legend className="px-1 text-[11.5px] font-black text-slate-900">Rent rail</legend>
          <p className="mb-2 text-[10.5px] text-slate-500">
            Where RENT goes on direct-to-landlord plots. Agency-collected plots keep using the
            agency receiving rail.
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field
              label="Rent Paybill"
              value={form.rentPaybill}
              disabled={disabled}
              onChange={(value) => set("rentPaybill", value)}
              placeholder="100400"
            />
            <Field
              label="Rent Till"
              value={form.rentTill}
              disabled={disabled}
              onChange={(value) => set("rentTill", value)}
              placeholder=""
            />
            <div className="sm:col-span-2">
              <Field
                label="Rent account name"
                value={form.rentAccountName}
                disabled={disabled}
                onChange={(value) => set("rentAccountName", value)}
                placeholder="benom"
                maxLength={60}
              />
            </div>
          </div>
        </fieldset>

        <fieldset className="rounded-xl border border-hairline p-3">
          <legend className="px-1 text-[11.5px] font-black text-slate-900">
            Penalties &amp; agency fees
          </legend>
          <p className="mb-2 text-[10.5px] text-slate-500">
            Late penalties, viewing &amp; commitment fees, agency charges. Enter this agency&apos;s own
            till or paybill — nothing here is inherited from another workspace.
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field
              label="Penalty Till"
              value={form.penaltyTill}
              disabled={disabled}
              onChange={(value) => set("penaltyTill", value)}
              placeholder="e.g. 5061234"
            />
            <Field
              label="Penalty Paybill"
              value={form.penaltyPaybill}
              disabled={disabled}
              onChange={(value) => set("penaltyPaybill", value)}
              placeholder=""
            />
            <div className="sm:col-span-2">
              <Field
                label="Registered till owner / account"
                value={form.penaltyAccountName}
                disabled={disabled}
                onChange={(value) => set("penaltyAccountName", value)}
                placeholder="Beavon Atambo"
                maxLength={120}
              />
            </div>
          </div>
        </fieldset>
      </div>

      <div className="mt-3 rounded-xl bg-group px-3 py-2 text-[11px] text-slate-700">
        <p className="inline-flex items-center gap-1 font-bold text-slate-900">
          <Smartphone className="h-3 w-3" aria-hidden /> How tenants will read it
        </p>
        <ul className="mt-1 space-y-0.5">
          {preview.map((line) => (
            <li key={line}>• {line}</li>
          ))}
        </ul>
      </div>

      {error ? <p className="mt-3 text-[11.5px] font-semibold text-rose-700">{error}</p> : null}
      {saved ? (
        <p className="mt-3 inline-flex items-center gap-1 text-[11.5px] font-semibold text-emerald-700">
          <CheckCircle2 className="h-3.5 w-3.5" /> Saved. WhatsApp AI and tenant instructions use
          these rails now.
        </p>
      ) : null}

      {canEdit ? (
        <button
          type="submit"
          disabled={saving}
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-forest px-3 py-2 text-[12px] font-black text-white disabled:opacity-60"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          Save payment rails
        </button>
      ) : null}
    </form>
  );
}
