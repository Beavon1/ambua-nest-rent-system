"use client";

import React, { useCallback, useEffect, useState } from "react";
import { formatKES } from "@/lib/format";
import type { PlotExpenseView } from "@/lib/plot-expenses";
import { ExpenseForm } from "./ExpenseForm";
import { Pill, api, card, quietButton } from "./ui-kit";

/** Caretaker submits a repair cost with its receipt; the agency approves it. */
export function CaretakerExpenses({
  token,
  plots,
  units,
  period,
}: {
  token: string;
  plots: Array<{ id: string; name: string }>;
  units: Array<{ id: string; plotId: string; label: string }>;
  period: string;
}) {
  const endpoint = `/api/portal/${encodeURIComponent(token)}/expenses`;
  const [open, setOpen] = useState(false);
  const [expenses, setExpenses] = useState<PlotExpenseView[]>([]);

  const load = useCallback(async () => {
    try {
      setExpenses((await api<{ expenses: PlotExpenseView[] }>(endpoint)).expenses.slice(0, 8));
    } catch {
      // The list is a convenience; the form still reports its own errors.
    }
  }, [endpoint]);
  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold text-slate-900">Repairs and expenses</h2>
          <p className="text-xs text-slate-500">
            Attach the receipt. The agency approves each one before it is deducted.
          </p>
        </div>
        <button type="button" className={quietButton} onClick={() => setOpen((value) => !value)}>
          {open ? "Close" : "Add expense"}
        </button>
      </div>
      {open ? (
        <div className="mt-3">
          <ExpenseForm
            endpoint={endpoint}
            plots={plots}
            units={units}
            period={period}
            onSaved={() => {
              setOpen(false);
              void load();
            }}
          />
        </div>
      ) : null}
      {expenses.length ? (
        <ul className="mt-3 divide-y divide-hairline border-t border-hairline">
          {expenses.map((expense) => (
            <li key={expense.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className="min-w-0 truncate text-slate-700">{expense.description}</span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="num font-semibold">{formatKES(expense.amount)}</span>
                <Pill
                  tone={
                    expense.status === "approved" ? "good" : expense.status === "rejected" ? "bad" : "warn"
                  }
                >
                  {expense.status === "pending" ? "Waiting" : expense.status}
                </Pill>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
