"use client";

/**
 * Scout-facing "Flag a client" form. Submitting creates a PENDING_REVIEW flag:
 * it shows as an amber warning, never a block, until an admin acts on it.
 */
import React, { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { apiErrorDetail, api, card, field, Field, primaryButton } from "@/components/ui-kit";
import { BLACKLIST_REASON_LABELS, BLACKLIST_REASONS, type BlacklistReason } from "@/lib/marketplace/trust";

export function ClientFlagForm() {
  const [clientPhone, setClientPhone] = useState("");
  const [reason, setReason] = useState<BlacklistReason | "">("");
  const [notes, setNotes] = useState("");
  const [incidentRef, setIncidentRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "good" | "bad"; text: string } | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!reason) return setNotice({ tone: "bad", text: "Choose a reason." });
    if (!notes.trim() && !incidentRef.trim()) return setNotice({ tone: "bad", text: "Add an incident note or reference." });
    setBusy(true);
    setNotice(null);
    try {
      const data = await api<{ message: string }>("/api/scout/blacklist", {
        method: "POST",
        body: JSON.stringify({ clientPhone, reason, notes, incidentRef }),
      });
      setNotice({ tone: "good", text: data.message });
      setClientPhone("");
      setNotes("");
      setIncidentRef("");
      setReason("");
    } catch (err) {
      setNotice({ tone: "bad", text: apiErrorDetail(err).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className={`${card} space-y-3`} aria-label="Flag a client">
      <p className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
        <ShieldAlert className="h-4 w-4 text-amber-600" /> Flag a client
      </p>
      <p className="text-xs text-slate-600">
        Flags are reviewed by Ambua Nest Realty before they block anyone. Until then, the client sees a warning on your bookings.
      </p>
      <Field label="Client phone">
        <input className={field} value={clientPhone} onChange={(e) => setClientPhone(e.target.value)} placeholder="07XX XXX XXX" inputMode="tel" required />
      </Field>
      <Field label="Reason">
        <select className={field} value={reason} onChange={(e) => setReason(e.target.value as BlacklistReason)} required>
          <option value="">Choose…</option>
          {BLACKLIST_REASONS.map((value) => (
            <option key={value} value={value}>{BLACKLIST_REASON_LABELS[value]}</option>
          ))}
        </select>
      </Field>
      <Field label="Incident note">
        <textarea className={field} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder="What happened, when, and what you saw" />
      </Field>
      <Field label="Incident reference">
        <input className={field} value={incidentRef} onChange={(e) => setIncidentRef(e.target.value)} maxLength={80} placeholder="M-Pesa code, listing or request code" />
      </Field>
      {notice ? (
        <p role="status" className={`rounded-lg px-3 py-2 text-xs font-semibold ${notice.tone === "good" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{notice.text}</p>
      ) : null}
      <button type="submit" disabled={busy} className={primaryButton}>{busy ? "Sending…" : "Submit flag for review"}</button>
    </form>
  );
}
