/**
 * Monthly landlord statement for one plot, in either collection mode: the
 * agency's remittance to the landlord, or its commission invoice to a landlord
 * who collects the rent.
 *
 * Until it is approved the figures are live. From approval onwards they are the
 * approved figures, so a printed statement never changes.
 */
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies, settlementPayments } from "@/db/schema";
import { plotCollectionSnapshot } from "./collection-modes";
import { depositsHeldForPlot } from "./deposits-held";
import { formatKESDecimal, formatPeriodLabel, formatShortDate } from "./format";
import { payToLabel } from "./pay-to";
import { roundMoney } from "./payment-allocation";
import { PdfWriter } from "./pdf";
import { listPlotExpenses, type PlotExpenseView } from "./plot-expenses";
import {
  collectionModeLabel,
  commissionBasis,
  commissionLabel,
  ordinal,
  settlementDaysLabel,
  settlementLabel,
  type CollectionMode,
  type SettlementFlag,
} from "./plot-terms";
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
  collectionMode: CollectionMode;
  collectionModeLabel: string;
  /** `draft` figures are live; `approved` and `paid` figures are fixed. */
  status: string;
  flag: SettlementFlag;
  batchId: string;
  /** "5th" */
  rentDueDay: string;
  /** "7.5%" or "KES 3,000 flat" */
  commissionLabel: string;
  /** "7.5% of rent collected" */
  commissionBasis: string;
  /** "15th–16th" */
  dueDays: string;
  /** "15th–16th of the following month" */
  dueWindow: string;
  windowStart: string;
  windowEnd: string;
  grossRent: number;
  waterCollected: number;
  otherUtilitiesCollected: number;
  utilitiesRemitted: boolean;
  commissionAmount: number;
  expenses: PlotExpenseView[];
  /** Expense entered as one figure on the statement itself, without an item. */
  otherExpenses: number;
  expensesTotal: number;
  /** Net remittance to the landlord, or total due to the agency. */
  amount: number;
  settledAmount: number;
  outstanding: number;
  payments: Array<{ reference: string; date: string; amount: number }>;
  /** Deductions beyond the money collected this month. */
  shortfall: number;
  /** Collected for this month after the statement was approved. */
  collectedAfterApproval: number;
  depositsHeld: number;
  /** Where the landlord sends the commission; empty when the agency collects. */
  payAgencyTo: string;
  referenceCode: string;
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
  const { batch, payable, terms } = snapshot;
  const fixed = batch && (batch.status === "approved" || batch.status === "paid") ? batch : null;
  const direct = snapshot.collectionMode === "direct_to_landlord";
  const [[agency], expenses, deposits, received] = await Promise.all([
    db.select().from(agencies).where(eq(agencies.id, input.agencyId)).limit(1),
    listPlotExpenses({
      agencyId: input.agencyId,
      plotIds: [input.plotId],
      billingPeriod: input.billingPeriod,
      status: "approved",
    }),
    depositsHeldForPlot(input.agencyId, input.plotId),
    batch
      ? db
          .select()
          .from(settlementPayments)
          .where(eq(settlementPayments.batchId, batch.id))
          .orderBy(asc(settlementPayments.paidDate), asc(settlementPayments.createdAt))
      : [],
  ]);
  const itemised = roundMoney(expenses.reduce((sum, item) => sum + item.amount, 0));

  return {
    plotId: snapshot.plotId,
    plotName: snapshot.plotName,
    landlordName: snapshot.landlordName,
    landlordPhone: snapshot.landlordPhone,
    agencyName: agency?.name ?? "",
    agencyPhone: agency?.phone ?? "",
    billingPeriod: input.billingPeriod,
    periodLabel: formatPeriodLabel(input.billingPeriod),
    collectionMode: snapshot.collectionMode,
    collectionModeLabel: collectionModeLabel(snapshot.collectionMode),
    status: snapshot.payoutStatus,
    flag: snapshot.flag,
    batchId: snapshot.payoutBatchId,
    rentDueDay: ordinal(terms.rentDueDay),
    commissionLabel: commissionLabel(payable),
    commissionBasis: commissionBasis(payable),
    dueDays: settlementDaysLabel(terms),
    dueWindow: settlementLabel(terms),
    windowStart: snapshot.windowStart,
    windowEnd: snapshot.windowEnd,
    grossRent: payable.rentCollected,
    waterCollected: snapshot.waterCollected,
    otherUtilitiesCollected: snapshot.otherUtilitiesCollected,
    utilitiesRemitted: snapshot.remitUtilities,
    commissionAmount: payable.commissionAmount,
    expenses,
    otherExpenses: Math.max(roundMoney(payable.expensesAmount - itemised), 0),
    expensesTotal: payable.expensesAmount,
    amount: snapshot.amount,
    settledAmount: snapshot.settledAmount,
    outstanding: snapshot.outstanding,
    payments: received.map((row) => ({
      reference: row.referenceCode,
      date: row.paidDate,
      amount: row.amount,
    })),
    shortfall: payable.shortfall,
    collectedAfterApproval: fixed
      ? Math.max(roundMoney(snapshot.live.grossCollected - fixed.grossCollected), 0)
      : 0,
    depositsHeld: fixed ? fixed.depositsHeldSnapshot : deposits.total,
    payAgencyTo: direct && agency ? payToLabel(agency) : "",
    referenceCode: snapshot.referenceCode,
    paidDate: snapshot.settledDate,
    approvedByName: snapshot.approvedByName,
  };
}

/** Every label that depends on who collects the rent, in one place. */
export function statementWording(
  statement: Pick<PayoutStatement, "collectionMode" | "agencyName">
): {
  title: string;
  total: string;
  deposits: string;
  depositsNote: string;
  verb: string;
} {
  return statement.collectionMode === "direct_to_landlord"
    ? {
        title: `Commission invoice due to ${statement.agencyName}`,
        total: "Agency commission invoice / fee due from landlord",
        deposits: "Tenant deposits recorded, held by the landlord",
        depositsNote:
          "Deposits on this plot are paid to the landlord, not to the agency. They are not part of this invoice.",
        verb: "Received",
      }
    : {
        title: "Landlord payout statement",
        total: "Net remittance payable by agency to landlord",
        deposits: "Security deposits held in trust",
        depositsNote:
          "Tenant security deposits are held in trust for the tenants. They are not landlord income and are not part of this payout.",
        verb: "Paid",
      };
}

/** "15 Jan 2027" or "15 Jan 2027 to 16 Jan 2027". */
export function windowDates(statement: Pick<PayoutStatement, "windowStart" | "windowEnd">): string {
  const start = formatShortDate(statement.windowStart);
  return statement.windowStart === statement.windowEnd
    ? start
    : `${start} to ${formatShortDate(statement.windowEnd)}`;
}

function statusLine(statement: PayoutStatement): string {
  const { verb } = statementWording(statement);
  if (statement.flag === "settled") {
    return `${verb} ${formatShortDate(statement.paidDate)}, ref ${statement.referenceCode}`;
  }
  const late = statement.flag === "overdue" ? "OVERDUE. " : statement.flag === "due" ? "Settlement due. " : "";
  if (statement.settledAmount > 0) {
    return `${late}${verb} ${formatKESDecimal(statement.settledAmount)} so far, balance ${formatKESDecimal(statement.outstanding)}`;
  }
  return `${late}${statement.status === "approved" ? "Approved, not yet settled" : "Draft, not yet approved"}`;
}

/** Plain-text summary for sharing on WhatsApp. */
export function payoutSummaryText(statement: PayoutStatement): string {
  const direct = statement.collectionMode === "direct_to_landlord";
  const words = statementWording(statement);
  const utilities = statement.waterCollected + statement.otherUtilitiesCollected;
  const minus = direct ? "" : "-";
  return [
    `*${statement.agencyName}*`,
    `*${words.title}*`,
    `${statement.landlordName}, ${statement.plotName}`,
    `Month: ${statement.periodLabel}`,
    "",
    `Rent due day: ${statement.rentDueDay} of each month`,
    `Commission: ${statement.commissionBasis}`,
    `${direct ? "Commission due" : "Remittance due"}: ${statement.dueWindow}`,
    "",
    `${direct ? "Rent received by you" : "Gross rent collected"}: ${formatKESDecimal(statement.grossRent)}`,
    !direct && utilities > 0
      ? `Water and utilities: ${formatKESDecimal(utilities)}${statement.utilitiesRemitted ? "" : " (kept to pay utility bills)"}`
      : "",
    `Commission (${statement.commissionLabel}): ${minus}${formatKESDecimal(statement.commissionAmount)}`,
    statement.expensesTotal > 0
      ? `${direct ? "Plot expenses paid by the agency" : "Approved expenses"}: ${minus}${formatKESDecimal(statement.expensesTotal)}`
      : "",
    `*${words.total}: ${formatKESDecimal(statement.amount)}*`,
    statusLine(statement),
    statement.flag === "settled" ? "" : `Due: ${windowDates(statement)}`,
    direct && statement.outstanding > 0 && statement.payAgencyTo
      ? `Pay to: ${statement.payAgencyTo} (${statement.agencyName})`
      : "",
    "",
    `${words.deposits}: ${formatKESDecimal(statement.depositsHeld)}`,
  ]
    .filter((line, index, all) => line !== "" || all[index - 1] !== "")
    .join("\n")
    .trim();
}

export async function payoutStatementPdf(
  statement: PayoutStatement
): Promise<{ bytes: Uint8Array; filename: string }> {
  const money = (value: number) => formatKESDecimal(value);
  const direct = statement.collectionMode === "direct_to_landlord";
  const words = statementWording(statement);
  const pdf = await PdfWriter.create(
    `${words.title} ${statement.plotName} ${statement.billingPeriod}`,
    `${statement.agencyName} · ${direct ? "Commission invoice" : "Payout statement"} · Generated ${formatShortDate(eatDateISO())}`
  );
  pdf.header({
    name: statement.agencyName,
    contact: statement.agencyPhone,
    title: direct ? "AGENCY COMMISSION INVOICE" : "LANDLORD PAYOUT STATEMENT",
    subtitle: statement.periodLabel,
  });
  pdf.facts([
    ["Landlord", statement.landlordName],
    ["Plot", statement.plotName],
    ["Collection", statement.collectionModeLabel],
    ["Rent due day", `${statement.rentDueDay} of each month`],
    ["Commission", statement.commissionBasis],
    ["Due window", statement.dueWindow],
    [direct ? "Invoice due" : "Remittance due", windowDates(statement)],
    ["Status", statusLine(statement)],
    ...(statement.approvedByName
      ? ([["Approved by", statement.approvedByName]] as Array<[string, string]>)
      : []),
  ]);
  pdf.heading(direct ? "Rent received by the landlord" : "Collections");
  pdf.row(`Gross rent collected for ${statement.periodLabel}`, money(statement.grossRent), {
    note: direct
      ? "Paid by tenants straight to the landlord. The agency does not hold this money."
      : "Approved payments only. Voided payments and deposits are excluded.",
  });
  if (!direct) {
    const utilityNote = statement.utilitiesRemitted
      ? "Passed on in full. No commission is charged on it."
      : "Kept by the agency to pay the utility bills. Not in the net remittance.";
    pdf.row("Water collected", money(statement.waterCollected), { note: utilityNote });
    if (statement.otherUtilitiesCollected > 0) {
      pdf.row("Electricity and other charges collected", money(statement.otherUtilitiesCollected), {
        note: utilityNote,
      });
    }
  }
  const minus = direct ? "" : "-";
  pdf.heading(direct ? "Charges" : "Deductions");
  pdf.row(`Management commission (${statement.commissionBasis})`, `${minus}${money(statement.commissionAmount)}`);
  for (const expense of statement.expenses) {
    pdf.row(expense.description, `${minus}${money(expense.amount)}`, {
      note: [
        direct ? "Paid by the agency" : "",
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
    pdf.row("Other approved expenses", `${minus}${money(statement.otherExpenses)}`);
  }
  pdf.total(words.total, money(statement.amount));
  for (const payment of statement.payments) {
    pdf.row(`${words.verb} ${formatShortDate(payment.date)}`, `-${money(payment.amount)}`, {
      note: `Ref ${payment.reference}`,
    });
  }
  if (statement.settledAmount > 0 && statement.outstanding > 0) {
    pdf.row("Balance", money(statement.outstanding));
  }
  if (direct && statement.outstanding > 0 && statement.payAgencyTo) {
    pdf.paragraph(`Pay ${statement.agencyName} on ${statement.payAgencyTo}, ${windowDates(statement)}.`);
  }
  if (statement.shortfall > 0) {
    pdf.paragraph(
      `Deductions exceed this month's collections by ${money(statement.shortfall)}. This amount has not been recovered in this payout.`
    );
  }
  if (statement.collectedAfterApproval > 0) {
    pdf.paragraph(
      `${money(statement.collectedAfterApproval)} was collected for ${statement.periodLabel} after this statement was approved and is not included above.`
    );
  }
  pdf.box(words.deposits, money(statement.depositsHeld), words.depositsNote, "amber");
  return {
    bytes: await pdf.bytes(),
    filename: `${direct ? "commission-invoice" : "payout"}-${statement.plotName}-${statement.billingPeriod}.pdf`,
  };
}
