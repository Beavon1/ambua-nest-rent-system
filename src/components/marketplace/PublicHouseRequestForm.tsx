"use client";

import React, { useRef, useState } from "react";
import { CheckCircle2, Send } from "lucide-react";
import { api, card, errorText, field, Field, primaryButton } from "@/components/ui-kit";
import {
  ALL_AREAS_LABEL,
  ALL_AREAS_SELECTION,
  HOUSE_REQUEST_AREA_OPTIONS,
  isAllAreasActive,
  toggleAreaSelection,
} from "@/lib/marketplace/constants";
import { HOUSE_ALERT_UNIT_TAGS, type HouseAlertChannel } from "@/lib/marketplace/house-alerts";
import { UNIT_CATEGORIES, UNIT_CATEGORY_LABELS, type UnitCategory } from "@/lib/marketplace/unit-categories";
import { HouseAlertOptIn } from "@/components/marketplace/HouseAlertControls";

interface SubmitResponse {
  id: string;
  requestCode: string;
  maskedPhone: string;
  estate?: string;
  budgetKes?: number;
  expiresAt?: string;
  alertToken?: string;
  alertManageUrl?: string;
}

export function PublicHouseRequestForm() {
  const [clientName, setClientName] = useState("");
  const [requesterPhone, setRequesterPhone] = useState("");
  // Additive multi-select: several areas stay active together, and `["all"]`
  // is the mutually-exclusive "All Eldoret Areas" sentinel.
  const [selectedAreas, setSelectedAreas] = useState<string[]>([]);
  const allAreas = isAllAreasActive(selectedAreas);
  const area = allAreas ? "" : selectedAreas[0] || "";
  const [unitTags, setUnitTags] = useState<UnitCategory[]>(["BEDSITTER"]);
  const [alertOptIn, setAlertOptIn] = useState(false);
  const [alertChannels, setAlertChannels] = useState<HouseAlertChannel[]>([]);
  const submissionKey = useRef({ signature: "", key: "" });
  const unitType = unitTags[0] || "";
  const [budgetMaxKes, setBudgetMaxKes] = useState("10k");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState<SubmitResponse | null>(null);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unitTags.length) { setError("Choose at least one unit type."); return; }
    if (!selectedAreas.length) { setError("Choose at least one Eldoret area, or tap All Areas."); return; }
    if (alertOptIn && !alertChannels.length) { setError("Choose at least one alert channel: Web Push, WhatsApp or SMS."); return; }
    const signature = JSON.stringify([clientName, requesterPhone, selectedAreas, unitTags, budgetMaxKes, notes, alertOptIn, alertOptIn ? alertChannels : []]);
    if (submissionKey.current.signature !== signature) submissionKey.current = { signature, key: typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID() : `hreq_${Date.now()}_${Math.random().toString(36).slice(2)}` };
    setBusy(true);
    setError("");
    try {
      const res = await api<SubmitResponse>("/api/house-requests", {
        method: "POST",
        body: JSON.stringify({
          clientName,
          requesterPhone,
          area,
          selectedAreas,
          unitType,
          unitCategory: unitType,
          ...(unitTags.every((tag) => (HOUSE_ALERT_UNIT_TAGS as readonly string[]).includes(tag)) ? { unitTags } : {}),
          budgetMaxKes: budgetMaxKes.trim(),
          notes,
          source: "web",
          alertOptIn,
          alertChannels: alertOptIn ? alertChannels : [],
          idempotencyKey: submissionKey.current.key,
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
        {submitted.alertManageUrl ? <a href={submitted.alertManageUrl} className="block rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900">Manage alerts / enable Web Push</a> : null}
        <button
          type="button"
          onClick={() => { setSubmitted(null); submissionKey.current = { signature: "", key: "" }; }}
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
        <div className="sm:col-span-2">
          <p className="mb-1 text-xs font-semibold text-slate-600">Eldoret areas / corridors (choose one or more)</p>
          <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto" role="group" aria-label="Eldoret areas and corridors">
            <button
              type="button"
              aria-pressed={allAreas}
              aria-label={ALL_AREAS_LABEL}
              onClick={() => setSelectedAreas((current) => toggleAreaSelection(current, ALL_AREAS_SELECTION))}
              className={`rounded-full border px-3 py-1.5 text-xs font-bold ${allAreas ? "border-emerald-700 bg-emerald-700 text-white" : "border-slate-300 bg-white text-slate-700"}`}
            >
              All Areas
            </button>
            {HOUSE_REQUEST_AREA_OPTIONS.map((option) => (
              <button
                type="button"
                key={option}
                aria-pressed={!allAreas && selectedAreas.includes(option)}
                onClick={() => setSelectedAreas((current) => toggleAreaSelection(current, option))}
                className={`rounded-full border px-3 py-1.5 text-xs font-bold ${!allAreas && selectedAreas.includes(option) ? "border-emerald-700 bg-emerald-700 text-white" : "border-slate-300 bg-white text-slate-700"}`}
              >
                {option}
              </button>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            {allAreas
              ? "All Eldoret areas are included — tap a specific area to narrow it."
              : selectedAreas.length
                ? `${selectedAreas.length} area${selectedAreas.length === 1 ? "" : "s"} selected — tap an active chip to remove it.`
                : "Pick one or more areas, or tap All Areas."}
          </p>
        </div>
        <div className="sm:col-span-2">
          <p className="mb-1 text-xs font-semibold text-slate-600">Unit types (choose one or more)</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Unit types">
            {UNIT_CATEGORIES.filter((tag) => !alertOptIn || (HOUSE_ALERT_UNIT_TAGS as readonly string[]).includes(tag)).map((tag) => (
              <button type="button" key={tag} aria-pressed={unitTags.includes(tag)} onClick={() => setUnitTags((prev) => prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag])} className={`rounded-full border px-3 py-1.5 text-xs font-bold ${unitTags.includes(tag) ? "border-emerald-700 bg-emerald-700 text-white" : "border-slate-300 bg-white text-slate-700"}`}>
                {UNIT_CATEGORY_LABELS[tag]}
              </button>
            ))}
          </div>
          {!alertOptIn ? <p className="mt-1 text-[11px] text-slate-500">Studio and Other are available for regular requests only.</p> : null}
        </div>
        <Field label="Max Monthly Budget (KES)">
          <input
            type="text"
            inputMode="text"
            required
            value={budgetMaxKes}
            onChange={(e) => setBudgetMaxKes(e.target.value)}
            placeholder="e.g. 8k, 15k or 12000"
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

      <HouseAlertOptIn optedIn={alertOptIn} channels={alertChannels} onOptIn={(value) => { setAlertOptIn(value); if (value) setUnitTags((current) => current.filter((tag) => (HOUSE_ALERT_UNIT_TAGS as readonly string[]).includes(tag))); }} onChannels={setAlertChannels} />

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
