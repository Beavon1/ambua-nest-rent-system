/**
 * Monthly settlement between the agency and each landlord.
 *
 *   `agency_collected_remit`
 *     The agency holds the rent. It keeps its commission, deducts approved
 *     expenses and pays `netLandlordPayable` to the landlord.
 *
 *   `direct_to_landlord`
 *     The landlord holds the rent, so there is nothing to pay out. The landlord
 *     owes the agency `amountDueToAgency`: the commission on the rent collected
 *     plus the approved expenses the agency paid for the plot.
 *
 * Either way there is one `landlord_payout_batches` row per plot and month: a
 * draft until the CEO approves it, then paid through `settlement_payments`.
 * Commission is charged on rent only, never on water, power, penalties or
 * deposits.
 */
import crypto from "crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  commissionProofs,
  landlordPayoutBatches,
  payments,
  plotExpenses,
  plots,
  remittances,
  settlementPayments,
} from "@/db/schema";
import { formatKESDecimal, formatPeriodLabel, formatShortDate } from "./format";
import { writeAuditLog } from "./audit";
import { dispatchWhatsApp } from "./whatsapp-dispatch";
import { eatDateISO } from "./time-eat";
import { roundMoney } from "./payment-allocation";
import { depositsHeldForPlot } from "./deposits-held";
import { commissionBalance, countableReceipts } from "./commission-balance";
import {
  commissionLabel,
  commissionOn,
  resolvePlotTerms,
  settlementFlag,
  settlementWindow,
  type CollectionMode,
  type CommissionType,
  type PlotTerms,
  type SettlementFlag,
} from "./plot-terms";

type Batch = typeof landlordPayoutBatches.$inferSelect;
type CommissionTerms = Pick<PlotTerms, "commissionType" | "commissionRate" | "commissionFlat">;

export interface ChargeSplit {
  rent: number;
  water: number;
  power: number;
  penalty: number;
  /** Refundable security deposit — held for the tenant, never paid out. */
  deposit: number;
  total: number;
}

/**
 * Splits a payment into its charges.
 *
 * Older rows only carry `amount`, so the split is derived from the ledger
 * amounts when they exist and treated as pure rent otherwise (which is what the
 * pre-multi-rail system assumed).
 */
export function chargeSplitOf(payment: {
  amount: number;
  rentAmount?: number | null;
  waterAmount?: number | null;
  powerAmount?: number | null;
  penaltyAmount?: number | null;
  depositAmount?: number | null;
  chargeType?: string | null;
}): ChargeSplit {
  const explicit =
    (Number(payment.rentAmount) || 0) +
    (Number(payment.waterAmount) || 0) +
    (Number(payment.powerAmount) || 0) +
    (Number(payment.penaltyAmount) || 0) +
    (Number(payment.depositAmount) || 0);
  const total = Number(payment.amount) || 0;
  if (explicit > 0) {
    return {
      rent: Number(payment.rentAmount) || 0,
      water: Number(payment.waterAmount) || 0,
      power: Number(payment.powerAmount) || 0,
      penalty: Number(payment.penaltyAmount) || 0,
      deposit: Number(payment.depositAmount) || 0,
      total,
    };
  }
  const chargeType = payment.chargeType ?? "rent";
  return {
    rent: chargeType === "rent" || chargeType === "mixed" ? total : 0,
    water: chargeType === "water" ? total : 0,
    power: chargeType === "power" ? total : 0,
    penalty: chargeType === "penalty" ? total : 0,
    deposit: chargeType === "deposit" ? total : 0,
    total,
  };
}

export interface LandlordPayable extends CommissionTerms {
  grossCollected: number;
  rentCollected: number;
  commissionAmount: number;
  expensesAmount: number;
  /** Agency pays this to the landlord; 0 when the landlord collects the rent. */
  netLandlordPayable: number;
  /** Landlord pays this to the agency; 0 when the agency collects the rent. */
  amountDueToAgency: number;
  /** Utility money that passes straight through (never commissionable). */
  passThroughUtilities: number;
  /** Commission + expenses beyond the money collected (net is never negative). */
  shortfall: number;
}

/** Money math for one plot and month, rounded to the cent. */
export function computeLandlordPayable(input: {
  collectionMode: CollectionMode;
  terms: CommissionTerms;
  grossCollected: number;
  /** Rent component only; commission is computed on this. */
  rentCollected: number;
  expensesAmount?: number;
  /** False when the agency pays the water/power bills out of this money. */
  remitUtilities?: boolean;
}): LandlordPayable {
  const gross = roundMoney(Math.max(input.grossCollected, 0));
  const rent = roundMoney(Math.min(Math.max(input.rentCollected, 0), gross));
  const commission = commissionOn(rent, input.terms);
  const expenses = roundMoney(Math.max(input.expensesAmount ?? 0, 0));
  const direct = input.collectionMode === "direct_to_landlord";
  const net = roundMoney((input.remitUtilities === false ? rent : gross) - commission - expenses);
  return {
    commissionType: input.terms.commissionType,
    commissionRate: input.terms.commissionRate,
    commissionFlat: input.terms.commissionFlat,
    grossCollected: gross,
    rentCollected: rent,
    commissionAmount: commission,
    expensesAmount: expenses,
    netLandlordPayable: direct ? 0 : Math.max(net, 0),
    amountDueToAgency: direct ? roundMoney(commission + expenses) : 0,
    passThroughUtilities: roundMoney(gross - rent),
    shortfall: direct ? 0 : Math.max(roundMoney(-net), 0),
  };
}

/** The one figure that changes hands, whichever way it goes. */
export function amountToSettle(
  figures: Pick<LandlordPayable, "netLandlordPayable" | "amountDueToAgency">
): number {
  return roundMoney(figures.netLandlordPayable + figures.amountDueToAgency);
}

const isFixed = (batch: Batch | null | undefined): batch is Batch =>
  batch?.status === "approved" || batch?.status === "paid";

export function batchCommissionTerms(batch: Batch): CommissionTerms {
  const type: CommissionType = batch.commissionType === "flat" ? "flat" : "percent";
  return {
    commissionType: type,
    commissionRate: type === "flat" ? 0 : batch.commissionRate,
    commissionFlat: type === "flat" ? batch.commissionFlat : 0,
  };
}

export interface PlotCollectionSnapshot {
  plotId: string;
  plotName: string;
  landlordName: string;
  landlordPhone: string;
  billingPeriod: string;
  collectionMode: CollectionMode;
  /** Current terms of the plot. */
  terms: PlotTerms;
  /** Figures from today's ledger. */
  live: LandlordPayable;
  /** Approved figures once there are any, otherwise the same as `live`. */
  payable: LandlordPayable;
  batch: Batch | null;
  payoutStatus: string;
  payoutBatchId: string;
  referenceCode: string;
  settledDate: string;
  approvedByName: string;
  waterCollected: number;
  otherUtilitiesCollected: number;
  remitUtilities: boolean;
  /** Itemised expenses approved for this plot and period. */
  approvedExpenses: number;
  windowStart: string;
  windowEnd: string;
  /** Amount to pay the landlord, or to receive from the landlord. */
  amount: number;
  settledAmount: number;
  outstanding: number;
  flag: SettlementFlag;
}

/**
 * The settlement picture of every requested plot and month, from approved,
 * non-voided payments of this agency only. Statements, the payouts board, the
 * commission ledger and the dashboard figures all come from here.
 */
export async function buildSettlements(input: {
  agencyId: string;
  periods: string[];
  /** All plots of the agency when omitted. */
  plotIds?: string[];
}): Promise<PlotCollectionSnapshot[]> {
  if (input.periods.length === 0 || input.plotIds?.length === 0) return [];
  const { agencyId, periods, plotIds } = input;
  const [plotRows, [agency]] = await Promise.all([
    db
      .select()
      .from(plots)
      .where(and(eq(plots.agencyId, agencyId), plotIds ? inArray(plots.id, plotIds) : undefined))
      .orderBy(plots.name),
    db.select().from(agencies).where(eq(agencies.id, agencyId)).limit(1),
  ]);
  if (plotRows.length === 0 || !agency) return [];
  const ids = plotRows.map((plot) => plot.id);
  const [paymentRows, expenseRows, batchRows, remittanceRows, proofRows] = await Promise.all([
    db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.agencyId, agencyId),
          inArray(payments.plotId, ids),
          inArray(payments.billingPeriod, periods),
          ne(payments.approvalStage, "voided"),
          eq(payments.approvalStatus, "approved")
        )
      ),
    db
      .select()
      .from(plotExpenses)
      .where(
        and(
          eq(plotExpenses.agencyId, agencyId),
          inArray(plotExpenses.plotId, ids),
          inArray(plotExpenses.billingPeriod, periods),
          eq(plotExpenses.status, "approved")
        )
      ),
    db
      .select()
      .from(landlordPayoutBatches)
      .where(
        and(
          eq(landlordPayoutBatches.agencyId, agencyId),
          inArray(landlordPayoutBatches.plotId, ids),
          inArray(landlordPayoutBatches.billingPeriod, periods)
        )
      ),
    // Settlements recorded outside the payouts screen (older remittance records
    // and pasted commission proofs). Batches write a linked row, excluded here.
    db
      .select()
      .from(remittances)
      .where(
        and(
          eq(remittances.agencyId, agencyId),
          inArray(remittances.plotId, ids),
          inArray(remittances.billingPeriod, periods),
          eq(remittances.payoutBatchId, ""),
          eq(remittances.status, "remitted")
        )
      ),
    // Commission receipts (COMMISSION_RECEIVED) for direct-to-landlord plots.
    db
      .select()
      .from(commissionProofs)
      .where(
        and(
          eq(commissionProofs.agencyId, agencyId),
          inArray(commissionProofs.plotId, ids),
          inArray(commissionProofs.billingPeriod, periods)
        )
      )
      .orderBy(commissionProofs.createdAt),
  ]);
  const today = eatDateISO();

  return plotRows.flatMap((plot) =>
    periods.map((billingPeriod): PlotCollectionSnapshot => {
      const mine = <T extends { plotId: string; billingPeriod: string }>(rows: T[]) =>
        rows.filter((row) => row.plotId === plot.id && row.billingPeriod === billingPeriod);
      let gross = 0;
      let rent = 0;
      let water = 0;
      for (const payment of mine(paymentRows)) {
        const split = chargeSplitOf(payment);
        // A deposit is a refundable liability, not landlord income.
        gross += split.total - split.deposit;
        rent += split.rent;
        water += split.water;
      }
      const terms = resolvePlotTerms(plot, agency);
      const batch = mine(batchRows)[0] ?? null;
      const approvedExpenses = roundMoney(
        mine(expenseRows).reduce((sum, item) => sum + Number(item.amount), 0)
      );
      const live = computeLandlordPayable({
        collectionMode: terms.collectionMode,
        terms,
        grossCollected: gross,
        rentCollected: rent,
        expensesAmount: approvedExpenses + (batch?.manualExpensesAmount ?? 0),
        remitUtilities: plot.remitUtilities,
      });
      const fixed = isFixed(batch) ? batch : null;
      const mode = fixed ? (fixed.collectionMode as CollectionMode) : terms.collectionMode;
      const direct = mode === "direct_to_landlord";
      const remitUtilities = fixed ? fixed.utilitiesRemitted : plot.remitUtilities;
      const payable: LandlordPayable = fixed
        ? {
            ...batchCommissionTerms(fixed),
            grossCollected: fixed.grossCollected,
            rentCollected: fixed.rentCollected,
            commissionAmount: fixed.commissionAmount,
            expensesAmount: fixed.expensesAmount,
            netLandlordPayable: fixed.netLandlordPayable,
            amountDueToAgency: fixed.amountDueToAgency,
            passThroughUtilities: roundMoney(fixed.grossCollected - fixed.rentCollected),
            shortfall: direct
              ? 0
              : Math.max(
                  roundMoney(
                    fixed.commissionAmount +
                      fixed.expensesAmount -
                      (remitUtilities ? fixed.grossCollected : fixed.rentCollected)
                  ),
                  0
                ),
          }
        : live;

      const amount = amountToSettle(payable);
      // Direct plots: the landlord owes the agency (COMMISSION_DUE). Money counts
      // only from matched receipts and the payout screen, and the month closes
      // only when those cover the amount. Agency plots keep the remittance rules.
      const receipts = direct
        ? countableReceipts(proofRows.filter((row) => row.plotId === plot.id && row.billingPeriod === billingPeriod), {
            agencyId,
            plotId: plot.id,
            billingPeriod,
          })
        : [];
      const balance = direct
        ? commissionBalance({
            due: amount,
            receipts: [
              ...(batch?.settledAmount ? [{ amount: batch.settledAmount }] : []),
              ...receipts.map((row) => ({ amount: Number(row.amount) || 0 })),
            ],
          })
        : null;
      const elsewhere = mine(remittanceRows).filter(
        (row) => row.proofCode === "" && row.netRemitted > 0
      );
      const settledElsewhere = !direct && elsewhere.length > 0 ? amount : 0;
      const settledAmount = balance
        ? balance.receivedAmount
        : roundMoney((batch?.settledAmount ?? 0) + settledElsewhere);
      const outstanding = balance
        ? balance.outstanding
        : Math.max(roundMoney(amount - settledAmount), 0);
      const settled =
        batch?.status === "paid" ||
        (balance ? balance.settled : elsewhere.length > 0 && outstanding === 0);
      const window = settlementWindow(billingPeriod, terms);
      const windowStart = fixed?.payoutDueDate || window.start;
      const windowEnd = fixed ? fixed.settlementEndDate || windowStart : window.end;

      return {
        plotId: plot.id,
        plotName: plot.name,
        landlordName: fixed?.landlordName || plot.landlordName,
        landlordPhone: plot.landlordPhone,
        billingPeriod,
        collectionMode: mode,
        terms,
        live,
        payable,
        batch,
        payoutStatus: settled ? "paid" : (batch?.status ?? "draft"),
        payoutBatchId: batch?.id ?? "",
        referenceCode: [
          batch?.referenceCode ?? "",
          ...elsewhere.map((row) => row.referenceCode),
          ...receipts.map((row) => row.mpesaCode),
        ]
          .filter(Boolean)
          .join(", "),
        settledDate: settled
          ? (
              batch?.paidAt ||
              receipts.at(-1)?.messageAt ||
              elsewhere.at(-1)?.remittanceDate ||
              ""
            ).slice(0, 10)
          : "",
        approvedByName: fixed?.approvedByName ?? "",
        waterCollected: fixed ? fixed.waterCollected : roundMoney(water),
        otherUtilitiesCollected: fixed
          ? fixed.otherUtilitiesCollected
          : roundMoney(gross - rent - water),
        remitUtilities,
        approvedExpenses,
        windowStart,
        windowEnd,
        amount,
        settledAmount,
        outstanding,
        flag: settlementFlag({ settled, outstanding, start: windowStart, end: windowEnd, today }),
      };
    })
  );
}

/** The settlement picture of one plot and month. */
export async function plotCollectionSnapshot(input: {
  agencyId: string;
  plotId: string;
  billingPeriod: string;
}): Promise<PlotCollectionSnapshot | null> {
  const [snapshot] = await buildSettlements({
    agencyId: input.agencyId,
    plotIds: [input.plotId],
    periods: [input.billingPeriod],
  });
  return snapshot ?? null;
}

export interface UpsertBatchInput {
  agencyId: string;
  plotId: string;
  billingPeriod: string;
  expensesAmount?: number;
  note?: string;
  actorName: string;
}

/**
 * Creates or refreshes a payout batch for one plot+period.
 *
 * A batch that is already `approved` or `paid` is never silently rewritten —
 * approval is the CEO's decision, so the caller is told to reject it first.
 */
export async function upsertPayoutBatch(
  input: UpsertBatchInput
): Promise<{ ok: boolean; error?: string; code?: string; batch?: Batch }> {
  const snapshot = await plotCollectionSnapshot({
    agencyId: input.agencyId,
    plotId: input.plotId,
    billingPeriod: input.billingPeriod,
  });
  if (!snapshot) return { ok: false, error: "Plot not found in this agency.", code: "NOT_FOUND" };

  const [existing] = await db
    .select()
    .from(landlordPayoutBatches)
    .where(
      and(
        eq(landlordPayoutBatches.agencyId, input.agencyId),
        eq(landlordPayoutBatches.plotId, input.plotId),
        eq(landlordPayoutBatches.billingPeriod, input.billingPeriod)
      )
    )
    .limit(1);

  if (existing && (existing.status === "approved" || existing.status === "paid")) {
    return {
      ok: false,
      error: "This statement is already approved. Reopen it first if the figures changed.",
      code: "ALREADY_APPROVED",
      batch: existing,
    };
  }

  const manualExpenses = input.expensesAmount ?? existing?.manualExpensesAmount ?? 0;
  const payable = computeLandlordPayable({
    collectionMode: snapshot.collectionMode,
    terms: snapshot.terms,
    grossCollected: snapshot.live.grossCollected,
    rentCollected: snapshot.live.rentCollected,
    expensesAmount: snapshot.approvedExpenses + manualExpenses,
    remitUtilities: snapshot.remitUtilities,
  });
  const now = new Date();
  const values = {
    landlordName: snapshot.landlordName,
    landlordPhone: snapshot.landlordPhone,
    collectionMode: snapshot.collectionMode,
    grossCollected: payable.grossCollected,
    rentCollected: payable.rentCollected,
    commissionType: payable.commissionType,
    commissionRate: payable.commissionRate,
    commissionFlat: payable.commissionFlat,
    commissionAmount: payable.commissionAmount,
    expensesAmount: payable.expensesAmount,
    manualExpensesAmount: manualExpenses,
    waterCollected: snapshot.waterCollected,
    otherUtilitiesCollected: snapshot.otherUtilitiesCollected,
    utilitiesRemitted: snapshot.remitUtilities,
    depositsHeldSnapshot: (await depositsHeldForPlot(input.agencyId, input.plotId)).total,
    payoutDueDate: snapshot.windowStart,
    settlementEndDate: snapshot.windowEnd,
    netLandlordPayable: payable.netLandlordPayable,
    amountDueToAgency: payable.amountDueToAgency,
    note: (input.note ?? existing?.note ?? "").slice(0, 400),
    updatedAt: now,
  };

  if (existing) {
    const [updated] = await db
      .update(landlordPayoutBatches)
      .set({ ...values, status: existing.status === "rejected" ? "draft" : existing.status })
      .where(
        and(
          eq(landlordPayoutBatches.id, existing.id),
          eq(landlordPayoutBatches.agencyId, input.agencyId)
        )
      )
      .returning();
    return { ok: true, batch: updated };
  }

  const [created] = await db
    .insert(landlordPayoutBatches)
    .values({
      id: `lpb-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      plotId: input.plotId,
      billingPeriod: input.billingPeriod,
      status: "draft",
      createdByName: input.actorName,
      createdAt: now,
      ...values,
    })
    .returning();
  return { ok: true, batch: created };
}

const settlementNoun = (batch: Batch) =>
  batch.collectionMode === "direct_to_landlord" ? "Commission invoice" : "Landlord payout";

/**
 * CEO approval of a payout. Requires a reference number when marking it paid —
 * an unapproved or unreferenced payout is exactly what this workflow prevents.
 */
export async function approvePayoutBatch(input: {
  agencyId: string;
  batchId: string;
  actorUserId: string;
  actorName: string;
  approve: boolean;
  reason?: string;
}): Promise<{ ok: boolean; error?: string; code?: string; batch?: Batch }> {
  const [batch] = await db
    .select()
    .from(landlordPayoutBatches)
    .where(
      and(
        eq(landlordPayoutBatches.id, input.batchId),
        eq(landlordPayoutBatches.agencyId, input.agencyId)
      )
    )
    .limit(1);
  if (!batch) return { ok: false, error: "Payout batch not found.", code: "NOT_FOUND" };
  if (batch.status === "paid") {
    return { ok: false, error: "This statement has already been settled.", code: "ALREADY_PAID", batch };
  }
  if (batch.settledAmount > 0) {
    return {
      ok: false,
      error: "Money has already been recorded against this statement, so it can no longer be reopened.",
      code: "PART_PAID",
      batch,
    };
  }
  if (batch.status === "approved" && input.approve) {
    return { ok: false, error: "This statement is already approved.", code: "ALREADY_APPROVED", batch };
  }

  const now = new Date();
  if (!input.approve) {
    const [rejected] = await db
      .update(landlordPayoutBatches)
      .set({
        status: "rejected",
        rejectionReason: (input.reason ?? "").slice(0, 300),
        approvedByName: input.actorName,
        approvedByUserId: input.actorUserId,
        approvedAt: now.toISOString(),
        updatedAt: now,
      })
      .where(
        and(
          eq(landlordPayoutBatches.id, batch.id),
          eq(landlordPayoutBatches.agencyId, input.agencyId)
        )
      )
      .returning();

    await writeAuditLog({
      agencyId: input.agencyId,
      actorRole: "admin",
      actorName: input.actorName,
      action: "payout.rejected",
      entityType: "landlord_payout_batch",
      entityId: batch.id,
      summary: `${settlementNoun(batch)} of ${formatKESDecimal(amountToSettle(batch))} for ${batch.landlordName} was reopened.`,
      metadata: { reason: input.reason ?? "" },
    });
    return { ok: true, batch: rejected };
  }

  const [approved] = await db
    .update(landlordPayoutBatches)
    .set({
      status: "approved",
      approvedByName: input.actorName,
      approvedByUserId: input.actorUserId,
      approvedAt: now.toISOString(),
      rejectionReason: "",
      updatedAt: now,
    })
    .where(
      and(
        eq(landlordPayoutBatches.id, batch.id),
        eq(landlordPayoutBatches.agencyId, input.agencyId)
      )
    )
    .returning();

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.actorName,
    action: "payout.approved",
    entityType: "landlord_payout_batch",
    entityId: batch.id,
    summary: `${settlementNoun(batch)} of ${formatKESDecimal(amountToSettle(batch))} for ${batch.landlordName} approved.`,
  });
  return { ok: true, batch: approved };
}

type PaymentResult = { ok: boolean; error?: string; code?: string; batch?: Batch };

/**
 * Records money paid against an approved statement: a remittance to the
 * landlord, or commission received from the landlord. Part payments add up, and
 * the statement is settled once the whole amount has been paid.
 */
export async function recordSettlementPayment(input: {
  agencyId: string;
  batchId: string;
  referenceCode: string;
  /** The full balance when omitted. */
  amount?: number;
  rail?: string;
  /** Date the money moved (`YYYY-MM-DD`); today when omitted. */
  paidDate?: string;
  actorName: string;
}): Promise<PaymentResult> {
  const reference = (input.referenceCode ?? "").trim().toUpperCase().slice(0, 60);
  if (reference.length < 3) {
    return {
      ok: false,
      error: "Enter the M-Pesa code, bank reference or cheque number.",
      code: "REFERENCE_REQUIRED",
    };
  }
  const now = new Date();
  const paidDate = input.paidDate || eatDateISO(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate) || paidDate > eatDateISO(now)) {
    return { ok: false, error: "The payment date cannot be in the future.", code: "BAD_DATE" };
  }
  const [target] = await db
    .select({ plotId: landlordPayoutBatches.plotId, period: landlordPayoutBatches.billingPeriod })
    .from(landlordPayoutBatches)
    .where(
      and(
        eq(landlordPayoutBatches.id, input.batchId),
        eq(landlordPayoutBatches.agencyId, input.agencyId)
      )
    )
    .limit(1);
  const snapshot = target
    ? await plotCollectionSnapshot({
        agencyId: input.agencyId,
        plotId: target.plotId,
        billingPeriod: target.period,
      })
    : null;
  if (!snapshot) return { ok: false, error: "Statement not found.", code: "NOT_FOUND" };
  /** Settled through an older remittance record or a commission proof. */
  const elsewhere = roundMoney(snapshot.settledAmount - (snapshot.batch?.settledAmount ?? 0));

  const result = await db.transaction(async (tx): Promise<PaymentResult & { amount?: number }> => {
    // Locked, so two people recording at once cannot both pay the balance.
    const [batch] = await tx
      .select()
      .from(landlordPayoutBatches)
      .where(eq(landlordPayoutBatches.id, input.batchId))
      .for("update");
    if (batch.status === "paid") {
      return { ok: false, error: "This statement has already been settled.", code: "ALREADY_PAID", batch };
    }
    if (batch.status !== "approved") {
      return { ok: false, error: "Approve the statement before recording money.", code: "NOT_APPROVED", batch };
    }
    const balance = roundMoney(amountToSettle(batch) - batch.settledAmount - elsewhere);
    const amount = roundMoney(input.amount ?? balance);
    if (balance <= 0) {
      return { ok: false, error: "Nothing is left to settle on this statement.", code: "NOTHING_DUE", batch };
    }
    if (amount <= 0 || amount > balance) {
      return {
        ok: false,
        error: `Enter an amount between KES 1 and the balance of ${formatKESDecimal(balance)}.`,
        code: "BAD_AMOUNT",
        batch,
      };
    }
    const [created] = await tx
      .insert(settlementPayments)
      .values({
        id: `stp-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: input.agencyId,
        batchId: batch.id,
        amount,
        referenceCode: reference,
        rail: (input.rail ?? "").slice(0, 20),
        paidDate,
        recordedByName: input.actorName,
      })
      .onConflictDoNothing()
      .returning();
    if (!created) {
      return {
        ok: false,
        error: `${reference} is already recorded on this statement.`,
        code: "DUPLICATE_REFERENCE",
        batch,
      };
    }
    const settled = amount === balance;
    const [updated] = await tx
      .update(landlordPayoutBatches)
      .set({
        settledAmount: roundMoney(batch.settledAmount + amount),
        status: settled ? "paid" : "approved",
        referenceCode: [batch.referenceCode, reference].filter(Boolean).join(", "),
        payoutRail: (input.rail ?? batch.payoutRail).slice(0, 20),
        paidAt: settled ? paidDate : "",
        updatedAt: now,
      })
      .where(eq(landlordPayoutBatches.id, batch.id))
      .returning();
    if (settled) {
      // The remittance register and the commission ledger read this row.
      const direct = batch.collectionMode === "direct_to_landlord";
      await tx.insert(remittances).values({
        id: `rem-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: input.agencyId,
        plotId: batch.plotId,
        landlordName: batch.landlordName,
        billingPeriod: batch.billingPeriod,
        grossCollected: batch.grossCollected,
        commissionRate: batch.commissionRate,
        commissionAmount: batch.commissionAmount,
        netRemitted: batch.netLandlordPayable,
        remittanceDate: paidDate,
        referenceCode: updated.referenceCode,
        paymentMethod: { bank: "Bank Transfer", cash: "Cash" }[input.rail ?? ""] ?? "M-Pesa",
        status: "remitted",
        stampLabel: direct ? "COMMISSION RECEIVED FROM LANDLORD" : "COLLECTED & REMITTED TO LANDLORD",
        collectionMode: batch.collectionMode,
        payoutBatchId: batch.id,
        commissionBase: batch.rentCollected,
        expensesAmount: batch.expensesAmount,
        netLandlordPayable: batch.netLandlordPayable,
        approvalStatus: "approved",
        approvedByName: batch.approvedByName,
        approvedByUserId: batch.approvedByUserId,
        approvedAt: batch.approvedAt,
        notes: `${settlementNoun(batch)} ${batch.id}`,
        dueDate: batch.settlementEndDate || batch.payoutDueDate,
        createdAt: now,
        updatedAt: now,
      });
    }
    return { ok: true, batch: updated, amount };
  });
  if (!result.ok || !result.batch) return result;

  const { batch, amount = 0 } = result;
  const direct = batch.collectionMode === "direct_to_landlord";
  const balance = roundMoney(amountToSettle(batch) - batch.settledAmount - elsewhere);
  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.actorName,
    action: direct ? "commission.received" : "payout.paid",
    entityType: "landlord_payout_batch",
    entityId: batch.id,
    summary: direct
      ? `${formatKESDecimal(amount)} commission received from ${batch.landlordName} (ref ${reference}).`
      : `${formatKESDecimal(amount)} paid to ${batch.landlordName} (ref ${reference}).`,
    metadata: { amount, reference, paidDate, balance },
  });

  if (batch.landlordPhone) {
    const body = [
      direct
        ? `*${formatKESDecimal(amount)} commission received from ${batch.landlordName}*`
        : `*${formatKESDecimal(amount)} sent to ${batch.landlordName}*`,
      `Plot: ${snapshot.plotName}`,
      `Month: ${formatPeriodLabel(batch.billingPeriod)}`,
      `Rent collected: ${formatKESDecimal(batch.rentCollected)}`,
      `Commission (${commissionLabel(batchCommissionTerms(batch))}): ${formatKESDecimal(batch.commissionAmount)}`,
      batch.expensesAmount ? `Approved expenses: ${formatKESDecimal(batch.expensesAmount)}` : "",
      `Reference: ${reference}, ${formatShortDate(paidDate)}`,
      balance > 0 ? `Balance: ${formatKESDecimal(balance)}` : "Settled in full.",
      `Powered by Ambua Nest Realty`,
    ]
      .filter(Boolean)
      .join("\n");
    void dispatchWhatsApp({
      agencyId: input.agencyId,
      to: batch.landlordPhone,
      body,
      urgent: true,
      idempotencyKey: `payout:${batch.id}:${reference}`,
      relatedType: "notice",
    }).catch(() => undefined);
  }

  return { ok: true, batch };
}

/** Every payout batch in one period, scoped to the agency. */
export async function listPayoutBatches(input: {
  agencyId: string;
  billingPeriod: string;
}): Promise<Array<typeof landlordPayoutBatches.$inferSelect>> {
  return db
    .select()
    .from(landlordPayoutBatches)
    .where(
      and(
        eq(landlordPayoutBatches.agencyId, input.agencyId),
        eq(landlordPayoutBatches.billingPeriod, input.billingPeriod)
      )
    );
}

/** Plots that still have no batch for the period (the "build all" helper). */
export async function plotsMissingBatch(input: {
  agencyId: string;
  billingPeriod: string;
}): Promise<Array<{ id: string; name: string }>> {
  const all = await db
    .select({ id: plots.id, name: plots.name, collectionMode: plots.collectionMode })
    .from(plots)
    .where(eq(plots.agencyId, input.agencyId));
  const existing = await db
    .select({ plotId: landlordPayoutBatches.plotId })
    .from(landlordPayoutBatches)
    .where(
      and(
        eq(landlordPayoutBatches.agencyId, input.agencyId),
        eq(landlordPayoutBatches.billingPeriod, input.billingPeriod)
      )
    );
  const done = new Set(existing.map((row) => row.plotId));
  return all.filter((plot) => !done.has(plot.id));
}

export interface SettlementTotals {
  /** Commission earned across both collection modes: the agency's revenue. */
  commission: number;
  /** Still to be paid to landlords, out of rent the agency holds. */
  toPayLandlords: number;
  /** Still to be received from landlords who collect their own rent. */
  toReceive: number;
  overdue: number;
}

/** Agency-wide totals. Money owed in opposite directions is never netted off. */
export function settlementTotals(rows: PlotCollectionSnapshot[]): SettlementTotals {
  const sum = (list: PlotCollectionSnapshot[], value: (row: PlotCollectionSnapshot) => number) =>
    roundMoney(list.reduce((total, row) => total + value(row), 0));
  const direct = rows.filter((row) => row.collectionMode === "direct_to_landlord");
  const agencyHeld = rows.filter((row) => row.collectionMode !== "direct_to_landlord");
  return {
    commission: sum(rows, (row) => row.payable.commissionAmount),
    toPayLandlords: sum(agencyHeld, (row) => row.outstanding),
    toReceive: sum(direct, (row) => row.outstanding),
    overdue: rows.filter((row) => row.flag === "overdue").length,
  };
}

/** Utility: plots in an agency that the caller may see (scope is applied later). */
export async function agencyPlotIds(agencyId: string): Promise<string[]> {
  const rows = await db
    .select({ id: plots.id })
    .from(plots)
    .where(eq(plots.agencyId, agencyId));
  return rows.map((row) => row.id);
}

/** Filters payment ids down to one agency (defensive helper for batch reads). */
export async function paymentsForAgencyPaymentIds(
  agencyId: string,
  ids: string[]
): Promise<Array<typeof payments.$inferSelect>> {
  if (!ids.length) return [];
  return db
    .select()
    .from(payments)
    .where(and(eq(payments.agencyId, agencyId), inArray(payments.id, ids)));
}
