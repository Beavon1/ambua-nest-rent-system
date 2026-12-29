"use client";

import React, { useCallback, useEffect, useState } from "react";
import { FileDown, MessageCircle } from "lucide-react";
import { formatKESDecimal, formatShortDate } from "@/lib/format";
import { toWhatsAppMsisdn } from "@/lib/phone";
import type { PayoutStatement } from "@/lib/payout-statement";
import type { PlotExpenseView } from "@/lib/plot-expenses";
import { EXPENSE_LABELS, ExpenseForm } from "./ExpenseForm";
import { FLAG, SettlementBoard } from "./SettlementBoard";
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
  approved: { label: "Approved", tone: "warn" },
  paid: { label: "Settled", tone: "good" },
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

/** Monthly settlement statement for one plot, with the office's actions. */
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
  const [amount, setAmount] = useState("");
  const [version, setVersion] = useState(0);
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
    setVersion((value) => value + 1);
    if (failure) setError(failure);
    else {
      setReference("");
      setAmount("");
      onChanged?.();
    }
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
  const windowText = !statement
    ? ""
    : statement.windowStart === statement.windowEnd
      ? formatShortDate(statement.windowEnd)
      : `${formatShortDate(statement.windowStart)} to ${formatShortDate(statement.windowEnd)}`;
  const flag = statement ? FLAG[statement.flag] : FLAG.upcoming;
  const minus = direct ? "" : "-";
  const agency = statement?.agencyName ?? "";
  // Repair routing (migration 0032): landlord_direct lines are information only,
  // deduct_from_remittance lines reduce the payout, agency_advance lines are
  // reimbursed to the agency. `statement.amount` never includes them.
  const repairs = statement?.repairs;
  const repairLines = repairs?.lines ?? [];
  const billedTotal = statement
    ? direct
      ? repairs && repairs.hasActivity
        ? repairs.claimAfterRepairs
        : statement.amount
      : repairs && repairs.hasActivity
        ? repairs.netPayableAfterRepairs
        : statement.amount
    : 0;
  const editable = statement?.status !== "approved" && statement?.status !== "paid";
  const shareNumber = readOnly ? "" : toWhatsAppMsisdn(statement?.landlordPhone ?? "");

  return (
    <section className="space-y-4" aria-label="Landlord statements">
      {readOnly ? null : (
        <SettlementBoard
          period={initialPeriod}
          version={version}
          onOpen={(plot, month) => {
            setPlotId(plot);
            setPeriod(month);
            setAmount("");
            document.getElementById("statement")?.scrollIntoView({ behavior: "smooth" });
          }}
        />
      )}
      <div id="statement" className={`${card} flex scroll-mt-4 flex-wrap items-end gap-3`}>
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
                <h3 className="text-base font-bold text-slate-900">
                  {direct ? `Commission invoice due to ${agency}` : "Landlord payout statement"}
                </h3>
                <p className="text-sm text-slate-600">
                  {statement.landlordName} · {statement.plotName} · {statement.periodLabel}
                </p>
              </div>
              <div className="text-right">
                <span className="flex flex-wrap justify-end gap-1">
                  {statement.flag === "due" || statement.flag === "overdue" ? (
                    <Pill tone={flag.tone}>{flag.label}</Pill>
                  ) : null}
                  <Pill tone={status.tone}>{status.label}</Pill>
                </span>
                {statement.status === "paid" ? (
                  <p className="mt-1 text-xs text-slate-500">
                    {formatShortDate(statement.paidDate)} · {statement.referenceCode}
                  </p>
                ) : null}
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-b border-hairline py-3 text-sm sm:grid-cols-4">
              {(
                [
                  ["Rent due day", `${statement.rentDueDay} of each month`],
                  ["Commission", statement.commissionBasis],
                  [direct ? "Commission due" : "Remittance due", statement.dueWindow],
                  ["For this month", windowText],
                ] as const
              ).map(([term, value]) => (
                <div key={term}>
                  <dt className="text-xs text-slate-500">{term}</dt>
                  <dd className="font-semibold text-slate-900">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="divide-y divide-hairline">
              <MoneyRow
                label={direct ? "Rent received by the landlord" : "Gross rent collected"}
                note={
                  direct
                    ? "Tenants pay the landlord. The agency does not hold this money."
                    : "Voided payments and deposits are excluded."
                }
                value={money(statement.grossRent)}
              />
              {direct ? null : (
              <MoneyRow
                label="Water collected"
                note={statement.utilitiesRemitted ? "Passed on without commission." : "Kept by the agency for utility bills."}
                value={money(statement.waterCollected)}
              />
              )}
              {!direct && statement.otherUtilitiesCollected > 0 ? (
                <MoneyRow label="Electricity and other charges" value={money(statement.otherUtilitiesCollected)} />
              ) : null}
              <MoneyRow
                label={`${direct ? "Commission earned" : "Commission"} (${statement.commissionBasis})`}
                value={`${minus}${money(statement.commissionAmount)}`}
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
                    direct ? "Paid by the agency" : "",
                    EXPENSE_LABELS[expense.category] ?? expense.category,
                    expense.unitNumber ? `Unit ${expense.unitNumber}` : "",
                    formatShortDate(expense.expenseDate),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  value={`${minus}${money(expense.amount)}`}
                />
              ))}
              {statement.otherExpenses > 0 ? (
                <MoneyRow label="Other approved expenses" value={`${minus}${money(statement.otherExpenses)}`} />
              ) : null}
              {repairLines.map((line) => (
                <MoneyRow
                  key={line.ticketId}
                  label={`${line.title}${line.unitNumber ? ` · Unit ${line.unitNumber}` : ""}`}
                  note={[
                    line.categoryLabel,
                    line.vendorName,
                    line.date ? formatShortDate(line.date) : "",
                    line.effect === "informational"
                      ? "Landlord paid the fundi directly — information only, nothing deducted"
                      : line.effect === "deducted"
                        ? "Paid by the agency — deducted from this remittance"
                        : "Advanced by the agency — reimbursed beside commission",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  value={
                    line.effect === "informational" || (direct && line.effect === "deducted")
                      ? `— (${money(line.amount)})`
                      : direct
                        ? `+${money(line.amount)}`
                        : `-${money(line.amount)}`
                  }
                />
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-forest px-4 py-3 text-white">
              <span className="text-sm font-semibold">
                {direct
                  ? "Agency commission invoice / fee due from landlord"
                  : "Net remittance payable by agency to landlord"}
              </span>
              <span className="num text-xl font-bold">{money(billedTotal)}</span>
            </div>
            {repairs && repairs.hasActivity && repairs.note ? (
              <p className="mt-2 text-xs text-slate-500">{repairs.note}</p>
            ) : null}
            {statement.payments.map((payment) => (
              <MoneyRow
                key={payment.reference}
                label={`${direct ? "Received" : "Paid"} ${formatShortDate(payment.date)}`}
                note={`Ref ${payment.reference}`}
                value={`-${money(payment.amount)}`}
              />
            ))}
            {statement.settledAmount > 0 && statement.outstanding > 0 ? (
              <MoneyRow label="Balance" value={money(statement.outstanding)} strong />
            ) : null}
            {direct && statement.outstanding > 0 && statement.payAgencyTo ? (
              <p className="mt-2 text-sm text-slate-600">
                Pay {agency} on <strong className="num">{statement.payAgencyTo}</strong>, {windowText}.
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
              <h3 className="text-sm font-bold text-amber-950">
                {statement.collectionMode === "direct_to_landlord" ? "Deposits held by the landlord" : "Security deposits held in trust"}
              </h3>
              <p className="num mt-1 text-xl font-bold text-amber-950">{money(statement.depositsHeld)}</p>
              <p className="mt-1 text-xs text-amber-900">
                This money belongs to the tenants. It is never part of a {statement.collectionMode === "direct_to_landlord" ? "commission invoice" : "payout"}.
              </p>
            </div>

            {!readOnly && canApprove ? (
              <div className={card}>
                <h3 className="text-sm font-bold text-slate-900">
                  {statement.status !== "approved"
                    ? direct
                      ? "Commission invoice"
                      : "Payout"
                    : direct
                      ? "Record commission received from landlord"
                      : "Record remittance paid to landlord"}
                </h3>
                {statement.status === "paid" ? (
                  <p className="mt-1 text-sm text-slate-600">
                    {direct ? "Received" : "Paid"} on {formatShortDate(statement.paidDate)}. Reference{" "}
                    {statement.referenceCode}.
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
                          amount: Number(amount || statement.outstanding),
                          paidDate: paidDate || undefined,
                          payoutRail: rail,
                        })
                      );
                    }}
                  >
                    <Field label={direct ? "Received through" : "Paid through"}>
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
                    <Field label={direct ? "Amount received (KES)" : "Amount remitted (KES)"}>
                      <input
                        className={`${field} num`}
                        type="number"
                        inputMode="decimal"
                        min="0.01"
                        max={statement.outstanding}
                        step="0.01"
                        required
                        value={amount || statement.outstanding}
                        onChange={(e) => setAmount(e.target.value)}
                      />
                    </Field>
                    <Field label={`Date ${direct ? "received" : "paid"} (today if left empty)`}>
                      <input className={field} type="date" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
                    </Field>
                    <button className={`${primaryButton} w-full`} disabled={Boolean(busy)}>
                      {busy === "paid" ? "Saving…" : direct ? "Record commission received" : "Record remittance paid"}
                    </button>
                    {statement.settledAmount > 0 ? null : (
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
                    )}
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
                          payout({ action: "approve", plotId, expectedNet: statement.amount })
                        )
                      }
                    >
                      {busy === "approve" ? "Approving…" : direct ? "Approve invoice" : "Approve payout"}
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
