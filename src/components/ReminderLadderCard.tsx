"use client";

import React, { useState } from "react";
import { Play } from "lucide-react";
import type { ReminderLadder } from "@/lib/types";
import { ordinal } from "@/lib/plot-terms";
import { Field, Pill, api, card, errorText, field, primaryButton, quietButton } from "./ui-kit";

interface RunResult {
  sent: number;
  failed: number;
  lockouts: number;
  skippedPlan: number;
  error: string;
}

type DayField = "preDueDays" | "overdueDays" | "lockoutDays" | "lockoutPenalty";

/** Automatic reminders before and after the due date, and lockout protection. */
export function ReminderLadderCard({
  ladder,
  plansActive,
  canEdit,
  onSaved,
}: {
  ladder: ReminderLadder;
  /** Tenants whose payment plan pauses the penalty. */
  plansActive: number;
  canEdit: boolean;
  onSaved: () => Promise<void>;
}) {
  const [form, setForm] = useState(ladder);
  const [saved, setSaved] = useState(ladder);
  const [busy, setBusy] = useState<"" | "save" | "run">("");
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("save");
    setMessage(null);
    try {
      await api("/api/reminders", { method: "PATCH", body: JSON.stringify(form) });
      setSaved(form);
      setMessage({ bad: false, text: "Reminder settings saved." });
      await onSaved();
    } catch (error) {
      setMessage({ bad: true, text: errorText(error) });
    } finally {
      setBusy("");
    }
  };

  const run = async () => {
    setBusy("run");
    setMessage(null);
    try {
      const result = await api<RunResult>("/api/reminders/ladder", { method: "POST" });
      const parts = [
        `${result.sent} ${result.sent === 1 ? "reminder" : "reminders"} sent`,
        result.failed ? `${result.failed} not delivered` : "",
        result.lockouts ? `${result.lockouts} lockout ${result.lockouts === 1 ? "penalty" : "penalties"} added` : "",
        result.skippedPlan ? `${result.skippedPlan} on a payment plan left alone` : "",
      ].filter(Boolean);
      const nothing = !result.sent && !result.failed && !result.lockouts && !result.skippedPlan;
      setMessage({
        bad: Boolean(result.failed || (nothing && result.error)),
        text: `${nothing ? "Nothing is due to be sent today." : `${parts.join(", ")}.`}${result.error ? ` ${result.error}` : ""}`,
      });
      await onSaved();
    } catch (error) {
      setMessage({ bad: true, text: errorText(error) });
    } finally {
      setBusy("");
    }
  };

  const number = (key: DayField, min: number, max: number, label: string, enabled = true) => (
    <Field label={label}>
      <input
        type="number"
        required
        min={min}
        max={max}
        className={`${field} num`}
        disabled={!canEdit || !enabled}
        value={Number.isNaN(form[key]) ? "" : form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.valueAsNumber })}
      />
    </Field>
  );
  const toggle = (
    key: "ladderEnabled" | "preDueEnabled" | "overdueEnabled" | "autoLockoutEnabled",
    label: string
  ) => (
    <label className="flex min-h-11 items-center gap-3 text-sm font-semibold text-slate-800">
      <input
        type="checkbox"
        className="h-5 w-5 accent-emerald-800"
        disabled={!canEdit}
        checked={form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.checked })}
      />
      {label}
    </label>
  );
  const step = "grid items-end gap-3 py-3 sm:grid-cols-[1fr_11rem]";

  return (
    <form onSubmit={save} className={card}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Rent reminders and lockout protection</h2>
          <p className="max-w-prose text-sm text-slate-600">
            Sent on WhatsApp between 08:00 and 19:00, once per tenant for each step. Tenants with nothing to
            pay are skipped.
          </p>
        </div>
        <Pill tone={saved.ladderEnabled ? "good" : "neutral"}>{saved.ladderEnabled ? "On" : "Off"}</Pill>
      </div>
      <div className="mt-3 divide-y divide-hairline">
        <div className={step}>
          {toggle("ladderEnabled", "Run the reminders automatically")}
          <p className="text-sm text-slate-600">
            Each plot&apos;s own due day, or the agency&apos;s {ordinal(form.rentDueDay)}.{" "}
            <a className="font-semibold text-accent underline" href="/settings/payments#commission">
              Change
            </a>
          </p>
        </div>
        <div className={step}>
          {toggle("preDueEnabled", "Remind before the due date")}
          {number("preDueDays", 1, 14, "Days before", form.preDueEnabled)}
        </div>
        <div className={step}>
          {toggle("overdueEnabled", "Send an arrears notice after the due date")}
          {number("overdueDays", 1, 25, "Days after", form.overdueEnabled)}
        </div>
        <div className="grid items-end gap-3 py-3 sm:grid-cols-[1fr_11rem_11rem]">
          {toggle("autoLockoutEnabled", "Add the lockout penalty automatically")}
          {number("lockoutDays", 1, 25, "Days after", form.autoLockoutEnabled)}
          {number("lockoutPenalty", 0, 100000, "Penalty (KES)", form.autoLockoutEnabled)}
        </div>
      </div>
      <p className="text-sm text-slate-600">
        {plansActive === 0
          ? "Tenants on a payment plan never get the automatic penalty. Set a plan from the unit's panel in the ledger."
          : `${plansActive} ${plansActive === 1 ? "tenant is" : "tenants are"} on a payment plan and will not get the automatic penalty.`}
      </p>
      {message ? (
        <p
          role={message.bad ? "alert" : "status"}
          className={`mt-3 text-sm font-medium ${message.bad ? "text-rose-700" : "text-emerald-800"}`}
        >
          {message.text}
        </p>
      ) : null}
      {canEdit ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <button className={primaryButton} disabled={Boolean(busy) || !dirty}>
            {busy === "save" ? "Saving…" : "Save settings"}
          </button>
          <button
            type="button"
            className={quietButton}
            disabled={Boolean(busy) || dirty || !saved.ladderEnabled}
            onClick={() => void run()}
          >
            <Play className="h-4 w-4" aria-hidden />
            {busy === "run" ? "Sending…" : "Send what is due now"}
          </button>
        </div>
      ) : null}
    </form>
  );
}
