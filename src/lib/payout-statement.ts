/**
 * Landlord payout statement for one plot and billing month.
 *
 * Until the payout is approved the figures are live. From approval onwards they
 * are the approved batch's figures, so a printed statement never changes.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies, landlordPayoutBatches } from "@/db/schema";
import { plotCollectionSnapshot } from "./collection-modes";
import { depositsHeldForPlot } from "./deposits-held";
import { formatKESDecimal, formatPeriodLabel, formatShortDate } from "./format";
import { roundMoney } from "./payment-allocation";
import { PdfWriter } from "./pdf";
import { listPlotExpenses, type PlotExpenseView } from "./plot-expenses";
import { eatDateISO } from "./time-eat";

export interface PayoutStatement {
  plotId: string;
  plotName: string;
  landlordName: string;
  landlordPhone: string;
  agencyName: string;
  agencyPhone: string;
  billingPeriod: string;
  periodLabel: string;
  collectionMode: string;
  /** `draft` figures are live; `approved` and `paid` figures are fixed. */
  status: string;
  batchId: string;
  payoutDueDate: string;
  grossRent: number;
  waterCollected: number;
  otherUtilitiesCollected: number;
  utilitiesRemitted: boolean;
  commissionRate: number;
  commissionAmount: number;
  expenses: PlotExpenseView[];
  /** Expense entered as one figure on the payout itself, without an item. */
  otherExpenses: number;
  expensesTotal: number;
  netRemittance: number;
  /** Deductions beyond the money collected this month. */
  shortfall: number;
  /** Collected for this month after the payout was approved. */
  collectedAfterApproval: number;
  depositsHeld: number;
  referenceCode: string;
  payoutRail: string;
  paidDate: string;
  approvedByName: string;
}

export async function loadPayoutStatement(input: {
  agencyId: string;
  plotId: string;
  billingPeriod: string;
}): Promise<PayoutStatement | null> {
  const snapshot = await plotCollectionSnapshot(input);
  if (!snapshot) return null;
  const [[agency], [batch], approvedExpenses, deposits] = await Promise.all([
    db.select().from(agencies).where(eq(agencies.id, input.agencyId)).limit(1),
    db
      .select()
      .from(landlordPayoutBatches)
      .where(
        and(
          eq(landlordPayoutBatches.agencyId, input.agencyId),
          eq(landlordPayoutBatches.plotId, input.plotId),
          eq(landlordPayoutBatches.billingPeriod, input.billingPeriod)
        )
      )
      .limit(1),
    listPlotExpenses({
      agencyId: input.agencyId,
      plotIds: [input.plotId],
      billingPeriod: input.billingPeriod,
      status: "approved",
    }),
    depositsHeldForPlot(input.agencyId, input.plotId),
  ]);
  const fixed = batch && (batch.status === "approved" || batch.status === "paid") ? batch : null;
  const live = snapshot.payable;
  const expensesTotal = fixed ? fixed.expensesAmount : live.expensesAmount;
  const itemised = roundMoney(approvedExpenses.reduce((sum, item) => sum + item.amount, 0));
  const grossRent = fixed ? fixed.rentCollected : live.rentCollected;
  const water = fixed ? fixed.waterCollected : snapshot.waterCollected;
  const otherUtilities = fixed ? fixed.otherUtilitiesCollected : snapshot.otherUtilitiesCollected;
  const remitted = fixed ? fixed.utilitiesRemitted : snapshot.remitUtilities;
  const commission = fixed ? fixed.commissionAmount : live.commissionAmount;
  const base = grossRent + (remitted ? water + otherUtilities : 0);

  return {
    plotId: snapshot.plotId,
    plotName: snapshot.plotName,
    landlordName: fixed?.landlordName || snapshot.landlordName,
    landlordPhone: snapshot.landlordPhone,
    agencyName: agency?.name ?? "",
    agencyPhone: agency?.phone ?? "",
    billingPeriod: input.billingPeriod,
    periodLabel: formatPeriodLabel(input.billingPeriod),
    collectionMode: snapshot.collectionMode,
    status: batch?.status ?? "draft",
    batchId: batch?.id ?? "",
    payoutDueDate: fixed?.payoutDueDate || snapshot.payoutDueDate,
    grossRent,
    waterCollected: water,
    otherUtilitiesCollected: otherUtilities,
    utilitiesRemitted: remitted,
    commissionRate: fixed ? fixed.commissionRate : live.commissionRate,
    commissionAmount: commission,
    expenses: approvedExpenses,
    otherExpenses: Math.max(roundMoney(expensesTotal - itemised), 0),
    expensesTotal,
    netRemittance: fixed ? fixed.netLandlordPayable : live.netLandlordPayable,
    shortfall: Math.max(roundMoney(commission + expensesTotal - base), 0),
    collectedAfterApproval: fixed
      ? Math.max(roundMoney(live.grossCollected - fixed.grossCollected), 0)
      : 0,
    depositsHeld: fixed ? fixed.depositsHeldSnapshot : deposits.total,
    referenceCode: batch?.referenceCode ?? "",
    payoutRail: batch?.payoutRail ?? "",
    paidDate: batch?.status === "paid" ? batch.paidAt.slice(0, 10) : "",
    approvedByName: fixed?.approvedByName ?? "",
  };
}

export const DEPOSIT_TRUST_NOTE =
  "Tenant security deposits are held in trust for the tenants. They are not landlord income and are not part of this payout.";

function statusLine(statement: PayoutStatement): string {
  if (statement.status === "paid") {
    return `Paid ${formatShortDate(statement.paidDate)}, ref ${statement.referenceCode}`;
  }
  if (statement.status === "approved") return "Approved, awaiting payment";
  return "Draft, not yet approved";
}

/** Plain-text summary for sharing on WhatsApp. */
export function payoutSummaryText(statement: PayoutStatement): string {
  const utilities = statement.waterCollected + statement.otherUtilitiesCollected;
  return [
    `*${statement.agencyName} - Landlord Payout Statement*`,
    `${statement.landlordName}, ${statement.plotName}`,
    `Month: ${statement.periodLabel}`,
    "",
    `Rent collected: ${formatKESDecimal(statement.grossRent)}`,
    utilities > 0
      ? `Water and utilities: ${formatKESDecimal(utilities)}${statement.utilitiesRemitted ? "" : " (kept to pay utility bills)"}`
      : "",
    `Commission (${statement.commissionRate}%): -${formatKESDecimal(statement.commissionAmount)}`,
    statement.expensesTotal > 0
      ? `Approved expenses: -${formatKESDecimal(statement.expensesTotal)}`
      : "",
    `*Net remittance: ${formatKESDecimal(statement.netRemittance)}*`,
    statusLine(statement),
    statement.status === "paid" ? "" : `Payout date: ${formatShortDate(statement.payoutDueDate)}`,
    "",
    `Tenant deposits held in trust (not part of this payout): ${formatKESDecimal(statement.depositsHeld)}`,
  ]
    .filter((line, index, all) => line !== "" || all[index - 1] !== "")
    .join("\n")
    .trim();
}

export async function payoutStatementPdf(
  statement: PayoutStatement
): Promise<{ bytes: Uint8Array; filename: string }> {
  const money = (value: number) => formatKESDecimal(value);
  const pdf = await PdfWriter.create(
    `Payout statement ${statement.plotName} ${statement.billingPeriod}`,
    `${statement.agencyName} · Payout statement · Generated ${formatShortDate(eatDateISO())}`
  );
  pdf.header({
    name: statement.agencyName,
    contact: statement.agencyPhone,
    title: "LANDLORD PAYOUT STATEMENT",
    subtitle: statement.periodLabel,
  });
  pdf.facts([
    ["Landlord", statement.landlordName],
    ["Plot", statement.plotName],
    ["Payout date", formatShortDate(statement.payoutDueDate)],
    ["Status", statusLine(statement)],
    ...(statement.approvedByName
      ? ([["Approved by", statement.approvedByName]] as Array<[string, string]>)
      : []),
  ]);
  pdf.heading("Collections");
  pdf.row(`Gross rent collected for ${statement.periodLabel}`, money(statement.grossRent), {
    note: "Approved payments only. Voided payments and deposits are excluded.",
  });
  const utilityNote = statement.utilitiesRemitted
    ? "Passed on in full. No commission is charged on it."
    : "Kept by the agency to pay the utility bills. Not in the net remittance.";
  pdf.row("Water collected", money(statement.waterCollected), { note: utilityNote });
  if (statement.otherUtilitiesCollected > 0) {
    pdf.row("Electricity and other charges collected", money(statement.otherUtilitiesCollected), {
      note: utilityNote,
    });
  }
  pdf.heading("Deductions");
  pdf.row(
    `Management commission (${statement.commissionRate}% of rent)`,
    `-${money(statement.commissionAmount)}`
  );
  for (const expense of statement.expenses) {
    pdf.row(expense.description, `-${money(expense.amount)}`, {
      note: [
        expense.category,
        expense.unitNumber ? `Unit ${expense.unitNumber}` : "",
        formatShortDate(expense.expenseDate),
        expense.hasReceipt ? "receipt on file" : "no receipt attached",
      ]
        .filter(Boolean)
        .join(" · "),
    });
  }
  if (statement.otherExpenses > 0) {
    pdf.row("Other approved expenses", `-${money(statement.otherExpenses)}`);
  }
  pdf.total("Net remittance to landlord", money(statement.netRemittance));
  if (statement.shortfall > 0) {
    pdf.paragraph(
      `Deductions exceed this month's collections by ${money(statement.shortfall)}. This amount has not been recovered in this payout.`
    );
  }
  if (statement.collectedAfterApproval > 0) {
    pdf.paragraph(
      `${money(statement.collectedAfterApproval)} was collected for ${statement.periodLabel} after this payout was approved and is not included above.`
    );
  }
  pdf.box(
    "Tenant deposits held in escrow / trust",
    money(statement.depositsHeld),
    DEPOSIT_TRUST_NOTE,
    "amber"
  );
  return {
    bytes: await pdf.bytes(),
    filename: `payout-${statement.plotName}-${statement.billingPeriod}.pdf`,
  };
}
