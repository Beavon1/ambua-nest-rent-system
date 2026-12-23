/**
 * Moves a misposted payment to the right unit.
 *
 * The ledger row keeps its id and transaction code, so nothing is voided or
 * typed again. Balances, credits, arrears and payout figures are all computed
 * from the unit and plot on the row, so both units are right as soon as the
 * move commits. Draft landlord statements store their figures, so those are
 * refreshed here.
 */
import crypto from "crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  bankMessages,
  landlordPayoutBatches,
  mpesaIngestionEvents,
  mpesaSubmissions,
  paymentIntakeRows,
  payments,
  plots,
  receiptVerifications,
  stkPushRequests,
  tenants,
} from "@/db/schema";
import { writeAuditLog } from "./audit";
import { upsertPayoutBatch } from "./collection-modes";
import { formatKES, formatPeriodLabel, formatShortDate } from "./format";
import { lockPaymentGroup, type AdjustmentResult } from "./payment-adjustments";
import { isVoidedPayment, rentCredit, roundMoney } from "./payment-allocation";
import { resolvePlotTerms } from "./plot-terms";
import type { ActorContext } from "./rbac";
import { dispatchWhatsApp, type DispatchOutcome } from "./whatsapp-dispatch";

export interface ReassignedUnit {
  tenantId: string;
  tenantName: string;
  phone: string;
  unitNumber: string;
  plotId: string;
  plotName: string;
}

export interface ReassignResult {
  paymentIds: string[];
  total: number;
  from: ReassignedUnit;
  to: ReassignedUnit;
  /** Statements whose approved figures did not change with the move. */
  warnings: string[];
}

const failure = (status: number, code: string, error: string) =>
  ({ ok: false, status, code, error }) as const;

export async function reassignPayment(input: {
  agencyId: string;
  paymentId: string;
  /** Unit the user saw the payment on; a stale screen is refused. */
  fromTenantId: string;
  toTenantId: string;
  reason: string;
  actor: ActorContext;
}): Promise<AdjustmentResult<ReassignResult>> {
  const { agencyId } = input;
  const unitRow = (tenantId: string) =>
    and(eq(tenants.id, tenantId), eq(tenants.agencyId, agencyId), eq(plots.agencyId, agencyId));

  const moved = await db.transaction(async (tx) => {
    // The unit is locked first, so it cannot be vacated or deleted meanwhile.
    const [target] = await tx
      .select({ tenant: tenants, plot: plots })
      .from(tenants)
      .innerJoin(plots, eq(plots.id, tenants.plotId))
      .where(unitRow(input.toTenantId))
      .for("update", { of: tenants });
    if (!target) return failure(404, "UNIT_NOT_FOUND", "The unit to move this payment to was not found.");
    if (target.tenant.status !== "active" && target.tenant.status !== "notice") {
      return failure(
        409,
        "UNIT_VACANT",
        `Unit ${target.tenant.unitNumber} has no current tenant. Add the tenant first.`
      );
    }

    const group = await lockPaymentGroup(tx, agencyId, input.paymentId);
    const selected = group.find((row) => row.id === input.paymentId);
    if (!selected) return failure(404, "NOT_FOUND", "Payment not found.");
    if (isVoidedPayment(selected)) {
      return failure(409, "ALREADY_VOIDED", "This payment was voided, so it cannot be moved.");
    }
    if (selected.tenantId === target.tenant.id) {
      return failure(409, "SAME_UNIT", "This payment is already on that unit.");
    }
    if (selected.tenantId !== input.fromTenantId) {
      return failure(
        409,
        "ALREADY_MOVED",
        "Someone else already moved this payment. Refresh and check it again."
      );
    }
    const [source] = await tx
      .select({ tenant: tenants, plot: plots })
      .from(tenants)
      .innerJoin(plots, eq(plots.id, tenants.plotId))
      .where(unitRow(selected.tenantId));
    if (!source) return failure(404, "NOT_FOUND", "Payment not found.");

    // Split lines on the wrong unit move together. Lines that were deliberately
    // put on another unit stay where they are.
    const rows = group.filter((row) => !isVoidedPayment(row) && row.tenantId === selected.tenantId);
    const ids = rows.map((row) => row.id);
    const [agency] = await tx.select().from(agencies).where(eq(agencies.id, agencyId)).limit(1);
    const unit = { tenantId: target.tenant.id, plotId: target.plot.id };
    const now = new Date();
    await tx
      .update(payments)
      .set({
        ...unit,
        collectionMode: resolvePlotTerms(target.plot, agency).collectionMode,
        creditApplied: 0,
        // The receipt now names another tenant: the landlord has not signed that
        // one, and it has not been sent to anyone.
        landlordSignatureSnapshot: "",
        landlordStampJson: "{}",
        landlordSignedAt: "",
        landlordSignedByName: "",
        whatsappReceiptStatus: "manual_ready",
        whatsappReceiptSentAt: "",
        whatsappReceiptError: "",
        whatsappReceiptMessageId: "",
        updatedAt: now,
      })
      .where(and(eq(payments.agencyId, agencyId), inArray(payments.id, ids)));

    // Records that point at the payment follow it. The intake rows also teach
    // the matcher who a repeat payer is, so they must not keep the wrong unit.
    await tx
      .update(mpesaSubmissions)
      .set(unit)
      .where(and(eq(mpesaSubmissions.agencyId, agencyId), inArray(mpesaSubmissions.paymentId, ids)));
    await tx
      .update(mpesaIngestionEvents)
      .set({ ...unit, updatedAt: now })
      .where(
        and(eq(mpesaIngestionEvents.agencyId, agencyId), inArray(mpesaIngestionEvents.paymentId, ids))
      );
    await tx
      .update(paymentIntakeRows)
      .set({
        matchedTenantId: unit.tenantId,
        matchedPlotId: unit.plotId,
        matchedTenantName: target.tenant.fullName,
        updatedAt: now,
      })
      .where(and(eq(paymentIntakeRows.agencyId, agencyId), inArray(paymentIntakeRows.paymentId, ids)));
    await tx
      .update(stkPushRequests)
      .set({ ...unit, updatedAt: now })
      .where(and(eq(stkPushRequests.agencyId, agencyId), inArray(stkPushRequests.paymentId, ids)));
    await tx
      .update(bankMessages)
      .set({
        matchedTenantId: unit.tenantId,
        matchedSummary: `Moved to ${target.tenant.fullName} (Unit ${target.tenant.unitNumber}, ${target.plot.name})`,
      })
      .where(and(eq(bankMessages.agencyId, agencyId), inArray(bankMessages.matchedPaymentId, ids)));
    // A receipt link given to the first tenant must not show the second one.
    await tx
      .update(receiptVerifications)
      .set({ revokedAt: now.toISOString() })
      .where(
        and(
          eq(receiptVerifications.agencyId, agencyId),
          inArray(receiptVerifications.paymentId, ids),
          eq(receiptVerifications.revokedAt, "")
        )
      );
    return { ok: true as const, rows, source, target };
  });
  if (!moved.ok) return moved;

  const { rows, source, target } = moved;
  const describe = ({ tenant, plot }: typeof source): ReassignedUnit => ({
    tenantId: tenant.id,
    tenantName: tenant.fullName,
    phone: tenant.phone,
    unitNumber: tenant.unitNumber,
    plotId: plot.id,
    plotName: plot.name,
  });
  const from = describe(source);
  const to = describe(target);
  const total = roundMoney(rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0));
  const first = rows[0];

  await writeAuditLog({
    agencyId,
    actor: input.actor,
    action: "payment_reassigned",
    entityType: "payment",
    entityId: input.paymentId,
    summary: `${input.actor.actorName || "Agency Admin"} moved ${formatKES(total)} (${
      first.mpesaCode || first.paymentMethod
    }) from ${from.tenantName}, ${from.plotName} Unit ${from.unitNumber} to ${to.tenantName}, ${
      to.plotName
    } Unit ${to.unitNumber}. Reason: ${input.reason}`,
    before: {
      ...from,
      phone: undefined,
      landlordSignedAt: first.landlordSignedAt,
      landlordSignedByName: first.landlordSignedByName,
    },
    after: { ...to, phone: undefined, reason: input.reason },
    metadata: {
      source: "payment_reassign",
      paymentIds: rows.map((row) => row.id),
      mpesaCode: first.mpesaCode,
      staffUserId: input.actor.userId || "",
      staffRole: input.actor.staffRole || "",
    },
  });

  const warnings =
    from.plotId === to.plotId
      ? []
      : await refreshDraftStatements({
          agencyId,
          plotIds: [from.plotId, to.plotId],
          periods: [...new Set(rows.map((row) => row.billingPeriod))],
          actorName: input.actor.actorName || "Agency Admin",
        });
  return { ok: true, paymentIds: rows.map((row) => row.id), total, from, to, warnings };
}

/** Recomputes draft statements and names the ones the move could not change. */
async function refreshDraftStatements(input: {
  agencyId: string;
  plotIds: string[];
  periods: string[];
  actorName: string;
}): Promise<string[]> {
  const batches = await db
    .select({ batch: landlordPayoutBatches, plotName: plots.name })
    .from(landlordPayoutBatches)
    .innerJoin(plots, eq(plots.id, landlordPayoutBatches.plotId))
    .where(
      and(
        eq(landlordPayoutBatches.agencyId, input.agencyId),
        inArray(landlordPayoutBatches.plotId, input.plotIds),
        inArray(landlordPayoutBatches.billingPeriod, input.periods),
        ne(landlordPayoutBatches.status, "rejected")
      )
    );
  const warnings: string[] = [];
  for (const { batch, plotName } of batches) {
    const label = `${plotName}, ${formatPeriodLabel(batch.billingPeriod)}`;
    if (batch.status === "approved" || batch.status === "paid") {
      warnings.push(
        batch.status === "paid"
          ? `The landlord statement for ${label} is already paid, so its figures did not change. Settle the difference with the landlord.`
          : `The landlord statement for ${label} is already approved, so its figures did not change. Reopen it to include this move.`
      );
      continue;
    }
    // The move is already saved, so a failure here must not report it as failed.
    const refreshed = await upsertPayoutBatch({
      agencyId: input.agencyId,
      plotId: batch.plotId,
      billingPeriod: batch.billingPeriod,
      actorName: input.actorName,
    }).catch((error) => {
      console.error("[payment-reassign] statement refresh failed:", error);
      return { ok: false };
    });
    if (!refreshed.ok) {
      warnings.push(`The draft statement for ${label} was not refreshed. Open it in Landlord Payouts and save it again.`);
    }
  }
  return warnings;
}

/** Rent still open on one unit and month, by the same rule as the receipt. */
async function openRentBalance(tenantId: string, billingPeriod: string): Promise<number> {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  if (!tenant || (tenant.status !== "active" && tenant.status !== "notice")) return 0;
  const rows = await db
    .select()
    .from(payments)
    .where(and(eq(payments.tenantId, tenantId), eq(payments.billingPeriod, billingPeriod)));
  const expected =
    (Number(tenant.monthlyRent) || 0) +
    Math.max(0, Number(tenant.arrearsBroughtForward) || 0) +
    (tenant.lockoutActive ? Math.max(0, Number(tenant.lockoutPenaltyDue) || 0) : 0);
  return Math.max(0, roundMoney(expected - rows.reduce((sum, row) => sum + rentCredit(row), 0)));
}

/**
 * Tells the first tenant that the payment came off their account. The message
 * never says whose payment it was.
 */
export async function sendCorrectionNote(input: {
  agencyId: string;
  paymentId: string;
  from: ReassignedUnit;
  total: number;
}): Promise<{ outcome: DispatchOutcome; error: string; waLink: string }> {
  const [[payment], [agency]] = await Promise.all([
    db.select().from(payments).where(eq(payments.id, input.paymentId)).limit(1),
    db.select().from(agencies).where(eq(agencies.id, input.agencyId)).limit(1),
  ]);
  if (!payment) return { outcome: "failed", error: "Payment not found.", waLink: "" };
  const { from } = input;
  const agencyName = agency?.displayName || agency?.name || "Your agency";
  const period = formatPeriodLabel(payment.billingPeriod);
  const balance = await openRentBalance(from.tenantId, payment.billingPeriod);
  const body = [
    `*${agencyName}: payment correction*`,
    "",
    `Dear ${from.tenantName},`,
    `${formatKES(input.total)}${payment.mpesaCode ? ` (ref ${payment.mpesaCode})` : ""} dated ${formatShortDate(
      payment.paymentDate
    )} was recorded on your account for ${from.plotName}, Unit ${from.unitNumber} by mistake. It was another tenant's payment, so we have removed it. Please ignore any receipt you got for it.`,
    "",
    balance > 0
      ? `Your rent balance for ${period} is now ${formatKES(balance)}.`
      : `Your rent for ${period} has no balance.`,
    `If you did send this money yourself, please contact us${agency?.phone ? ` on ${agency.phone}` : ""}.`,
  ].join("\n");
  const sent = await dispatchWhatsApp({
    agencyId: input.agencyId,
    to: from.phone,
    body,
    // One key per move, because the same payment can be corrected twice.
    idempotencyKey: `payment:${payment.id}:correction:${crypto.randomUUID().slice(0, 8)}`,
    relatedType: "payment",
  });
  return { outcome: sent.outcome, error: sent.error, waLink: sent.waLinkTo ?? "" };
}
