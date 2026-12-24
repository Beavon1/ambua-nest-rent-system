/**
 * Landlord commission ledger: one row per plot and month, from the same
 * settlement figures as the payout statement.
 *
 * Model (see `commission-balance.ts`)
 *   COMMISSION_DUE       the receivable on the statement, owed BY the landlord
 *   COMMISSION_RECEIVED  each pasted M-Pesa proof, money received INTO Till 9597373
 *
 * Status rules
 *   PAID     matched receipts cover the amount due (to the cent)
 *   OVERDUE  today (EAT) is past the end of the plot's settlement window
 *   PENDING  anything else, including part-paid months
 *
 * Money is never marked settled on the strength of a proof alone. Part payments
 * and overpayments are kept as receipts and flagged for review.
 */
import crypto from "crypto";
import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import { agencies, commissionProofs, plots, remittances, tenants } from "@/db/schema";
import { buildSettlements } from "./collection-modes";
import { commissionLabel, isCollectionMode, type CollectionMode } from "./plot-terms";
import { formatKESDecimal, formatPeriodLabel, normalizeMpesaCode } from "./format";
import { hashRawMessage, parseMpesaMessage } from "./mpesa";
import { daysUntilEAT, eatDateISO, formatEAT } from "./time-eat";
import { dispatchWhatsApp } from "./whatsapp-dispatch";
import { writeAuditLog } from "./audit";
import { roundMoney } from "./payment-allocation";
import {
  COMMISSION_DUE,
  COMMISSION_PART_STAMP_LABEL,
  COMMISSION_RECEIVED,
  COMMISSION_STAMP_LABEL,
  commissionBalance,
  countableReceipts,
  detectReplay,
  directionOf,
  hintReviewReasons,
  matchMessageHints,
  receiptMatchStatus,
  type BalanceStatus,
  type CommissionBalance,
} from "./commission-balance";

export { COMMISSION_STAMP_LABEL, COMMISSION_PART_STAMP_LABEL };

export type CommissionStatus = "PENDING" | "PAID" | "OVERDUE";

/** Names that belong to the agency's own Till and are never a payer hint. */
const AGENCY_OWN_NAMES = ["Beavon Atambo"];

export interface CommissionReceipt {
  id: string;
  entryType: typeof COMMISSION_RECEIVED;
  direction: ReturnType<typeof directionOf>;
  mpesaCode: string;
  amount: number;
  messageAt: string;
  verifiedBy: string;
  verifiedAt: string;
  matchStatus: string;
  needsReview: boolean;
  reviewReason: string;
  landlordHint: string;
  propertyHint: string;
}

export interface CommissionLedgerRow {
  plotId: string;
  plotName: string;
  landlordName: string;
  landlordPhone: string;
  billingPeriod: string;
  grossCollected: number;
  collectionMode: CollectionMode;
  commissionRate: number;
  /** "7.5%" or "KES 3,000 flat". */
  commissionLabel: string;
  commissionAmount: number;
  arrearsAmount: number;
  deductionAmount: number;
  /** Payable to the landlord; 0 when the landlord collects the rent. */
  netRemitted: number;
  /** Payable BY the landlord to the agency (COMMISSION_DUE); 0 when the agency collects. */
  amountDueToAgency: number;
  /** Same as `amountDueToAgency`, under the ledger's own name. */
  dueAmount: number;
  /** Sum of matched COMMISSION_RECEIVED entries plus any payout-screen settlement. */
  receivedAmount: number;
  outstandingAmount: number;
  /** "" for agency-collected plots, which have no commission receivable. */
  balanceStatus: BalanceStatus | "";
  needsReview: boolean;
  reviewReasons: string[];
  dueDate: string;
  status: CommissionStatus;
  daysToDue: number;
  remittanceId: string;
  verifiedAt: string;
  verifiedBy: string;
  proofCode: string;
  proofAmount: number;
  proofMessageAt: string;
  stampLabel: string;
  /** The receivable and every counted receipt, in order. */
  entries: Array<
    | { entryType: typeof COMMISSION_DUE; direction: ReturnType<typeof directionOf>; amount: number }
    | CommissionReceipt
  >;
  receipts: CommissionReceipt[];
}

export interface CommissionLedger {
  rows: CommissionLedgerRow[];
  totals: {
    plots: number;
    grossCollected: number;
    commissionAmount: number;
    netRemitted: number;
    amountDueToAgency: number;
    paid: number;
    pending: number;
    overdue: number;
    needsReview: number;
  };
}

/** Builds the commission ledger for one period across the caller's plots. */
export async function buildCommissionLedger(
  agencyId: string,
  options: { plotIds?: string[]; period: string }
): Promise<CommissionLedger> {
  const period = /^\d{4}-\d{2}$/.test(options.period) ? options.period : eatDateISO().slice(0, 7);
  const snapshots = await buildSettlements({ agencyId, plotIds: options.plotIds, periods: [period] });
  const plotIds = snapshots.map((row) => row.plotId);
  const [tenantRows, remittanceRows, proofRows] = plotIds.length
    ? await Promise.all([
        db
          .select()
          .from(tenants)
          .where(and(eq(tenants.agencyId, agencyId), inArray(tenants.plotId, plotIds))),
        db
          .select()
          .from(remittances)
          .where(
            and(
              eq(remittances.agencyId, agencyId),
              inArray(remittances.plotId, plotIds),
              eq(remittances.billingPeriod, period)
            )
          ),
        db
          .select()
          .from(commissionProofs)
          .where(
            and(
              eq(commissionProofs.agencyId, agencyId),
              inArray(commissionProofs.plotId, plotIds),
              eq(commissionProofs.billingPeriod, period)
            )
          )
          .orderBy(commissionProofs.createdAt),
      ])
    : [[], [], []];
  const today = eatDateISO();

  const rows = snapshots.map((row): CommissionLedgerRow => {
    const direct = row.collectionMode === "direct_to_landlord";
    // The invoice row is the plot's own commission record (no payout batch, no proof code).
    const invoice = remittanceRows.find(
      (item) =>
        item.plotId === row.plotId &&
        item.payoutBatchId === "" &&
        item.proofCode === "" &&
        item.collectionMode === "direct_to_landlord"
    );
    const receiptRows = countableReceipts(proofRows, {
      agencyId,
      plotId: row.plotId,
      billingPeriod: period,
    });
    const receipts: CommissionReceipt[] = receiptRows.map((proof) => {
      const reviewReason = proof.reviewReason ?? "";
      return {
        id: proof.id,
        entryType: COMMISSION_RECEIVED,
        direction: directionOf(COMMISSION_RECEIVED),
        mpesaCode: proof.mpesaCode,
        amount: roundMoney(Number(proof.amount) || 0),
        messageAt: proof.messageAt,
        verifiedBy: proof.verifiedBy,
        verifiedAt: proof.verifiedAt,
        matchStatus: proof.matchStatus ?? "matched",
        needsReview: Boolean(proof.needsReview),
        reviewReason,
        landlordHint: proof.landlordHint ?? "",
        propertyHint: proof.propertyHint ?? "",
      };
    });
    const latest = receipts.at(-1);

    // For direct plots, `settledAmount` already includes receipts and any
    // payout-screen settlement, so the balance is read from the snapshot.
    const balance: CommissionBalance | null = direct
      ? commissionBalance({ due: row.amount, receipts: [{ amount: row.settledAmount }] })
      : null;

    const tenantArrears = tenantRows
      .filter((tenant) => tenant.plotId === row.plotId && tenant.status === "active")
      .reduce((sum, tenant) => sum + (Number(tenant.arrearsBroughtForward) || 0), 0);

    return {
      plotId: row.plotId,
      plotName: row.plotName,
      landlordName: row.landlordName,
      landlordPhone: row.landlordPhone,
      billingPeriod: period,
      grossCollected: row.payable.rentCollected,
      collectionMode: row.collectionMode,
      commissionRate: row.payable.commissionRate,
      commissionLabel: commissionLabel(row.payable),
      commissionAmount: row.payable.commissionAmount,
      arrearsAmount: tenantArrears,
      deductionAmount: row.payable.expensesAmount,
      netRemitted: row.payable.netLandlordPayable,
      amountDueToAgency: row.payable.amountDueToAgency,
      dueAmount: direct ? row.amount : 0,
      receivedAmount: direct ? (balance?.receivedAmount ?? 0) : row.settledAmount,
      outstandingAmount: direct ? (balance?.outstanding ?? 0) : row.outstanding,
      balanceStatus: balance ? balance.status : "",
      needsReview: balance ? balance.needsReview || receipts.some((r) => r.needsReview) : false,
      reviewReasons: [
        ...new Set([
          ...(balance?.reviewReasons ?? []),
          ...receipts.filter((r) => r.needsReview && r.reviewReason).map((r) => `${r.mpesaCode}: ${r.reviewReason}`),
        ]),
      ],
      dueDate: row.windowEnd,
      status: row.flag === "settled" ? "PAID" : row.flag === "overdue" ? "OVERDUE" : "PENDING",
      daysToDue: daysUntilEAT(row.windowEnd, today),
      remittanceId: invoice?.id ?? "",
      verifiedAt: latest?.verifiedAt ?? "",
      verifiedBy: latest?.verifiedBy ?? "",
      proofCode: latest?.mpesaCode ?? "",
      proofAmount: latest?.amount ?? 0,
      proofMessageAt: latest?.messageAt ?? "",
      stampLabel: invoice?.stampLabel ?? "",
      entries: direct
        ? [{ entryType: COMMISSION_DUE, direction: directionOf(COMMISSION_DUE), amount: row.amount }, ...receipts]
        : [],
      receipts,
    };
  });

  return {
    rows,
    totals: {
      plots: rows.length,
      grossCollected: rows.reduce((s, r) => s + r.grossCollected, 0),
      commissionAmount: rows.reduce((s, r) => s + r.commissionAmount, 0),
      netRemitted: rows.reduce((s, r) => s + r.netRemitted, 0),
      amountDueToAgency: rows.reduce((s, r) => s + r.amountDueToAgency, 0),
      paid: rows.filter((r) => r.status === "PAID").length,
      pending: rows.filter((r) => r.status === "PENDING").length,
      overdue: rows.filter((r) => r.status === "OVERDUE").length,
      needsReview: rows.filter((r) => r.needsReview).length,
    },
  };
}

export interface RecordCommissionProofInput {
  agencyId: string;
  plotId: string;
  billingPeriod: string;
  rawMessage: string;
  /** Optional overrides when the pasted text is partial. */
  overrideCode?: string;
  overrideAmount?: number;
  overrideMessageAt?: string;
  actorName: string;
  actorRole: "admin";
  actorScope?: string;
  ip?: string;
  userAgent?: string;
}

export interface RecordCommissionProofResult {
  ok: boolean;
  error?: string;
  code?:
    | "PLOT_NOT_FOUND"
    | "DUPLICATE_PROOF"
    | "AGENCY_COLLECTS"
    | "INVALID_PROOF";
  /**
   * Why an agency-collected plot was refused: the plot's own setting, or the
   * agency default it inherits (a blank plot setting is the common case).
   */
  collectionModeSource?: "plot" | "agency_default";
  proofId?: string;
  remittanceId?: string;
  /** The receivable (COMMISSION_DUE) for the month. */
  dueAmount?: number;
  commissionAmount?: number;
  proofAmount?: number;
  receivedAmount?: number;
  outstandingAmount?: number;
  balanceStatus?: BalanceStatus;
  matchStatus?: "matched" | "partial" | "overpaid";
  needsReview?: boolean;
  reviewReasons?: string[];
  landlordHint?: string;
  propertyHint?: string;
  mpesaCode?: string;
  stampLabel?: string;
  whatsappOutcome?: string;
}

/**
 * Records a landlord's commission payment proof as a COMMISSION_RECEIVED entry
 * against the month's COMMISSION_DUE. The message is stored verbatim. The
 * month is marked settled only when all matched receipts cover the amount due,
 * and part payments and overpayments are flagged for review.
 */
export async function recordCommissionProof(
  input: RecordCommissionProofInput
): Promise<RecordCommissionProofResult> {
  // Plot lookup is agency-scoped: a plot id from another agency is "not found".
  const [plot] = await db
    .select()
    .from(plots)
    .where(and(eq(plots.id, input.plotId), eq(plots.agencyId, input.agencyId)))
    .limit(1);
  if (!plot) return { ok: false, error: "Property not found in this agency.", code: "PLOT_NOT_FOUND" };

  const period = /^\d{4}-\d{2}$/.test(input.billingPeriod)
    ? input.billingPeriod
    : eatDateISO().slice(0, 7);
  const parsed = parseMpesaMessage(input.rawMessage);
  const mpesaCode = normalizeMpesaCode(input.overrideCode || parsed.mpesaCode);
  const amount = roundMoney(Number(input.overrideAmount || parsed.amount) || 0);
  const messageAt = input.overrideMessageAt || parsed.paymentDate || eatDateISO();
  const messageHash = hashRawMessage(input.rawMessage);

  if (!mpesaCode) {
    return { ok: false, error: "Could not detect an M-Pesa code in the proof message.", code: "INVALID_PROOF" };
  }
  if (amount <= 0) {
    return { ok: false, error: "Could not detect the amount in the proof message.", code: "INVALID_PROOF" };
  }

  // Replay check, scoped to this agency: the same M-Pesa code, or the same message text.
  const candidates = await db
    .select({ mpesaCode: commissionProofs.mpesaCode, messageHash: commissionProofs.messageHash })
    .from(commissionProofs)
    .where(
      and(
        eq(commissionProofs.agencyId, input.agencyId),
        or(eq(commissionProofs.mpesaCode, mpesaCode), eq(commissionProofs.messageHash, messageHash))
      )
    );
  const replay = detectReplay({ mpesaCode, messageHash, existing: candidates });
  if (replay.duplicate) {
    // Refused, but still on the audit trail so repeated pastes are visible.
    await writeAuditLog({
      agencyId: input.agencyId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      actorPortal: "admin",
      actorScope: input.actorScope ?? "",
      action: "commission.proof_replay_blocked",
      entityType: "commission_proof",
      entityId: plot.id,
      summary: `Repeated commission proof ${mpesaCode} refused for ${plot.name} · ${formatPeriodLabel(period)}`,
      metadata: { mpesaCode, reason: replay.reason, billingPeriod: period },
      ip: input.ip ?? "",
      userAgent: input.userAgent ?? "",
    });
    return {
      ok: false,
      error: `Proof ${mpesaCode} was already captured.`,
      code: "DUPLICATE_PROOF",
      mpesaCode,
    };
  }

  const ledger = await buildCommissionLedger(input.agencyId, { plotIds: [plot.id], period });
  const row = ledger.rows[0];
  if (!row) return { ok: false, error: "Property not found in this agency.", code: "PLOT_NOT_FOUND" };
  if (row.collectionMode === "agency_collected_remit") {
    // A blank plot setting follows the agency default. Say which one applied,
    // because the fix differs: the plot's own setting, or the agency default.
    const inherited = !isCollectionMode(plot.collectionMode);
    return {
      ok: false,
      code: "AGENCY_COLLECTS",
      collectionModeSource: inherited ? "agency_default" : "plot",
      error: inherited
        ? `${plot.name} has no collection mode of its own, so it follows the agency default “Agency collects, then pays landlord”. If tenants pay the landlord directly, set this plot to “Tenants pay landlord directly” (or change the agency default), then paste the message again. Nothing was recorded.`
        : `${plot.name} is set to “Agency collects, then pays landlord”, so the landlord owes no commission and nothing was recorded. If the landlord really pays the commission directly, change this plot’s collection mode first.`,
    };
  }

  const dueAmount = row.dueAmount;
  const priorReceived = row.receivedAmount;
  const projected = commissionBalance({
    due: dueAmount,
    receipts: [{ amount: priorReceived }, { amount }],
  });
  const matchStatus = receiptMatchStatus({ due: dueAmount, priorReceived, amount });

  const [agency] = await db
    .select({ name: agencies.name, displayName: agencies.displayName })
    .from(agencies)
    .where(eq(agencies.id, input.agencyId))
    .limit(1);
  const hints = matchMessageHints({
    parsed,
    landlordName: plot.landlordName,
    plotName: plot.name,
    plotId: plot.id,
    ownNames: [agency?.name ?? "", agency?.displayName ?? "", ...AGENCY_OWN_NAMES],
  });
  const reviewReasons = [...projected.reviewReasons, ...hintReviewReasons(hints)];
  const needsReview = projected.needsReview || hintReviewReasons(hints).length > 0;
  const reviewReason = reviewReasons.join(" ");

  const now = new Date();
  const nowIso = now.toISOString();
  const dueDate = row.dueDate;
  const receivedAfter = projected.receivedAmount;
  const stampLabel = projected.settled ? COMMISSION_STAMP_LABEL : COMMISSION_PART_STAMP_LABEL;

  // One invoice row per plot and month holds the commission record. It is
  // updated in place and never carries a proof code (proofs live in commission_proofs).
  let [invoice] = await db
    .select()
    .from(remittances)
    .where(
      and(
        eq(remittances.agencyId, input.agencyId),
        eq(remittances.plotId, plot.id),
        eq(remittances.billingPeriod, period),
        eq(remittances.collectionMode, "direct_to_landlord"),
        // Rows written by the payouts screen stay as they are.
        eq(remittances.payoutBatchId, ""),
        eq(remittances.proofCode, "")
      )
    )
    .limit(1);

  const invoiceValues = {
    agencyId: input.agencyId,
    plotId: plot.id,
    landlordName: plot.landlordName,
    billingPeriod: period,
    grossCollected: row.grossCollected,
    commissionRate: row.commissionRate,
    collectionMode: "direct_to_landlord",
    commissionAmount: row.commissionAmount,
    netRemitted: 0,
    arrearsAmount: row.arrearsAmount,
    deductionAmount: row.deductionAmount,
    remittanceDate: messageAt,
    dueDate,
    referenceCode: mpesaCode,
    paymentMethod: "M-Pesa",
    status: projected.settled ? "remitted" : "partial",
    stampLabel,
    notes: `Commission due ${formatKESDecimal(dueAmount)} · received ${formatKESDecimal(receivedAfter)}`,
    proofRawMessage: input.rawMessage.slice(0, 4000),
    proofCode: "",
    proofAmount: receivedAfter,
    proofMessageAt: messageAt,
    verifiedAt: nowIso,
    verifiedBy: input.actorName,
    updatedAt: now,
  };

  if (invoice) {
    [invoice] = await db
      .update(remittances)
      .set(invoiceValues)
      .where(eq(remittances.id, invoice.id))
      .returning();
  } else {
    [invoice] = await db
      .insert(remittances)
      .values({
        id: `rem-${crypto.randomUUID().slice(0, 12)}`,
        ...invoiceValues,
        createdAt: now,
      })
      .returning();
  }

  const [proof] = await db
    .insert(commissionProofs)
    .values({
      id: `cpf-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      remittanceId: invoice.id,
      plotId: plot.id,
      billingPeriod: period,
      rawMessage: input.rawMessage.slice(0, 4000),
      mpesaCode,
      amount,
      messageAt,
      verifiedBy: input.actorName,
      verifiedAt: nowIso,
      stampLabel,
      entryType: COMMISSION_RECEIVED,
      matchStatus,
      needsReview,
      reviewReason: reviewReason.slice(0, 600),
      dueAmount,
      landlordHint: hints.landlordHint.slice(0, 120),
      propertyHint: hints.propertyHint.slice(0, 60),
      messageHash,
      createdAt: now,
    })
    .returning();

  const balanceLine = projected.settled
    ? projected.overpaid > 0
      ? `Received ${formatKESDecimal(amount)}. This is more than the amount due, so it is flagged for review.`
      : "Settled in full. Thank you."
    : `Part payment received. Balance still due: ${formatKESDecimal(projected.outstanding)}.`;

  const dispatch = await dispatchWhatsApp({
    agencyId: input.agencyId,
    to: plot.landlordPhone,
    urgent: true,
    idempotencyKey: `commission:${proof.id}:${mpesaCode}`,
    relatedType: "remittance",
    body: [
      projected.settled ? "AMBUA NEST REALTY · COMMISSION VERIFIED" : "AMBUA NEST REALTY · COMMISSION PART PAYMENT",
      `Property: ${plot.name}`,
      `Period: ${formatPeriodLabel(period)}`,
      `Commission (${row.commissionLabel}): ${formatKESDecimal(row.commissionAmount)}`,
      `Total due to the agency: ${formatKESDecimal(dueAmount)}`,
      `Proof: ${mpesaCode} · ${formatKESDecimal(amount)}`,
      balanceLine,
      `Due by: ${dueDate}`,
      "",
      stampLabel,
    ].join("\n"),
  });

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole,
    actorName: input.actorName,
    actorPortal: "admin",
    actorScope: input.actorScope ?? "",
    action: "commission.proof_verified",
    entityType: "remittance",
    entityId: invoice.id,
    summary: `Commission proof ${mpesaCode} (${formatKESDecimal(amount)}) recorded for ${plot.name} · ${formatPeriodLabel(period)} — ${projected.status}`,
    before: { receivedAmount: priorReceived },
    after: {
      receivedAmount: receivedAfter,
      dueAmount,
      balanceStatus: projected.status,
      matchStatus,
      proofCode: mpesaCode,
      proofAmount: amount,
    },
    metadata: {
      proofId: proof.id,
      whatsappOutcome: dispatch.outcome,
      messageAt,
      needsReview,
      reviewReasons,
      entryType: COMMISSION_RECEIVED,
      direction: directionOf(COMMISSION_RECEIVED),
    },
    ip: input.ip ?? "",
    userAgent: input.userAgent ?? "",
  });

  return {
    ok: true,
    proofId: proof.id,
    remittanceId: invoice.id,
    dueAmount,
    commissionAmount: row.commissionAmount,
    proofAmount: amount,
    receivedAmount: receivedAfter,
    outstandingAmount: projected.outstanding,
    balanceStatus: projected.status,
    matchStatus,
    needsReview,
    reviewReasons,
    landlordHint: hints.landlordHint,
    propertyHint: hints.propertyHint,
    mpesaCode,
    stampLabel,
    whatsappOutcome: dispatch.outcome,
  };
}

/** Human label for the commission status, used in the ledger table. */
export function commissionStatusLabel(status: CommissionStatus): {
  label: string;
  className: string;
} {
  if (status === "PAID") {
    return { label: "PAID — verified", className: "bg-emerald-50 text-emerald-900 ring-emerald-300" };
  }
  if (status === "OVERDUE") {
    return { label: "OVERDUE", className: "bg-rose-50 text-rose-900 ring-rose-300" };
  }
  return { label: "PENDING", className: "bg-amber-50 text-amber-900 ring-amber-300" };
}

export { formatEAT };
