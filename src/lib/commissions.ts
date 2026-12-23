/**
 * Landlord commission ledger (settled on each plot's payout day).
 *
 * One row per plot for the billing period:
 *
 *   gross collected  = live rent payments received in the period
 *   commission       = gross × plot rate (falls back to the agency default)
 *   arrears          = rent still owed by tenants on that plot
 *   deductions       = agreed costs carried against the payout
 *   net remitted     = gross − commission − deductions + arrears carry? no —
 *                      arrears reduce the payout, they are never a cost of the
 *                      agency, so: net = gross − commission − deductions
 *
 * Status rules
 *   PAID     — a remittance row for this plot+period has a verified proof
 *   OVERDUE  — today (EAT) is past the payout day and nothing is verified
 *   PENDING  — the payout day has not arrived yet
 *
 * The commission proof paste (`recordCommissionProof`) stores the landlord's
 * M-Pesa proof verbatim, stamps the remittance with
 * “COMMISSION PAID — VERIFIED BY AMBUA NEST REALTY”, and writes the immutable
 * audit entry.
 */
import crypto from "crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  commissionProofs,
  payments,
  plots,
  remittances,
  tenants,
} from "@/db/schema";
import { rentCredit } from "./payment-allocation";
import { formatKES, formatPeriodLabel, normalizeMpesaCode } from "./format";
import { parseMpesaMessage } from "./mpesa";
import { commissionDueDate, daysUntilEAT, eatDateISO, formatEAT } from "./time-eat";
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
  commissionRate: number;
  commissionAmount: number;
  arrearsAmount: number;
  deductionAmount: number;
  netRemitted: number;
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
    paid: number;
    pending: number;
    overdue: number;
  };
}

/** Rates are set per plot (usually 5% or 6%); anything invalid uses the default. */
export function normaliseCommissionRate(value: unknown, fallback = 5): number {
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return fallback;
  return Math.round(rate * 100) / 100;
}

/**
 * Builds the commission ledger for one period across the caller's plots.
 */
export async function buildCommissionLedger(
  agencyId: string,
  options: { plotIds?: string[]; period: string }
): Promise<CommissionLedger> {
  const period = /^\d{4}-\d{2}$/.test(options.period) ? options.period : eatDateISO().slice(0, 7);

  const [plotRows, agencyRow] = await Promise.all([
    db.select().from(plots).where(eq(plots.agencyId, agencyId)),
    db.select().from(agencies).where(eq(agencies.id, agencyId)).limit(1),
  ]);

  const scoped = options.plotIds?.length
    ? plotRows.filter((plot) => options.plotIds?.includes(plot.id))
    : plotRows;
  if (scoped.length === 0) {
    return {
      rows: [],
      totals: {
        plots: 0,
        grossCollected: 0,
        commissionAmount: 0,
        netRemitted: 0,
        paid: 0,
        pending: 0,
        overdue: 0,
      },
    };
  }

  const plotIds = scoped.map((plot) => plot.id);
  const [paymentRows, tenantRows, remittanceRows] = await Promise.all([
    db
      .select()
      .from(payments)
      .where(and(eq(payments.agencyId, agencyId), inArray(payments.plotId, plotIds))),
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
  ]);

  const defaultRate = normaliseCommissionRate(agencyRow[0]?.defaultCommissionRate, 5);
  const today = eatDateISO();

  const rows: CommissionLedgerRow[] = scoped.map((plot) => {
    const dueDate = commissionDueDate(period, plot.payoutDay);
    const grossCollected = paymentRows
      .filter(
        (payment) =>
          payment.plotId === plot.id &&
          payment.billingPeriod === period &&
          payment.approvalStage !== "voided"
      )
      .reduce((sum, payment) => sum + rentCredit(payment), 0);

    const arrearsAmount = tenantRows
      .filter((tenant) => tenant.plotId === plot.id && tenant.status === "active")
      .reduce(
        (sum, tenant) => sum + (Number(tenant.arrearsBroughtForward) || 0),
        0
      );

    const rate = normaliseCommissionRate(plot.commissionRate, defaultRate);
    const remittance = remittanceRows.find((row) => row.plotId === plot.id);
    const deductionAmount = Number(remittance?.deductionAmount) || 0;
    const commissionAmount = Math.round(grossCollected * rate) / 100;
    const netRemitted =
      Math.round((grossCollected - commissionAmount - deductionAmount) * 100) / 100;

    const verifiedAt = remittance?.verifiedAt ?? "";
    const status: CommissionStatus = verifiedAt
      ? "PAID"
      : dueDate && today > dueDate
        ? "OVERDUE"
        : "PENDING";

    return {
      plotId: plot.id,
      plotName: plot.name,
      landlordName: plot.landlordName,
      landlordPhone: plot.landlordPhone,
      billingPeriod: period,
      grossCollected,
      commissionRate: rate,
      commissionAmount,
      arrearsAmount,
      deductionAmount,
      netRemitted,
      dueDate,
      status,
      daysToDue: dueDate ? daysUntilEAT(dueDate, today) : 0,
      remittanceId: remittance?.id ?? "",
      verifiedAt,
      verifiedBy: remittance?.verifiedBy ?? "",
      proofCode: remittance?.proofCode ?? "",
      proofAmount: Number(remittance?.proofAmount) || 0,
      proofMessageAt: remittance?.proofMessageAt ?? "",
      stampLabel: remittance?.stampLabel ?? "COLLECTED & REMITTED TO LANDLORD",
    };
  });

  return {
    rows,
    totals: {
      plots: rows.length,
      grossCollected: rows.reduce((s, r) => s + r.grossCollected, 0),
      commissionAmount: rows.reduce((s, r) => s + r.commissionAmount, 0),
      netRemitted: rows.reduce((s, r) => s + r.netRemitted, 0),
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
  code?: "PLOT_NOT_FOUND" | "AMOUNT_MISMATCH" | "DUPLICATE_PROOF";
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
  const commissionAmount = row?.commissionAmount ?? 0;
  const netRemitted = row?.netRemitted ?? 0;

  const now = new Date().toISOString();
  const dueDate = commissionDueDate(period, plot.payoutDay);

  let [remittance] = await db
    .select()
    .from(remittances)
    .where(
      and(
        eq(remittances.agencyId, input.agencyId),
        eq(remittances.plotId, plot.id),
        eq(remittances.billingPeriod, period)
      )
    )
    .limit(1);

  const values = {
    agencyId: input.agencyId,
    plotId: plot.id,
    landlordName: plot.landlordName,
    billingPeriod: period,
    grossCollected: row?.grossCollected ?? 0,
    commissionRate: row?.commissionRate ?? normaliseCommissionRate(plot.commissionRate),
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
    notes: `Commission proof ${mpesaCode} · ${formatKES(amount)} received ${messageAt}`,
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
      `Commission (${row?.commissionRate ?? 5}%): ${formatKES(commissionAmount)}`,
      `Net payout: ${formatKES(netRemitted)}`,
      `Proof: ${mpesaCode} · ${formatKES(amount)}`,
      `Settlement date: ${dueDate || "payout day of next month"}`,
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
    summary: `Commission proof ${mpesaCode} (${formatKES(amount)}) verified for ${plot.name} · ${formatPeriodLabel(period)}`,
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

/** Counts voided / non-void payments for the reconciliation summary. */
export async function livePaymentsForPlot(agencyId: string, plotId: string) {
  return db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.agencyId, agencyId),
        eq(payments.plotId, plotId),
        ne(payments.approvalStage, "voided")
      )
    );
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
