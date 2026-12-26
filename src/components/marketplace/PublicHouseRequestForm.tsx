"use client";

import React, { useState } from "react";
import { CheckCircle2, Send } from "lucide-react";
import { api, card, errorText, field, Field, primaryButton } from "@/components/ui-kit";
import {
  ELDORET_AREAS,
  UNIT_TYPE_LABELS,
  UNIT_TYPES,
  type EldoretArea,
  type UnitType,
} from "@/lib/marketplace/constants";

interface SubmitResponse {
  id: string;
  requestCode: string;
  maskedPhone: string;
}

export function PublicHouseRequestForm() {
  const [clientName, setClientName] = useState("");
  const [requesterPhone, setRequesterPhone] = useState("");
  const [area, setArea] = useState<EldoretArea>(ELDORET_AREAS[0]);
  const [unitType, setUnitType] = useState<UnitType>("bedsitter");
  const [budgetMaxKes, setBudgetMaxKes] = useState("10000");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState<SubmitResponse | null>(null);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await api<SubmitResponse>("/api/house-requests", {
        method: "POST",
        body: JSON.stringify({
          clientName,
          requesterPhone,
          area,
          unitType,
          budgetMaxKes: Number(budgetMaxKes),
          notes,
          source: "web",
        }),
      });
      setSubmitted(res);
      setClientName("");
      setRequesterPhone("");
      setNotes("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (submitted) {
    return (
      <div className={`${card} space-y-3 p-6 text-center`}>
        <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" />
        <h3 className="text-lg font-semibold text-slate-900">Request Received</h3>
        <p className="text-sm text-slate-600">
          Your request code is <span className="font-mono font-semibold">{submitted.requestCode}</span>.
          Verified Eldoret scouts will reach out on <span className="font-mono">{submitted.maskedPhone}</span>.
        </p>
        <button
          type="button"
          onClick={() => setSubmitted(null)}
          className={primaryButton}
        >
          Submit Another Request
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void onSubmit(e)} className={`${card} space-y-4 p-6`}>
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Request a House in Eldoret</h2>
        <p className="text-xs text-slate-500">
          Tell us what you are looking for. Verified scouts with matching units will contact you directly.
        </p>
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          {error}
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Your Name">
          <input
            type="text"
            required
            value={clientName}
            onChange={(e) => setClientName(e.target.value)}
            placeholder="e.g. Jane Wanjiku"
            className={field}
          />
        </Field>
        <Field label="Kenyan Phone (07XX or 01XX)">
          <input
            type="tel"
            required
            value={requesterPhone}
            onChange={(e) => setRequesterPhone(e.target.value)}
            placeholder="e.g. 0712 345 678"
            className={field}
          />
        </Field>
        <Field label="Preferred Estate">
          <select
            value={area}
            onChange={(e) => setArea(e.target.value as EldoretArea)}
            className={field}
          >
            {ELDORET_AREAS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Unit Type">
          <select
            value={unitType}
            onChange={(e) => setUnitType(e.target.value as UnitType)}
            className={field}
          >
            {UNIT_TYPES.map((t) => (
              <option key={t} value={t}>
                {UNIT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Max Monthly Budget (KES)">
          <input
            type="number"
            min={1000}
            step={500}
            required
            value={budgetMaxKes}
            onChange={(e) => setBudgetMaxKes(e.target.value)}
            className={field}
          />
        </Field>
      </div>

      <Field label="Additional Preferences (optional)">
        <textarea
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Water availability, ground floor, parking, near stage…"
          className={field}
        />
      </Field>

      <button
        type="submit"
        disabled={busy}
        className={`${primaryButton} inline-flex items-center gap-2`}
      >
        <Send className="h-4 w-4" />
        {busy ? "Submitting…" : "Post House Request"}
      </button>
    </form>
  );
}
