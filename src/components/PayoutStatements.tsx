"use client";

import React, { useCallback, useEffect, useState } from "react";
import { FileDown, MessageCircle } from "lucide-react";
import { formatKESDecimal, formatShortDate } from "@/lib/format";
import { toWhatsAppMsisdn } from "@/lib/phone";
import type { PayoutStatement } from "@/lib/payout-statement";
import type { PlotExpenseView } from "@/lib/plot-expenses";
import { EXPENSE_LABELS, ExpenseForm } from "./ExpenseForm";
import {
  Field,
  MoneyRow,
  Pill,
  api,
  card,
  errorText,
  field,
  primaryButton,
  quietButton,
  type PillTone,
} from "./ui-kit";

const STATUS: Record<string, { label: string; tone: PillTone }> = {
  draft: { label: "Draft", tone: "neutral" },
  pending_approval: { label: "Awaiting approval", tone: "warn" },
  approved: { label: "Approved, not yet paid", tone: "warn" },
  paid: { label: "Paid", tone: "good" },
  rejected: { label: "Returned for review", tone: "bad" },
};

interface Props {
  plots: Array<{ id: string; name: string; landlordName: string }>;
  initialPlotId?: string;
  period: string;
  /** Set for a landlord token link; the session APIs are used otherwise. */
  token?: string;
  /** Landlords read the statement; only the office acts on it. */
  readOnly?: boolean;
  canApprove?: boolean;
  units?: Array<{ id: string; plotId: string; label: string }>;
  onChanged?: () => void;
}

/** Monthly payout statement for one plot, with the office's payout actions. */
export function PayoutStatements({
  plots,
  initialPlotId,
  period: initialPeriod,
  token,
  readOnly = false,
  canApprove = false,
  units,
  onChanged,
}: Props) {
  const [plotId, setPlotId] = useState(initialPlotId || (plots[0]?.id ?? ""));
  const [period, setPeriod] = useState(initialPeriod);
  const [statement, setStatement] = useState<PayoutStatement | null>(null);
  const [summary, setSummary] = useState("");
  const [waiting, setWaiting] = useState<PlotExpenseView[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [addingExpense, setAddingExpense] = useState(false);
  const [reference, setReference] = useState("");
  const [paidDate, setPaidDate] = useState("");
  const [rail, setRail] = useState("bank");

  const base = token
    ? `/api/portal/${encodeURIComponent(token)}/payout-statement`
    : "/api/payouts/statement";
  const query = `plotId=${encodeURIComponent(plotId)}&period=${period}`;

  const load = useCallback(async () => {
    if (!plotId || !period) return;
    try {
      const [data, expenses] = await Promise.all([
        api<{ statement: PayoutStatement; summaryText: string }>(`${base}?${query}`),
        readOnly
          ? Promise.resolve({ expenses: [] as PlotExpenseView[] })
          : api<{ expenses: PlotExpenseView[] }>(`/api/expenses?${query}&status=pending`),
      ]);
      setStatement(data.statement);
      setSummary(data.summaryText);
      setWaiting(expenses.expenses);
      setError("");
    } catch (err) {
      setStatement(null);
      setError(errorText(err));
    }
  }, [base, query, plotId, period, readOnly]);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  const run = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key);
    setError("");
    let failure = "";
    try {
      await work();
    } catch (err) {
      failure = errorText(err);
    }
    // Reload either way: a refused action usually means the figures moved.
    await load();
    if (failure) setError(failure);
    else onChanged?.();
    setBusy("");
  };
  const payout = (body: Record<string, unknown>) =>
    api("/api/payouts", { method: "POST", body: JSON.stringify({ billingPeriod: period, ...body }) });
  const receiptUrl = (id: string) =>
    token
      ? `/api/portal/${encodeURIComponent(token)}/expenses?receipt=${encodeURIComponent(id)}`
      : `/api/expenses/${encodeURIComponent(id)}/receipt`;

  if (plots.length === 0) {
    return <p className={`${card} text-sm text-slate-600`}>No plots to show yet.</p>;
  }
  const money = formatKESDecimal;
  const status = STATUS[statement?.status ?? "draft"] ?? STATUS.draft;
  const direct = statement?.collectionMode === "direct_to_landlord";
  const editable = statement?.status !== "approved" && statement?.status !== "paid";
  const shareNumber = readOnly ? "" : toWhatsAppMsisdn(statement?.landlordPhone ?? "");

  return (
    <section className="space-y-4" aria-label="Landlord payout statement">
      <div className={`${card} flex flex-wrap items-end gap-3`}>
        <div className="min-w-48 flex-1">
          <Field label="Plot">
            <select className={field} value={plotId} onChange={(e) => setPlotId(e.target.value)}>
              {plots.map((plot) => (
                <option key={plot.id} value={plot.id}>
                  {plot.name} · {plot.landlordName}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="w-44">
          <Field label="Month">
            <input
              className={field}
              type="month"
              value={period}
              onChange={(e) => e.target.value && setPeriod(e.target.value)}
            />
          </Field>
        </div>
        {statement ? (
          <div className="flex flex-wrap gap-2">
            <a className={quietButton} href={`${base}?${query}&format=pdf`} download>
              <FileDown className="h-4 w-4" aria-hidden /> A4 PDF
            </a>
            <a
              className={quietButton}
              href={`https://wa.me/${shareNumber}?text=${encodeURIComponent(summary)}`}
              target="_blank"
              rel="noreferrer"
            >
              <MessageCircle className="h-4 w-4" aria-hidden /> Share on WhatsApp
            </a>
          </div>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </p>
      ) : null}

      {statement ? (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div className={card}>
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-hairline pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">{statement.landlordName}</h3>
                <p className="text-sm text-slate-600">
                  {statement.plotName} · {statement.periodLabel}
                </p>
              </div>
              <div className="text-right">
                <Pill tone={status.tone}>{status.label}</Pill>
                <p className="mt-1 text-xs text-slate-500">
                  {statement.status === "paid"
                    ? `${formatShortDate(statement.paidDate)} · ${statement.referenceCode}`
                    : `Payout date ${formatShortDate(statement.payoutDueDate)}`}
                </p>
              </div>
            </div>
            <div className="divide-y divide-hairline">
              <MoneyRow
                label="Gross rent collected"
                note="Voided payments and deposits are excluded."
                value={money(statement.grossRent)}
              />
              <MoneyRow
                label="Water collected"
                note={statement.utilitiesRemitted ? "Passed on without commission." : "Kept by the agency for utility bills."}
                value={money(statement.waterCollected)}
              />
              {statement.otherUtilitiesCollected > 0 ? (
                <MoneyRow label="Electricity and other charges" value={money(statement.otherUtilitiesCollected)} />
              ) : null}
              <MoneyRow
                label={`Commission (${statement.commissionRate}% of rent)`}
                value={`-${money(statement.commissionAmount)}`}
              />
              {statement.expenses.map((expense) => (
                <MoneyRow
                  key={expense.id}
                  label={
                    <>
                      {expense.description}
                      {expense.hasReceipt ? (
                        <a
                          className="ml-2 text-xs font-semibold text-accent underline"
                          href={receiptUrl(expense.id)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          View receipt
                        </a>
                      ) : null}
                    </>
                  }
                  note={[
                    EXPENSE_LABELS[expense.category] ?? expense.category,
                    expense.unitNumber ? `Unit ${expense.unitNumber}` : "",
                    formatShortDate(expense.expenseDate),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  value={`-${money(expense.amount)}`}
                />
              ))}
              {statement.otherExpenses > 0 ? (
                <MoneyRow label="Other approved expenses" value={`-${money(statement.otherExpenses)}`} />
              ) : null}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-forest px-4 py-3 text-white">
              <span className="text-sm font-semibold">
                {direct ? "Landlord's net after commission" : "Net remittance"}
              </span>
              <span className="num text-xl font-bold">{money(statement.netRemittance)}</span>
            </div>
            {direct ? (
              <p className="mt-2 text-sm text-slate-600">
                Rent on this plot goes straight to the landlord, so the agency has nothing to pay out.
              </p>
            ) : null}
            {statement.shortfall > 0 ? (
              <p className="mt-2 text-sm text-rose-700">
                Deductions exceed collections by {money(statement.shortfall)}. That amount is not
                recovered in this payout.
              </p>
            ) : null}
            {statement.collectedAfterApproval > 0 ? (
              <p className="mt-2 text-sm text-amber-800">
                {money(statement.collectedAfterApproval)} came in for this month after approval and is
                not included.
              </p>
            ) : null}
          </div>

          <div className="space-y-4">
            <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4">
              <h3 className="text-sm font-bold text-amber-950">Deposits held in trust</h3>
              <p className="num mt-1 text-xl font-bold text-amber-950">{money(statement.depositsHeld)}</p>
              <p className="mt-1 text-xs text-amber-900">
                This money belongs to the tenants. It is never part of a payout.
              </p>
            </div>

            {!readOnly && canApprove && !direct ? (
              <div className={card}>
                <h3 className="text-sm font-bold text-slate-900">Payout</h3>
                {statement.status === "paid" ? (
                  <p className="mt-1 text-sm text-slate-600">
                    Paid on {formatShortDate(statement.paidDate)}. Reference {statement.referenceCode}.
                  </p>
                ) : statement.status === "approved" ? (
                  <form
                    className="mt-3 space-y-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void run("paid", () =>
                        payout({
                          action: "mark_paid",
                          batchId: statement.batchId,
                          referenceCode: reference,
                          paidDate: paidDate || undefined,
                          payoutRail: rail,
                        })
                      );
                    }}
                  >
                    <Field label="Paid through">
                      <select className={field} value={rail} onChange={(e) => setRail(e.target.value)}>
                        <option value="bank">Bank transfer</option>
                        <option value="paybill">M-Pesa</option>
                        <option value="cash">Cash</option>
                      </select>
                    </Field>
                    <Field label="M-Pesa or bank reference">
                      <input
                        className={`${field} num`}
                        required
                        minLength={3}
                        maxLength={60}
                        value={reference}
                        onChange={(e) => setReference(e.target.value.toUpperCase())}
                      />
                    </Field>
                    <Field label="Date paid (today if left empty)">
                      <input className={field} type="date" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
                    </Field>
                    <button className={`${primaryButton} w-full`} disabled={Boolean(busy)}>
                      {busy === "paid" ? "Saving…" : "Mark as paid"}
                    </button>
                    <button
                      type="button"
                      className={`${quietButton} w-full`}
                      disabled={Boolean(busy)}
                      onClick={() =>
                        void run("reopen", () =>
                          payout({ action: "reject", batchId: statement.batchId, reason: "Reopened for review" })
                        )
                      }
                    >
                      Reopen for changes
                    </button>
                  </form>
                ) : (
                  <>
                    <p className="mt-1 text-sm text-slate-600">
                      Approving fixes these figures for the statement.
                    </p>
                    <button
                      type="button"
                      className={`${primaryButton} mt-3 w-full`}
                      disabled={Boolean(busy)}
                      onClick={() =>
                        void run("approve", () =>
                          payout({ action: "approve", plotId, expectedNet: statement.netRemittance })
                        )
                      }
                    >
                      {busy === "approve" ? "Approving…" : "Approve payout"}
                    </button>
                  </>
                )}
              </div>
            ) : null}

            {!readOnly ? (
              <div className={card}>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900">Expenses</h3>
                  {editable ? (
                    <button type="button" className={quietButton} onClick={() => setAddingExpense((v) => !v)}>
                      {addingExpense ? "Close" : "Add expense"}
                    </button>
                  ) : null}
                </div>
                {addingExpense && editable ? (
                  <div className="mt-3">
                    <ExpenseForm
                      key={`${plotId}-${period}`}
                      endpoint="/api/expenses"
                      plots={plots.filter((plot) => plot.id === plotId)}
                      units={units}
                      period={period}
                      onSaved={() => {
                        setAddingExpense(false);
                        void load();
                      }}
                    />
                  </div>
                ) : null}
                {waiting.length === 0 ? (
                  <p className="mt-2 text-sm text-slate-500">No expenses are waiting for approval.</p>
                ) : (
                  <ul className="mt-2 divide-y divide-hairline">
                    {waiting.map((expense) => (
                      <li key={expense.id} className="py-3 text-sm">
                        <div className="flex justify-between gap-3">
                          <span className="text-slate-800">{expense.description}</span>
                          <span className="num font-semibold">{money(expense.amount)}</span>
                        </div>
                        <p className="text-xs text-slate-500">
                          {expense.submittedByName}
                          {expense.hasReceipt ? (
                            <a
                              className="ml-2 font-semibold text-accent underline"
                              href={receiptUrl(expense.id)}
                              target="_blank"
                              rel="noreferrer"
                            >
                              View receipt
                            </a>
                          ) : (
                            " · no receipt"
                          )}
                        </p>
                        {canApprove ? (
                          <div className="mt-2 flex gap-2">
                            {(["approve", "reject"] as const).map((decision) => (
                              <button
                                key={decision}
                                type="button"
                                className={quietButton}
                                disabled={Boolean(busy)}
                                onClick={() =>
                                  void run(expense.id, () =>
                                    api("/api/expenses", {
                                      method: "PATCH",
                                      body: JSON.stringify({ id: expense.id, decision }),
                                    })
                                  )
                                }
                              >
                                {decision === "approve" ? "Approve" : "Reject"}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
        </div>
      ) : error ? null : (
        <div className={`${card} h-64 animate-pulse`} aria-label="Loading statement" />
      )}
    </section>
  );
}
