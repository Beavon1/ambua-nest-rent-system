/**
 * Dual collection models, per plot (agency default as the fallback).
 *
 *   `agency_collected_remit`
 *     Tenants pay the agency. The agency keeps its commission, deducts approved
 *     expenses, and remits `netLandlordPayable` to the landlord — that is a
 *     `landlord_payout_batches` row that needs CEO approval and a reference
 *     number before it is marked paid.
 *
 *   `direct_to_landlord`
 *     Tenants pay the landlord directly (their Paybill/Till/number). The agency
 *     never holds the rent, so there is no payable — the landlord instead owes
 *     the agency commission, which is settled and recorded as a remittance of
 *     type `commission`.
 *
 * Commission is ALWAYS computed on rent only. Water, power and penalties are
 * pass-through utility money and must never change the commission figure.
 */
import crypto from "crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  landlordPayoutBatches,
  payments,
  plotExpenses,
  plots,
  remittances,
} from "@/db/schema";
import { formatKES, shiftPeriod } from "./format";
import { writeAuditLog } from "./audit";
import { normaliseCommissionRate } from "./commissions";
import { dispatchWhatsApp } from "./whatsapp-dispatch";
import { eatDateISO } from "./time-eat";
import { roundMoney } from "./payment-allocation";
import { depositsHeldForPlot } from "./deposits-held";

export type CollectionMode = "direct_to_landlord" | "agency_collected_remit";

export const COLLECTION_MODES: Array<{
  id: CollectionMode;
  label: string;
  hint: string;
}> = [
  {
    id: "agency_collected_remit",
    label: "Agency collects, then remits",
    hint: "Tenants pay the agency; the landlord is paid net of commission and approved expenses.",
  },
  {
    id: "direct_to_landlord",
    label: "Direct to landlord",
    hint: "Tenants pay the landlord's own Paybill/Till; the landlord owes the agency commission.",
  },
];

export function isCollectionMode(value: unknown): value is CollectionMode {
  return value === "direct_to_landlord" || value === "agency_collected_remit";
}

export function collectionModeLabel(mode: string): string {
  return COLLECTION_MODES.find((m) => m.id === mode)?.label ?? "Agency collects, then remits";
}

/** Plot override first, then the agency default. */
export function resolveCollectionMode(input: {
  plotMode?: string | null;
  agencyDefault?: string | null;
}): CollectionMode {
  if (isCollectionMode(input.plotMode)) return input.plotMode;
  if (isCollectionMode(input.agencyDefault)) return input.agencyDefault;
  return "agency_collected_remit";
}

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

export interface LandlordPayableInput {
  grossCollected: number;
  /** Rent component only — commission is computed on this. */
  rentCollected: number;
  commissionRate: number;
  expensesAmount?: number;
  /** False when the agency pays the water/power bills out of this money. */
  remitUtilities?: boolean;
}

export interface LandlordPayable {
  grossCollected: number;
  rentCollected: number;
  commissionBase: number;
  commissionRate: number;
  commissionAmount: number;
  expensesAmount: number;
  netLandlordPayable: number;
  /** Utility money that passes straight through (never commissionable). */
  passThroughUtilities: number;
  /** Commission + expenses beyond the money collected (net is never negative). */
  shortfall: number;
}

/** Money math for one plot+period, rounded to the cent. */
export function computeLandlordPayable(input: LandlordPayableInput): LandlordPayable {
  const round = (value: number) => Math.round((Number(value) || 0) * 100) / 100;
  const gross = round(Math.max(input.grossCollected, 0));
  const rent = round(Math.min(Math.max(input.rentCollected, 0), gross));
  const rate = Math.min(Math.max(Number(input.commissionRate) || 0, 0), 100);
  const commission = round((rent * rate) / 100);
  const expenses = round(Math.max(input.expensesAmount ?? 0, 0));
  const base = input.remitUtilities === false ? rent : gross;
  const net = round(base - commission - expenses);
  return {
    grossCollected: gross,
    rentCollected: rent,
    commissionBase: rent,
    commissionRate: rate,
    commissionAmount: commission,
    expensesAmount: expenses,
    netLandlordPayable: Math.max(net, 0),
    passThroughUtilities: round(gross - rent),
    shortfall: Math.max(round(-net), 0),
  };
}

/** The plot's payout day in the month after `period`, as `YYYY-MM-DD`. */
export function payoutDueDate(period: string, payoutDay: number): string {
  if (!/^\d{4}-\d{2}$/.test(period)) return "";
  const day = Math.min(Math.max(Math.round(Number(payoutDay) || 15), 1), 28);
  return `${shiftPeriod(period, 1)}-${String(day).padStart(2, "0")}`;
}

export interface PlotCollectionSnapshot {
  plotId: string;
  plotName: string;
  landlordName: string;
  landlordPhone: string;
  collectionMode: CollectionMode;
  billingPeriod: string;
  payable: LandlordPayable;
  commissionRate: number;
  payoutStatus: string;
  payoutBatchId: string;
  referenceCode: string;
  approvedByName: string;
  waterCollected: number;
  otherUtilitiesCollected: number;
  remitUtilities: boolean;
  /** Itemised expenses approved for this plot and period. */
  approvedExpenses: number;
  payoutDueDate: string;
  /** For direct-to-landlord plots: commission the agency is owed. */
  commissionOwedToAgency: number;
}

/**
 * Builds the payout picture for one plot and period, from live (non-voided,
 * approved) payments only.
 *
 * This is the read model the payouts screen and the landlord prompt use; it
 * never reads another agency's rows (both `plots` and `payments` are filtered by
 * `agency_id`).
 */
export async function plotCollectionSnapshot(input: {
  agencyId: string;
  plotId: string;
  billingPeriod: string;
}): Promise<PlotCollectionSnapshot | null> {
  const [row] = await db
    .select({ plot: plots, agency: agencies })
    .from(plots)
    .innerJoin(agencies, eq(agencies.id, plots.agencyId))
    .where(and(eq(plots.id, input.plotId), eq(plots.agencyId, input.agencyId)))
    .limit(1);
  if (!row) return null;

  const list = await db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.agencyId, input.agencyId),
        eq(payments.plotId, input.plotId),
        eq(payments.billingPeriod, input.billingPeriod),
        ne(payments.approvalStage, "voided"),
        eq(payments.approvalStatus, "approved")
      )
    );

  let gross = 0;
  let rent = 0;
  let water = 0;
  for (const payment of list) {
    const split = chargeSplitOf(payment);
    // A deposit is a refundable liability, not landlord income.
    gross += split.total - split.deposit;
    rent += split.rent;
    water += split.water;
  }

  const mode = resolveCollectionMode({
    plotMode: row.plot.collectionMode,
    agencyDefault: row.agency.collectionModeDefault,
  });
  const rate = normaliseCommissionRate(
    row.plot.commissionRate,
    normaliseCommissionRate(row.agency.defaultCommissionRate, 5)
  );
  const expenseRows = await db
    .select({ amount: plotExpenses.amount })
    .from(plotExpenses)
    .where(
      and(
        eq(plotExpenses.agencyId, input.agencyId),
        eq(plotExpenses.plotId, input.plotId),
        eq(plotExpenses.billingPeriod, input.billingPeriod),
        eq(plotExpenses.status, "approved")
      )
    );
  const approvedExpenses = expenseRows.reduce((sum, item) => sum + Number(item.amount), 0);

  const [batch] = await db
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

  const payable = computeLandlordPayable({
    grossCollected: gross,
    rentCollected: rent,
    commissionRate: rate,
    expensesAmount: approvedExpenses + (batch?.manualExpensesAmount ?? 0),
    remitUtilities: row.plot.remitUtilities,
  });

  return {
    plotId: row.plot.id,
    plotName: row.plot.name,
    landlordName: row.plot.landlordName,
    landlordPhone: row.plot.landlordPhone,
    collectionMode: mode,
    billingPeriod: input.billingPeriod,
    payable,
    commissionRate: rate,
    payoutStatus: batch?.status ?? (mode === "direct_to_landlord" ? "not_applicable" : "draft"),
    payoutBatchId: batch?.id ?? "",
    referenceCode: batch?.referenceCode ?? "",
    approvedByName: batch?.approvedByName ?? "",
    waterCollected: roundMoney(water),
    otherUtilitiesCollected: roundMoney(gross - rent - water),
    remitUtilities: row.plot.remitUtilities,
    approvedExpenses: roundMoney(approvedExpenses),
    payoutDueDate: payoutDueDate(input.billingPeriod, row.plot.payoutDay),
    commissionOwedToAgency:
      mode === "direct_to_landlord" ? payable.commissionAmount : 0,
  };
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
): Promise<{ ok: boolean; error?: string; code?: string; batch?: typeof landlordPayoutBatches.$inferSelect }> {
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
      error: "This payout is already approved. Reject it first if the figures changed.",
      code: "ALREADY_APPROVED",
      batch: existing,
    };
  }

  const manualExpenses = input.expensesAmount ?? existing?.manualExpensesAmount ?? 0;
  const payable = computeLandlordPayable({
    grossCollected: snapshot.payable.grossCollected,
    rentCollected: snapshot.payable.rentCollected,
    commissionRate: snapshot.commissionRate,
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
    commissionRate: payable.commissionRate,
    commissionAmount: payable.commissionAmount,
    expensesAmount: payable.expensesAmount,
    manualExpensesAmount: manualExpenses,
    waterCollected: snapshot.waterCollected,
    otherUtilitiesCollected: snapshot.otherUtilitiesCollected,
    utilitiesRemitted: snapshot.remitUtilities,
    depositsHeldSnapshot: (await depositsHeldForPlot(input.agencyId, input.plotId)).total,
    payoutDueDate: snapshot.payoutDueDate,
    netLandlordPayable: payable.netLandlordPayable,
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
}): Promise<{ ok: boolean; error?: string; code?: string; batch?: typeof landlordPayoutBatches.$inferSelect }> {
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
    return { ok: false, error: "This payout has already been paid.", code: "ALREADY_PAID", batch };
  }
  if (batch.status === "approved" && input.approve) {
    return { ok: false, error: "This payout is already approved.", code: "ALREADY_APPROVED", batch };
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
      summary: `Payout ${formatKES(batch.netLandlordPayable)} for ${batch.landlordName} was rejected.`,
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
    summary: `Payout ${formatKES(batch.netLandlordPayable)} for ${batch.landlordName} approved.`,
  });
  return { ok: true, batch: approved };
}

/** Marks an approved payout as paid and records the reference number. */
export async function markPayoutPaid(input: {
  agencyId: string;
  batchId: string;
  referenceCode: string;
  payoutRail?: string;
  payoutDestination?: string;
  /** Date the money left the agency (`YYYY-MM-DD`); today when omitted. */
  paidDate?: string;
  actorName: string;
  notify?: boolean;
}): Promise<{ ok: boolean; error?: string; code?: string; batch?: typeof landlordPayoutBatches.$inferSelect }> {
  const reference = (input.referenceCode ?? "").trim();
  if (reference.length < 3) {
    return {
      ok: false,
      error: "A payout reference number is required (M-Pesa code, bank ref or cheque no).",
      code: "REFERENCE_REQUIRED",
    };
  }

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
  if (batch.status !== "approved") {
    return {
      ok: false,
      error: "Only an approved payout can be marked paid.",
      code: "NOT_APPROVED",
      batch,
    };
  }

  const now = new Date();
  const paidDate = input.paidDate || eatDateISO(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate) || paidDate > eatDateISO(now)) {
    return { ok: false, error: "The payout date cannot be in the future.", code: "BAD_DATE", batch };
  }
  const [paid] = await db
    .update(landlordPayoutBatches)
    .set({
      status: "paid",
      referenceCode: reference.slice(0, 60),
      payoutRail: (input.payoutRail ?? batch.payoutRail).slice(0, 20),
      payoutDestination: (input.payoutDestination ?? batch.payoutDestination).slice(0, 60),
      paidAt: paidDate,
      updatedAt: now,
    })
    .where(
      and(
        eq(landlordPayoutBatches.id, batch.id),
        eq(landlordPayoutBatches.agencyId, input.agencyId),
        // A second click must not send or record the payout twice.
        eq(landlordPayoutBatches.status, "approved")
      )
    )
    .returning();
  if (!paid) {
    return { ok: false, error: "This payout has already been paid.", code: "ALREADY_PAID", batch };
  }

  // Mirror the payout into `remittances` so the existing statement/ledger views
  // keep working for agencies that were already using them.
  await db
    .insert(remittances)
    .values({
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
      referenceCode: reference.slice(0, 60),
      paymentMethod: input.payoutRail === "bank" ? "Bank Transfer" : "M-Pesa",
      status: "remitted",
      collectionMode: batch.collectionMode,
      payoutBatchId: batch.id,
      commissionBase: batch.rentCollected,
      expensesAmount: batch.expensesAmount,
      netLandlordPayable: batch.netLandlordPayable,
      approvalStatus: "approved",
      approvedByName: batch.approvedByName,
      approvedByUserId: batch.approvedByUserId,
      approvedAt: batch.approvedAt,
      notes: `Payout batch ${batch.id}`,
      dueDate: batch.payoutDueDate || payoutDueDate(batch.billingPeriod, 15),
      createdAt: now,
      updatedAt: now,
    })
    .catch(() => undefined);

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.actorName,
    action: "payout.paid",
    entityType: "landlord_payout_batch",
    entityId: batch.id,
    summary: `${formatKES(batch.netLandlordPayable)} paid to ${batch.landlordName} (ref ${reference}).`,
  });

  if (input.notify !== false && batch.landlordPhone) {
    const body = [
      `*${formatKES(batch.netLandlordPayable)} sent to ${batch.landlordName}*`,
      `Period: ${batch.billingPeriod}`,
      `Gross collected: ${formatKES(batch.grossCollected)}`,
      `Commission (${batch.commissionRate}% of rent): ${formatKES(batch.commissionAmount)}`,
      batch.expensesAmount ? `Approved expenses: ${formatKES(batch.expensesAmount)}` : "",
      `Reference: ${reference}`,
      `Powered by Ambua Nest Realty`,
    ]
      .filter(Boolean)
      .join("\n");
    void dispatchWhatsApp({
      agencyId: input.agencyId,
      to: batch.landlordPhone,
      body,
      urgent: true,
      idempotencyKey: `payout:${batch.id}:paid`,
      relatedType: "notice",
    }).catch(() => undefined);
  }

  return { ok: true, batch: paid };
}

/**
 * Commission owed to the agency on a direct-to-landlord plot.
 *
 * The landlord already holds the rent, so the agency is not paying out — it is
 * invoicing. Returns the amount plus a copy-ready settlement prompt.
 */
export async function commissionSettlementForPlot(input: {
  agencyId: string;
  plotId: string;
  billingPeriod: string;
}): Promise<{
  ok: boolean;
  error?: string;
  amount?: number;
  rate?: number;
  rentCollected?: number;
  landlordName?: string;
  landlordPhone?: string;
  collectionMode?: CollectionMode;
  prompt?: string;
}> {
  const snapshot = await plotCollectionSnapshot(input);
  if (!snapshot) return { ok: false, error: "Plot not found in this agency." };

  if (snapshot.collectionMode !== "direct_to_landlord") {
    return {
      ok: false,
      error:
        "This plot is agency-collected — the landlord is paid a net payout, not a commission invoice.",
      collectionMode: snapshot.collectionMode,
    };
  }

  const amount = snapshot.payable.commissionAmount;
  const prompt = [
    `*Commission settlement — ${snapshot.landlordName}*`,
    `Period: ${snapshot.billingPeriod}`,
    `Rent received directly by you: ${formatKES(snapshot.payable.rentCollected)}`,
    `Commission (${snapshot.commissionRate}%): ${formatKES(amount)}`,
    `Utilities collected on your behalf: ${formatKES(snapshot.payable.passThroughUtilities)}`,
    `Please send ${formatKES(amount)} to the agency Paybill and share the M-Pesa code.`,
    `Powered by Ambua Nest Realty`,
  ].join("\n");

  return {
    ok: true,
    amount,
    rate: snapshot.commissionRate,
    rentCollected: snapshot.payable.rentCollected,
    landlordName: snapshot.landlordName,
    landlordPhone: snapshot.landlordPhone,
    collectionMode: snapshot.collectionMode,
    prompt,
  };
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

/** Monthly totals for the payouts screen. */
export function payoutTotals(
  batches: Array<typeof landlordPayoutBatches.$inferSelect>
): {
  plots: number;
  gross: number;
  commission: number;
  expenses: number;
  netPayable: number;
  approved: number;
  paid: number;
  pending: number;
} {
  const sum = (fn: (row: typeof landlordPayoutBatches.$inferSelect) => number) =>
    Math.round(batches.reduce((acc, row) => acc + (Number(fn(row)) || 0), 0) * 100) / 100;
  return {
    plots: batches.length,
    gross: sum((row) => row.grossCollected),
    commission: sum((row) => row.commissionAmount),
    expenses: sum((row) => row.expensesAmount),
    netPayable: sum((row) => row.netLandlordPayable),
    approved: batches.filter((row) => row.status === "approved").length,
    paid: batches.filter((row) => row.status === "paid").length,
    pending: batches.filter((row) => row.status === "draft" || row.status === "pending_approval")
      .length,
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
