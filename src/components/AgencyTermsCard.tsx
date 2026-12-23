"use client";

import React, { useCallback, useEffect, useState } from "react";
import type { AgencyTermsRow } from "@/lib/plot-terms";
import { TermsFields, agencyTermsForm, agencyTermsPatch, type TermsForm } from "./TermsFields";
import { api, card, errorText, primaryButton } from "./ui-kit";

/** Agency-wide commission, due day and settlement defaults. */
export function AgencyTermsCard({ canEdit }: { canEdit: boolean }) {
  const [form, setForm] = useState<TermsForm | null>(null);
  const [saved, setSaved] = useState<TermsForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);

  const show = useCallback((agency: AgencyTermsRow) => {
    const next = agencyTermsForm(agency);
    setForm(next);
    setSaved(next);
  }, []);
  useEffect(() => {
    api<{ agency: AgencyTermsRow }>("/api/agency")
      .then((data) => show(data.agency))
      .catch((error) => setMessage({ bad: true, text: errorText(error) }));
  }, [show]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!form) return;
    setBusy(true);
    setMessage(null);
    try {
      const data = await api<{ agency: AgencyTermsRow }>("/api/agency", {
        method: "PATCH",
        body: JSON.stringify(agencyTermsPatch(form)),
      });
      show(data.agency);
      setMessage({ bad: false, text: "Saved. Plots without their own settings follow these from now on." });
    } catch (error) {
      setMessage({ bad: true, text: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className={`${card} mb-4`} id="commission">
      <h2 className="text-lg font-bold text-slate-900">Commission, due dates and settlement</h2>
      <p className="mb-4 max-w-prose text-sm text-slate-600">
        These apply to every plot. A plot can have its own settings under Rental plots, Edit. Approved statements keep
        the figures they were approved with.
      </p>
      {form ? (
        <TermsFields form={form} onChange={setForm} disabled={!canEdit} />
      ) : message ? null : (
        <div className="h-64 animate-pulse rounded-xl bg-group" aria-label="Loading settings" />
      )}
      {message ? (
        <p
          role={message.bad ? "alert" : "status"}
          className={`mt-3 text-sm font-medium ${message.bad ? "text-rose-700" : "text-emerald-800"}`}
        >
          {message.text}
        </p>
      ) : null}
      {canEdit && form ? (
        <button
          className={`${primaryButton} mt-4`}
          disabled={busy || JSON.stringify(form) === JSON.stringify(saved)}
        >
          {busy ? "Saving…" : "Save defaults"}
        </button>
      ) : canEdit ? null : (
        <p className="mt-3 text-sm text-slate-600">Only the agency owner can change these.</p>
      )}
    </form>
  );
}
