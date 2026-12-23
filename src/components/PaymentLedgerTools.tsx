"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, Plus, Trash2 } from "lucide-react";
import type { PaymentItem, TenantLedgerItem } from "@/lib/types";
import type { DuplicatePaymentGroup } from "@/lib/payment-adjustments";
import { formatKES, formatPeriodLabel, formatShortDate } from "@/lib/format";
import {
  ALLOCATION_CATEGORIES,
  paymentGroupId,
  roundMoney,
  validateAllocations,
  type AllocationCategory,
} from "@/lib/payment-allocation";
import { DialogError, LedgerDialog, ReasonField, readJson } from "./LedgerDialog";
import { Field, field, primaryButton, quietButton } from "./ui-kit";

interface DraftLine {
  key: string;
  category: AllocationCategory;
  amount: string;
  billingPeriod: string;
}

let draftSeq = 0;
const draftLine = (line: Omit<DraftLine, "key">): DraftLine => ({
  ...line,
  key: `line-${(draftSeq += 1)}`,
});

/** What the transaction is allocated to today, one line per category. */
function currentLines(rows: PaymentItem[]): DraftLine[] {
  return rows.flatMap((row) => {
    const deposit = row.depositAmount ?? 0;
    const water = row.waterAmount ?? 0;
    const power = row.powerAmount ?? 0;
    const rent = (row.rentAmount ?? 0) + (row.penaltyAmount ?? 0);
    const parts: Array<[AllocationCategory, number]> = [
      ["rent", rent],
      ["deposit", deposit],
      ["water", water],
      ["other", power],
    ];
    const known = parts.filter(([, amount]) => amount > 0);
    const sum = roundMoney(known.reduce((total, [, amount]) => total + amount, 0));
    if (known.length === 0 || sum !== roundMoney(row.amount)) {
      const type = row.chargeType ?? "rent";
      const category =
        type === "deposit" || type === "water" || type === "other"
          ? type
          : type === "power"
            ? "other"
            : "rent";
      return [
        draftLine({ category, amount: String(row.amount), billingPeriod: row.billingPeriod }),
      ];
    }
    return known.map(([category, amount]) =>
      draftLine({ category, amount: String(amount), billingPeriod: row.billingPeriod })
    );
  });
}

interface EditPaymentProps {
  payment: PaymentItem;
  payments: PaymentItem[];
  tenants: TenantLedgerItem[];
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
}

const EDIT_TABS = [
  { id: "split", label: "Edit or split" },
  { id: "reassign", label: "Reassign plot / unit" },
] as const;
export type EditPaymentTab = (typeof EDIT_TABS)[number]["id"];

/** Split a payment, change what it paid for, or move it to the right unit. */
export function EditPaymentModal({ initialTab = "split", ...props }: EditPaymentProps & { initialTab?: EditPaymentTab }) {
  const { payment, onClose } = props;
  const [tab, setTab] = useState<EditPaymentTab>(initialTab);
  return (
    <LedgerDialog
      title="Edit payment"
      subtitle={`${payment.mpesaCode || payment.paymentMethod}, ${payment.tenantName}, Unit ${payment.unitNumber}, paid ${formatShortDate(payment.paymentDate)}`}
      onClose={onClose}
    >
      <div role="tablist" aria-label="Edit payment" className="grid grid-cols-2 gap-1 rounded-xl bg-group p-1">
        {EDIT_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={`min-h-10 rounded-lg px-2 text-sm font-semibold ${
              tab === item.id ? "bg-white text-forest shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {tab === "split" ? <SplitForm {...props} /> : <ReassignForm {...props} />}
    </LedgerDialog>
  );
}

function SplitForm({ payment, payments, onClose, onSaved }: EditPaymentProps) {
  const groupId = paymentGroupId(payment);
  const group = payments
    .filter((row) => paymentGroupId(row) === groupId)
    .sort((a, b) => Number(b.id === groupId) - Number(a.id === groupId));
  const total = roundMoney(group.reduce((sum, row) => sum + row.amount, 0));
  const [lines, setLines] = useState<DraftLine[]>(() => currentLines(group));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const allocations = lines.map((line) => ({
    category: line.category,
    amount: Number(line.amount) || 0,
    billingPeriod: line.billingPeriod,
  }));
  const allocated = roundMoney(allocations.reduce((sum, line) => sum + line.amount, 0));
  const left = roundMoney(total - allocated);
  const invalid = validateAllocations(allocations, total);

  const patch = (key: string, change: Partial<DraftLine>) =>
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...change } : line)));

  const addLine = () => {
    setLines((prev) => {
      const next = [...prev];
      let amount = left;
      // Nothing left over: halve the last line so the total still matches.
      if (amount <= 0) {
        const last = next[next.length - 1];
        const half = roundMoney(Math.floor((Number(last.amount) || 0) / 2));
        next[next.length - 1] = {
          ...last,
          amount: String(roundMoney((Number(last.amount) || 0) - half)),
        };
        amount = half;
      }
      const used = new Set(next.map((line) => line.category));
      next.push(
        draftLine({
          category: used.has("deposit") ? "rent" : "deposit",
          amount: String(amount),
          billingPeriod: next[next.length - 1].billingPeriod,
        })
      );
      return next;
    });
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (invalid) return setError(invalid);
    if (reason.trim().length < 5) return setError("Give a short reason for the audit trail.");
    setSaving(true);
    try {
      await readJson(
        await fetch(`/api/payments/${encodeURIComponent(payment.id)}/allocations`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ allocations, reason: reason.trim() }),
        }),
        "Could not save the allocations."
      );
      await onSaved(
        allocations.length > 1
          ? `Split ${formatKES(total)} into ${allocations.length} allocations.`
          : "Payment updated."
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the allocations.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3.5 py-3 text-sm">
        <span className="text-slate-600">Verified amount</span>
        <strong className="font-numeric text-slate-900">{formatKES(total)}</strong>
      </div>

      <ul className="space-y-3">
        {lines.map((line, index) => (
          <li
            key={line.key}
            className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-[1fr_7rem_9.5rem_auto]"
          >
            <label className="text-[11px] font-semibold text-slate-600">
              Category
              <select
                value={line.category}
                onChange={(event) =>
                  patch(line.key, { category: event.target.value as AllocationCategory })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-semibold text-slate-900"
              >
                {ALLOCATION_CATEGORIES.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[11px] font-semibold text-slate-600">
              Amount
              <input
                type="number"
                min="0"
                step="any"
                inputMode="decimal"
                value={line.amount}
                onChange={(event) => patch(line.key, { amount: event.target.value })}
                className="font-numeric mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-xs font-semibold text-slate-900"
              />
            </label>
            <label className="text-[11px] font-semibold text-slate-600">
              Billing month
              <input
                type="month"
                value={line.billingPeriod}
                onChange={(event) => patch(line.key, { billingPeriod: event.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-xs font-semibold text-slate-900"
              />
            </label>
            <button
              type="button"
              disabled={lines.length === 1}
              onClick={() => setLines((prev) => prev.filter((item) => item.key !== line.key))}
              aria-label={`Remove allocation ${index + 1}`}
              className="self-end justify-self-end rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={addLine}
          disabled={lines.length >= 12}
          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" />
          Split into another allocation
        </button>
        <p
          aria-live="polite"
          className={`font-numeric text-xs font-bold ${left === 0 ? "text-emerald-800" : "text-red-700"}`}
        >
          {left === 0
            ? "Allocations match the total"
            : left > 0
              ? `${formatKES(left)} still to allocate`
              : `${formatKES(-left)} too much`}
        </p>
      </div>

      <ReasonField
        value={reason}
        onChange={setReason}
        placeholder="e.g. Tenant paid deposit and January rent together"
      />
      <DialogError text={error} />
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving || Boolean(invalid)}
          className="inline-flex items-center gap-2 rounded-xl bg-forest px-5 py-2.5 text-sm font-semibold text-white hover:bg-collected disabled:opacity-50"
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          {lines.length > 1 ? "Save split" : "Save changes"}
        </button>
      </div>
    </form>
  );
}

interface SentMessage {
  outcome: string;
  error: string;
  waLink: string;
}
interface ReassignReply {
  total: number;
  from: { tenantName: string; unitNumber: string; plotName: string };
  to: { tenantName: string; unitNumber: string; plotName: string };
  warnings: string[];
  correction: SentMessage | null;
  receipt: SentMessage | null;
}

/** Moves a payment that was posted to the wrong unit, code and all. */
function ReassignForm({ payment, payments, tenants, onClose, onSaved }: EditPaymentProps) {
  const groupId = paymentGroupId(payment);
  // Split lines on this unit move together, the same as on the server.
  const total = roundMoney(
    payments
      .filter((row) => paymentGroupId(row) === groupId && row.tenantId === payment.tenantId)
      .reduce((sum, row) => sum + row.amount, 0)
  );
  const units = tenants.filter(
    (row) => (row.status === "active" || row.status === "notice") && row.id !== payment.tenantId
  );
  const plots = [...new Map(units.map((row) => [row.plotId, row.plotName]))];
  const [plotId, setPlotId] = useState(
    plots.some(([id]) => id === payment.plotId) ? payment.plotId : (plots[0]?.[0] ?? "")
  );
  const [unitId, setUnitId] = useState("");
  const [reason, setReason] = useState("");
  const [notifyOriginal, setNotifyOriginal] = useState(false);
  const [sendReceipt, setSendReceipt] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<ReassignReply | null>(null);
  const target = units.find((row) => row.id === unitId);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (!target) return setError("Choose the correct unit.");
    if (reason.trim().length < 5) return setError("Give a short reason for the audit trail.");
    setSaving(true);
    try {
      const reply = await readJson<ReassignReply>(
        await fetch(`/api/payments/${encodeURIComponent(payment.id)}/reassign`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fromTenantId: payment.tenantId,
            toTenantId: target.id,
            reason: reason.trim(),
            notifyOriginal,
            sendReceipt,
          }),
        }),
        "Could not move the payment."
      );
      const unsent = [reply.correction, reply.receipt].some((message) => message && message.outcome !== "sent");
      const stay = unsent || reply.warnings.length > 0;
      if (stay) setDone(reply);
      await onSaved(`Moved ${formatKES(reply.total)} to ${reply.to.tenantName}, Unit ${reply.to.unitNumber}.`);
      if (!stay) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not move the payment.");
    } finally {
      setSaving(false);
    }
  };

  if (done) {
    return (
      <div className="space-y-4 text-sm">
        <p className="font-semibold text-slate-900">
          {formatKES(done.total)} is now on {done.to.plotName}, Unit {done.to.unitNumber} ({done.to.tenantName}).
        </p>
        {done.warnings.map((warning) => (
          <p key={warning} className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-950">
            {warning}
          </p>
        ))}
        <MessageResult label={`Correction note to ${done.from.tenantName}`} message={done.correction} />
        <MessageResult label={`Receipt to ${done.to.tenantName}`} message={done.receipt} />
        <div className="flex justify-end">
          <button type="button" onClick={onClose} className={primaryButton}>
            Done
          </button>
        </div>
      </div>
    );
  }

  const checkbox = "flex min-h-11 items-start gap-3 py-2 text-sm text-slate-800";
  return (
    <form onSubmit={save} className="space-y-4">
      <div className="flex items-center justify-between gap-4 rounded-xl bg-slate-50 px-3.5 py-3 text-sm">
        <span className="text-slate-600">
          Now on {payment.plotName}, Unit {payment.unitNumber}
        </span>
        <strong className="num shrink-0 text-slate-900">{formatKES(total)}</strong>
      </div>
      {units.length === 0 ? (
        <p className="text-sm text-slate-600">There is no other unit with a current tenant to move it to.</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Correct plot">
              <select
                value={plotId}
                onChange={(event) => {
                  setPlotId(event.target.value);
                  setUnitId("");
                }}
                className={field}
              >
                {plots.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Correct unit and tenant">
              <select value={unitId} onChange={(event) => setUnitId(event.target.value)} className={field} required>
                <option value="">Choose a unit</option>
                {units
                  .filter((row) => row.plotId === plotId)
                  .map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.unitNumber}, {row.fullName}
                    </option>
                  ))}
              </select>
            </Field>
          </div>
          {target ? (
            <p className="text-sm text-slate-600">
              {target.fullName}{" "}
              {target.balanceForPeriod > 0
                ? `owes ${formatKES(target.balanceForPeriod)}`
                : target.balanceForPeriod < 0
                  ? `has ${formatKES(-target.balanceForPeriod)} in credit`
                  : "owes nothing"}{" "}
              before this move.
            </p>
          ) : null}
          <ReasonField value={reason} onChange={setReason} placeholder="Posted to A4 instead of B3" />
          <div>
            <label className={checkbox}>
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 shrink-0 accent-emerald-800"
                checked={notifyOriginal}
                onChange={(event) => setNotifyOriginal(event.target.checked)}
              />
              Send a WhatsApp correction note to {payment.tenantName}
            </label>
            <label className={checkbox}>
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 shrink-0 accent-emerald-800"
                checked={sendReceipt}
                onChange={(event) => setSendReceipt(event.target.checked)}
              />
              Send the WhatsApp receipt to {target ? target.fullName : "the correct tenant"}
            </label>
          </div>
        </>
      )}
      <DialogError text={error} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className={quietButton}>
          Cancel
        </button>
        <button type="submit" disabled={saving || !target} className={primaryButton}>
          {saving ? "Moving…" : "Move payment"}
        </button>
      </div>
    </form>
  );
}

function MessageResult({ label, message }: { label: string; message: SentMessage | null }) {
  if (!message) return null;
  const sent = message.outcome === "sent";
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-hairline p-3">
      <div className="min-w-0">
        <p className="text-slate-800">{label}</p>
        <p className={sent ? "text-emerald-800" : "text-slate-600"}>
          {sent ? "Sent" : message.waLink ? "Not sent automatically" : message.error || "Not sent"}
        </p>
      </div>
      {!sent && message.waLink ? (
        <a href={message.waLink} target="_blank" rel="noopener" className={quietButton}>
          Send in WhatsApp
        </a>
      ) : null}
    </div>
  );
}

/** Confirmation prompt with a mandatory reason. */
export function VoidPaymentModal({
  payment,
  payments,
  onClose,
  onSaved,
}: {
  payment: PaymentItem;
  payments: PaymentItem[];
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
}) {
  const groupId = paymentGroupId(payment);
  const group = payments.filter((row) => paymentGroupId(row) === groupId);
  const total = roundMoney(group.reduce((sum, row) => sum + row.amount, 0));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (reason.trim().length < 5) return setError("Give a short reason for the audit trail.");
    setSaving(true);
    try {
      await readJson(
        await fetch(`/api/payments/${encodeURIComponent(payment.id)}/void`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: reason.trim() }),
        }),
        "Could not void the payment."
      );
      await onSaved(`Voided ${formatKES(total)}. Balances are updated.`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not void the payment.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <LedgerDialog
      title="Void this payment?"
      subtitle={`${payment.tenantName}, Unit ${payment.unitNumber}`}
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-slate-700">
          <strong className="font-numeric">{formatKES(total)}</strong>{" "}
          {payment.mpesaCode && <>({payment.mpesaCode}) </>}
          paid {formatShortDate(payment.paymentDate)} will stop counting towards rent, deposit and
          landlord totals.
          {group.length > 1 && ` All ${group.length} allocations of this payment are voided together.`}{" "}
          The record stays in the voided list. This cannot be undone.
        </p>
        <ReasonField
          value={reason}
          onChange={setReason}
          placeholder="e.g. Duplicate of the caretaker's entry"
        />
        <DialogError text={error} />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50"
          >
            Keep payment
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-xl bg-red-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Void payment
          </button>
        </div>
      </form>
    </LedgerDialog>
  );
}

/**
 * "Duplicate Payments Check": a banner that appears only when something is
 * flagged, opening the review drawer.
 */
export function DuplicatePaymentsCheck({
  refreshKey,
  onChanged,
}: {
  /** Changes whenever the ledger was reloaded. */
  refreshKey: string;
  onChanged: (message: string) => Promise<void>;
}) {
  const [groups, setGroups] = useState<DuplicatePaymentGroup[] | null>(null);
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  const [busyKey, setBusyKey] = useState("");
  const [error, setError] = useState("");

  const scan = useCallback(async () => {
    try {
      const json = await readJson<{ groups: DuplicatePaymentGroup[] }>(
        await fetch("/api/payments/duplicates", { cache: "no-store" }),
        "Could not check for duplicates."
      );
      setGroups(json.groups);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not check for duplicates.");
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void scan(), 0);
    return () => clearTimeout(timer);
  }, [scan, refreshKey]);

  const cleanUp = async (group: DuplicatePaymentGroup) => {
    const keepId = keep[group.key] ?? group.keepId;
    setBusyKey(group.key);
    setError("");
    try {
      await readJson(
        await fetch("/api/payments/duplicates", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            key: group.key,
            keepId,
            reason:
              group.kind === "code"
                ? `Duplicate of transaction ${group.entries[0].mpesaCode}`
                : "Duplicate entry: same unit, amount and date",
          }),
        }),
        "Could not void the duplicates."
      );
      await onChanged("Duplicate voided. Balances are updated.");
      await scan();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not void the duplicates.");
    } finally {
      setBusyKey("");
    }
  };

  const count = groups?.length ?? 0;
  if (!count && !open && !error) return null;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3">
        <p className="flex items-center gap-2 text-sm text-amber-950">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {error && !count ? (
            error
          ) : (
            <span>
              <strong>Duplicate Payments Check:</strong> {count} possible duplicate
              {count === 1 ? "" : "s"} counted in your totals.
            </span>
          )}
        </p>
        <button
          type="button"
          onClick={() => (count ? setOpen(true) : void scan())}
          className="rounded-xl bg-amber-900 px-4 py-2 text-xs font-bold text-white hover:bg-amber-950"
        >
          {count ? "Review" : "Check again"}
        </button>
      </div>

      {open && (
        <LedgerDialog
          wide
          title="Duplicate Payments Check"
          subtitle="Choose the entry to keep. The others are voided with an audit note."
          onClose={() => setOpen(false)}
        >
          <DialogError text={error} />
          {count === 0 && (
            <p className="py-8 text-center text-sm text-slate-500">No duplicates left.</p>
          )}
          <ul className="space-y-4">
            {groups?.map((group) => {
              const keepId = keep[group.key] ?? group.keepId;
              return (
                <li key={group.key} className="rounded-xl border border-slate-200">
                  <p className="border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-bold text-slate-800">
                    {group.kind === "code"
                      ? `Same transaction code: ${group.entries[0].mpesaCode}`
                      : "Same unit, amount and date"}
                    {group.kind === "lookalike" &&
                      new Set(group.entries.map((entry) => entry.mpesaCode).filter(Boolean)).size >
                        1 && (
                        <span className="mt-0.5 block font-semibold text-amber-900">
                          The transaction codes are different, so these may be two real payments.
                          Check before you void one.
                        </span>
                      )}
                  </p>
                  <div className="divide-y divide-slate-100">
                    {group.entries.map((entry) => (
                      <label
                        key={entry.paymentId}
                        className="flex cursor-pointer items-start gap-3 px-3.5 py-3 text-xs hover:bg-slate-50"
                      >
                        <input
                          type="radio"
                          name={group.key}
                          checked={keepId === entry.paymentId}
                          onChange={() =>
                            setKeep((prev) => ({ ...prev, [group.key]: entry.paymentId }))
                          }
                          className="mt-0.5 h-4 w-4 accent-forest"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold text-slate-900">
                            {entry.tenantName}, Unit {entry.unitNumber}
                            {entry.tenantStatus === "vacant" && " (vacant)"}
                          </span>
                          <span className="block text-slate-500">
                            {entry.plotName} · {formatShortDate(entry.paymentDate)} ·{" "}
                            {formatPeriodLabel(entry.billingPeriod)}
                            {entry.mpesaCode && ` · ${entry.mpesaCode}`}
                            {entry.bankVerified && " · bank verified"}
                            {entry.createdByName && ` · by ${entry.createdByName}`}
                          </span>
                        </span>
                        <span className="text-right">
                          <span className="font-numeric block font-bold text-slate-900">
                            {formatKES(entry.amount)}
                          </span>
                          <span
                            className={
                              keepId === entry.paymentId
                                ? "font-semibold text-emerald-800"
                                : "font-semibold text-red-700"
                            }
                          >
                            {keepId === entry.paymentId ? "Keep" : "Void"}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                  <div className="flex justify-end border-t border-slate-100 px-3.5 py-2.5">
                    <button
                      type="button"
                      disabled={Boolean(busyKey)}
                      onClick={() => void cleanUp(group)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-red-800 disabled:opacity-50"
                    >
                      {busyKey === group.key && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Keep selected, void {group.entries.length - 1}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </LedgerDialog>
      )}
    </>
  );
}

/** Audit list of voided entries, collapsed by default. */
export function VoidedPaymentsList({ payments }: { payments: PaymentItem[] }) {
  if (payments.length === 0) return null;
  return (
    <details className="rounded-2xl border border-slate-200 bg-white">
      <summary className="cursor-pointer px-5 py-3.5 text-xs font-bold text-slate-700">
        Voided payments ({payments.length})
      </summary>
      <ul className="divide-y divide-slate-100 border-t border-slate-200">
        {payments.map((row) => (
          <li key={row.id} className="flex flex-wrap justify-between gap-2 px-5 py-3 text-xs">
            <span className="min-w-0">
              <span className="font-semibold text-slate-900">
                {row.tenantName}, Unit {row.unitNumber}
              </span>{" "}
              <span className="text-slate-500">
                {row.mpesaCode || row.paymentMethod} · {formatShortDate(row.paymentDate)}
              </span>
              <span className="mt-0.5 block text-slate-500">
                {row.voidReason || "No reason recorded"}
                {row.voidedByName && ` · ${row.voidedByName}`}
                {row.voidedAt && ` · ${new Date(row.voidedAt).toLocaleString("en-KE")}`}
              </span>
            </span>
            <span className="font-numeric font-bold text-slate-400 line-through">
              {formatKES(row.amount)}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
