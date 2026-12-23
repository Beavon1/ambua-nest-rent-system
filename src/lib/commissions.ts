/**
 * Landlord commission ledger: one row per plot and month, from the same
 * settlement figures as the payout statement.
 *
 * Status rules
 *   PAID     the month is settled (remitted, or the commission was received)
 *   OVERDUE  today (EAT) is past the end of the plot's settlement window
 *   PENDING  anything else
 *
 * The commission proof paste (`recordCommissionProof`) stores the landlord's
 * M-Pesa proof verbatim, stamps the remittance with
 * “COMMISSION PAID — VERIFIED BY AMBUA NEST REALTY”, and writes the immutable
 * audit entry.
 */
import crypto from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  commissionProofs,
  plots,
  remittances,
  tenants,
} from "@/db/schema";
import { buildSettlements } from "./collection-modes";
import { commissionLabel, type CollectionMode } from "./plot-terms";
import { formatKESDecimal, formatPeriodLabel, normalizeMpesaCode } from "./format";
import { parseMpesaMessage } from "./mpesa";
import { daysUntilEAT, eatDateISO, formatEAT } from "./time-eat";
import { dispatchWhatsApp } from "./whatsapp-dispatch";
import { writeAuditLog } from "./audit";

export type CommissionStatus = "PENDING" | "PAID" | "OVERDUE";

export const COMMISSION_STAMP_LABEL =
  "COMMISSION PAID — VERIFIED BY AMBUA NEST REALTY";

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
  /** Payable to the agency; 0 when the agency collects the rent. */
  amountDueToAgency: number;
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
  const [tenantRows, remittanceRows] = plotIds.length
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
      ])
    : [[], []];
  const today = eatDateISO();

  const rows = snapshots.map((row): CommissionLedgerRow => {
    const remittance = remittanceRows.find((item) => item.plotId === row.plotId);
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
      arrearsAmount: tenantRows
        .filter((tenant) => tenant.plotId === row.plotId && tenant.status === "active")
        .reduce((sum, tenant) => sum + (Number(tenant.arrearsBroughtForward) || 0), 0),
      deductionAmount: row.payable.expensesAmount,
      netRemitted: row.payable.netLandlordPayable,
      amountDueToAgency: row.payable.amountDueToAgency,
      dueDate: row.windowEnd,
      status: row.flag === "settled" ? "PAID" : row.flag === "overdue" ? "OVERDUE" : "PENDING",
      daysToDue: daysUntilEAT(row.windowEnd, today),
      remittanceId: remittance?.id ?? "",
      verifiedAt: remittance?.verifiedAt ?? "",
      verifiedBy: remittance?.verifiedBy ?? "",
      proofCode: remittance?.proofCode ?? "",
      proofAmount: Number(remittance?.proofAmount) || 0,
      proofMessageAt: remittance?.proofMessageAt ?? "",
      stampLabel: remittance?.stampLabel ?? "",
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
  code?: "PLOT_NOT_FOUND" | "DUPLICATE_PROOF" | "ALREADY_SETTLED" | "AGENCY_COLLECTS";
  proofId?: string;
  remittanceId?: string;
  commissionAmount?: number;
  proofAmount?: number;
  mpesaCode?: string;
  stampLabel?: string;
  whatsappOutcome?: string;
}

/**
 * Captures a landlord commission proof paste and counter-stamps the remittance.
 */
export async function recordCommissionProof(
  input: RecordCommissionProofInput
): Promise<RecordCommissionProofResult> {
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
  const amount = Number(input.overrideAmount || parsed.amount) || 0;
  const messageAt = input.overrideMessageAt || parsed.paymentDate || eatDateISO();

  if (!mpesaCode) {
    return { ok: false, error: "Could not detect an M-Pesa code in the proof message." };
  }
  if (amount <= 0) {
    return { ok: false, error: "Could not detect the amount in the proof message." };
  }

  const [existingProof] = await db
    .select({ id: commissionProofs.id })
    .from(commissionProofs)
    .where(
      and(
        eq(commissionProofs.agencyId, input.agencyId),
        eq(commissionProofs.mpesaCode, mpesaCode)
      )
    )
    .limit(1);
  if (existingProof) {
    return {
      ok: false,
      error: `Proof ${mpesaCode} was already captured.`,
      code: "DUPLICATE_PROOF",
    };
  }

  const ledger = await buildCommissionLedger(input.agencyId, {
    plotIds: [plot.id],
    period,
  });
  const row = ledger.rows[0];
  if (row?.collectionMode === "agency_collected_remit") {
    return {
      ok: false,
      error: "The agency collects rent on this plot and has already kept its commission, so the landlord owes nothing.",
      code: "AGENCY_COLLECTS",
    };
  }
  if (row?.status === "PAID") {
    return { ok: false, error: "This month's commission is already settled.", code: "ALREADY_SETTLED" };
  }
  const commissionAmount = row?.commissionAmount ?? 0;
  const amountDue = row?.amountDueToAgency ?? 0;

  const now = new Date().toISOString();
  const dueDate = row?.dueDate ?? "";

  let [remittance] = await db
    .select()
    .from(remittances)
    .where(
      and(
        eq(remittances.agencyId, input.agencyId),
        eq(remittances.plotId, plot.id),
        eq(remittances.billingPeriod, period),
        // Rows written by the payouts screen, and earlier proofs, stay as they are.
        eq(remittances.payoutBatchId, ""),
        eq(remittances.proofCode, "")
      )
    )
    .limit(1);

  const values = {
    agencyId: input.agencyId,
    plotId: plot.id,
    landlordName: plot.landlordName,
    billingPeriod: period,
    grossCollected: row?.grossCollected ?? 0,
    commissionRate: row?.commissionRate ?? 0,
    collectionMode: "direct_to_landlord",
    commissionAmount,
    netRemitted: 0,
    arrearsAmount: row?.arrearsAmount ?? 0,
    deductionAmount: row?.deductionAmount ?? 0,
    remittanceDate: messageAt,
    dueDate,
    referenceCode: mpesaCode,
    paymentMethod: "M-Pesa",
    status: "remitted",
    stampLabel: COMMISSION_STAMP_LABEL,
    notes: `Commission proof ${mpesaCode} · ${formatKESDecimal(amount)} received ${messageAt}`,
    proofRawMessage: input.rawMessage.slice(0, 2000),
    proofCode: mpesaCode,
    proofAmount: amount,
    proofMessageAt: messageAt,
    verifiedAt: now,
    verifiedBy: input.actorName,
    updatedAt: new Date(),
  };

  if (remittance) {
    [remittance] = await db
      .update(remittances)
      .set(values)
      .where(eq(remittances.id, remittance.id))
      .returning();
  } else {
    [remittance] = await db
      .insert(remittances)
      .values({
        id: `rem-${crypto.randomUUID().slice(0, 12)}`,
        ...values,
        createdAt: new Date(),
      })
      .returning();
  }

  const [proof] = await db
    .insert(commissionProofs)
    .values({
      id: `cpf-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      remittanceId: remittance.id,
      plotId: plot.id,
      billingPeriod: period,
      rawMessage: input.rawMessage.slice(0, 2000),
      mpesaCode,
      amount,
      messageAt,
      verifiedBy: input.actorName,
      verifiedAt: now,
      stampLabel: COMMISSION_STAMP_LABEL,
      createdAt: new Date(),
    })
    .returning();

  const dispatch = await dispatchWhatsApp({
    agencyId: input.agencyId,
    to: plot.landlordPhone,
    urgent: true,
    idempotencyKey: `commission:${remittance.id}:${mpesaCode}`,
    relatedType: "remittance",
    body: [
      "AMBUA NEST REALTY · COMMISSION VERIFIED",
      `Property: ${plot.name}`,
      `Period: ${formatPeriodLabel(period)}`,
      `Commission (${row?.commissionLabel ?? ""}): ${formatKESDecimal(commissionAmount)}`,
      `Total due to the agency: ${formatKESDecimal(amountDue)}`,
      `Proof: ${mpesaCode} · ${formatKESDecimal(amount)}`,
      `Due by: ${dueDate}`,
      "",
      `${COMMISSION_STAMP_LABEL}`,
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
    entityId: remittance.id,
    summary: `Commission proof ${mpesaCode} (${formatKESDecimal(amount)}) verified for ${plot.name} · ${formatPeriodLabel(period)}`,
    before: { stampLabel: "COLLECTED & REMITTED TO LANDLORD", verifiedAt: "" },
    after: {
      stampLabel: COMMISSION_STAMP_LABEL,
      verifiedAt: now,
      proofCode: mpesaCode,
      proofAmount: amount,
      commissionAmount,
    },
    metadata: { proofId: proof.id, whatsappOutcome: dispatch.outcome, messageAt },
    ip: input.ip ?? "",
    userAgent: input.userAgent ?? "",
  });

  return {
    ok: true,
    proofId: proof.id,
    remittanceId: remittance.id,
    commissionAmount,
    proofAmount: amount,
    mpesaCode,
    stampLabel: COMMISSION_STAMP_LABEL,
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
