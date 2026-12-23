/**
 * Ledger corrections: void, re-categorise / split, and duplicate detection.
 *
 * Nothing here deletes money. A void keeps the row (who, when, why) and removes
 * it from every total; a split keeps one verified transaction and allocates it
 * over linked rows whose sum always equals the original amount.
 */
import crypto from "crypto";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import { payments, plots, tenants } from "@/db/schema";
import type { ActorContext } from "./rbac";
import { writeAuditLog } from "./audit";
import { formatKES } from "./format";
import { buildVerificationCode, stageOf } from "./receipt-stages";
import { unitKey } from "./unit-key";
import {
  allocationCategoryOf,
  allocationColumns,
  isVoidedPayment,
  paymentGroupId,
  roundMoney,
  validateAllocations,
  type AllocationInput,
} from "./payment-allocation";

type PaymentRow = typeof payments.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type AdjustmentResult<T> =
  | ({ ok: true } & T)
  | { ok: false; status: number; code: string; error: string };

const NOT_FOUND = {
  ok: false as const,
  status: 404,
  code: "NOT_FOUND",
  error: "Payment not found.",
};

const ALREADY_VOIDED = {
  ok: false as const,
  status: 409,
  code: "ALREADY_VOIDED",
  error: "This payment was already voided.",
};

/** Locks every row of the transaction a payment belongs to, original first. */
export async function lockPaymentGroup(
  tx: Tx,
  agencyId: string,
  paymentId: string
): Promise<PaymentRow[]> {
  const [target] = await tx
    .select({ id: payments.id, splitGroupId: payments.splitGroupId })
    .from(payments)
    .where(and(eq(payments.id, paymentId), eq(payments.agencyId, agencyId)))
    .limit(1);
  if (!target) return [];

  const groupId = paymentGroupId(target);
  // The original row is the group's mutex, so two edits can never interleave.
  await tx
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.id, groupId), eq(payments.agencyId, agencyId)))
    .for("update");
  const rows = await tx
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.agencyId, agencyId),
        or(eq(payments.id, groupId), eq(payments.splitGroupId, groupId))
      )
    )
    .orderBy(asc(payments.createdAt), asc(payments.id))
    .for("update");
  return rows.sort((a, b) => Number(b.id === groupId) - Number(a.id === groupId));
}

function describeLine(row: PaymentRow) {
  return {
    id: row.id,
    category: allocationCategoryOf(row),
    amount: Number(row.amount) || 0,
    billingPeriod: row.billingPeriod,
  };
}

/* ------------------------------------------------------------------------- */
/* Void                                                                      */
/* ------------------------------------------------------------------------- */

/** Voids the whole transaction inside an existing DB transaction. */
export async function voidGroupInTx(
  tx: Tx,
  input: { agencyId: string; paymentId: string; reason: string; actor: ActorContext }
): Promise<AdjustmentResult<{ rows: PaymentRow[]; total: number }>> {
  const group = await lockPaymentGroup(tx, input.agencyId, input.paymentId);
  if (group.length === 0) return NOT_FOUND;
  const live = group.filter((row) => !isVoidedPayment(row));
  if (live.length === 0) return ALREADY_VOIDED;

  const now = new Date();
  await tx
    .update(payments)
    .set({
      approvalStage: "voided",
      voidedAt: now.toISOString(),
      voidReason: input.reason.slice(0, 400),
      voidedByName: input.actor.actorName || "Agency Admin",
      voidedByUserId: input.actor.userId || "",
      updatedAt: now,
    })
    .where(
      and(
        eq(payments.agencyId, input.agencyId),
        inArray(
          payments.id,
          live.map((row) => row.id)
        )
      )
    );
  return {
    ok: true,
    rows: live,
    total: roundMoney(live.reduce((sum, row) => sum + (Number(row.amount) || 0), 0)),
  };
}

export async function auditVoid(input: {
  agencyId: string;
  actor: ActorContext;
  reason: string;
  rows: PaymentRow[];
  total: number;
  source: string;
}): Promise<void> {
  const first = input.rows[0];
  await writeAuditLog({
    agencyId: input.agencyId,
    actor: input.actor,
    action: "payment_voided",
    entityType: "payment",
    entityId: first.id,
    summary: `${input.actor.actorName || "Agency Admin"} voided ${formatKES(input.total)} (${
      first.mpesaCode || first.paymentMethod
    }) dated ${first.paymentDate}. Reason: ${input.reason}`,
    before: {
      tenantId: first.tenantId,
      plotId: first.plotId,
      mpesaCode: first.mpesaCode,
      paymentDate: first.paymentDate,
      lines: input.rows.map(describeLine),
    },
    after: { status: "voided", reason: input.reason },
    metadata: {
      source: input.source,
      staffUserId: input.actor.userId || "",
      staffRole: input.actor.staffRole || "",
    },
  });
}

export async function voidPayment(input: {
  agencyId: string;
  paymentId: string;
  reason: string;
  actor: ActorContext;
  source?: string;
}): Promise<AdjustmentResult<{ voidedIds: string[]; total: number }>> {
  const result = await db.transaction((tx) => voidGroupInTx(tx, input));
  if (!result.ok) return result;
  await auditVoid({
    agencyId: input.agencyId,
    actor: input.actor,
    reason: input.reason,
    rows: result.rows,
    total: result.total,
    source: input.source ?? "payment_row",
  });
  return { ok: true, voidedIds: result.rows.map((row) => row.id), total: result.total };
}

/* ------------------------------------------------------------------------- */
/* Edit / split                                                              */
/* ------------------------------------------------------------------------- */

/**
 * Replaces the allocations of one transaction. One line = re-categorise or move
 * to another month; two or more = split. The original row keeps its id (and its
 * place in the unique M-Pesa index); extra lines point back to it.
 */
export async function reallocatePayment(input: {
  agencyId: string;
  paymentId: string;
  /** A line may name another unit when one transfer pays for several. */
  lines: Array<AllocationInput & { tenantId?: string; plotId?: string }>;
  reason: string;
  actor: ActorContext;
}): Promise<AdjustmentResult<{ paymentIds: string[]; total: number }>> {
  const lines = input.lines.map((line) => ({ ...line, amount: roundMoney(line.amount) }));

  const result = await db.transaction(
    async (
      tx
    ): Promise<
      AdjustmentResult<{ ids: string[]; before: PaymentRow[]; total: number }>
    > => {
      const group = await lockPaymentGroup(tx, input.agencyId, input.paymentId);
      if (group.length === 0) return NOT_FOUND;
      const live = group.filter((row) => !isVoidedPayment(row));
      if (live.length === 0) return ALREADY_VOIDED;

      // Without a unit on every line the amounts could land on the wrong tenant.
      if (
        new Set(live.map((row) => row.tenantId)).size > 1 &&
        lines.some((line) => !line.tenantId)
      ) {
        return {
          ok: false,
          status: 409,
          code: "SPLIT_ACROSS_UNITS",
          error: "This payment is shared by several units. Void it and record it again to change it.",
        };
      }

      const total = roundMoney(live.reduce((sum, row) => sum + (Number(row.amount) || 0), 0));
      const invalid = validateAllocations(lines, total);
      if (invalid) {
        return { ok: false, status: 400, code: "SPLIT_MISMATCH", error: invalid };
      }

      const [original, ...children] = live;
      const groupId = paymentGroupId(original);
      const isSplit = lines.length > 1 || group.length > 1;
      const now = new Date();
      const ids: string[] = [];

      for (const [index, line] of lines.entries()) {
        const target = index === 0 ? original : children[index - 1];
        const id = target?.id ?? `pay-${crypto.randomUUID().slice(0, 12)}`;
        const values = {
          ...allocationColumns(line.category, line.amount),
          amount: line.amount,
          billingPeriod: line.billingPeriod,
          ...(line.tenantId && line.plotId
            ? { tenantId: line.tenantId, plotId: line.plotId }
            : {}),
          splitGroupId: isSplit ? groupId : "",
          // The code printed on a receipt is derived from its amount.
          verificationCode: original.verificationCode
            ? buildVerificationCode({
                paymentId: id,
                amount: line.amount,
                stage: stageOf(original.approvalStage),
              })
            : "",
          updatedAt: now,
        };
        if (target) {
          await tx.update(payments).set(values).where(eq(payments.id, target.id));
        } else {
          await tx.insert(payments).values({
            ...original,
            ...values,
            id,
            splitParentId: groupId,
            // Ingestion keys belong to the transaction, i.e. the original row.
            rawMessageHash: "",
            ingestionEventId: "",
            stkPushRequestId: "",
            intakeRowId: "",
            submissionId: "",
            creditApplied: 0,
            whatsappReceiptStatus: "manual_ready",
            whatsappReceiptSentAt: "",
            whatsappReceiptError: "",
            whatsappReceiptMessageId: "",
            createdAt: now,
          });
        }
        ids.push(id);
      }

      const surplus = children.slice(lines.length - 1);
      if (surplus.length > 0) {
        await tx
          .update(payments)
          .set({
            approvalStage: "voided",
            voidedAt: now.toISOString(),
            voidReason: `Re-allocated: ${input.reason}`.slice(0, 400),
            voidedByName: input.actor.actorName || "Agency Admin",
            voidedByUserId: input.actor.userId || "",
            updatedAt: now,
          })
          .where(
            inArray(
              payments.id,
              surplus.map((row) => row.id)
            )
          );
      }
      return { ok: true, ids, before: live, total };
    }
  );
  if (!result.ok) return result;

  const first = result.before[0];
  await writeAuditLog({
    agencyId: input.agencyId,
    actor: input.actor,
    action: lines.length > 1 ? "payment_split" : "payment_reallocated",
    entityType: "payment",
    entityId: first.id,
    summary: `${input.actor.actorName || "Agency Admin"} ${
      lines.length > 1 ? "split" : "re-allocated"
    } ${formatKES(result.total)} (${first.mpesaCode || first.paymentMethod}) into ${lines
      .map((line) => `${formatKES(line.amount)} ${line.category} ${line.billingPeriod}`)
      .join(" + ")}. Reason: ${input.reason}`,
    before: { total: result.total, lines: result.before.map(describeLine) },
    after: {
      total: result.total,
      lines: lines.map((line, index) => ({ id: result.ids[index], ...line })),
      reason: input.reason,
    },
    metadata: {
      tenantId: first.tenantId,
      plotId: first.plotId,
      mpesaCode: first.mpesaCode,
      staffUserId: input.actor.userId || "",
    },
  });
  return { ok: true, paymentIds: result.ids, total: result.total };
}

/* ------------------------------------------------------------------------- */
/* Duplicate scanner                                                         */
/* ------------------------------------------------------------------------- */

export interface DuplicatePaymentEntry {
  paymentId: string;
  tenantId: string;
  tenantName: string;
  tenantStatus: string;
  plotName: string;
  unitNumber: string;
  amount: number;
  mpesaCode: string;
  paymentDate: string;
  billingPeriod: string;
  bankVerified: boolean;
  createdAt: string;
  createdByName: string;
}

export interface DuplicatePaymentGroup {
  key: string;
  /** `code` = same transaction code; `lookalike` = same unit, amount and date. */
  kind: "code" | "lookalike";
  /** The row the console suggests keeping. */
  keepId: string;
  entries: DuplicatePaymentEntry[];
}

/**
 * Live transactions that share a code, or the same unit + amount + date. The
 * lines of one split count as a single transaction, so a split never flags
 * itself.
 */
export async function findDuplicatePayments(input: {
  agencyId: string;
  plotIds: string[];
}): Promise<DuplicatePaymentGroup[]> {
  if (input.plotIds.length === 0) return [];
  const rows = await db
    .select({
      payment: payments,
      tenantName: tenants.fullName,
      tenantStatus: tenants.status,
      unitNumber: tenants.unitNumber,
      plotName: plots.name,
    })
    .from(payments)
    .innerJoin(tenants, eq(tenants.id, payments.tenantId))
    .innerJoin(plots, eq(plots.id, payments.plotId))
    .where(and(eq(payments.agencyId, input.agencyId), inArray(payments.plotId, input.plotIds)));

  const transactions = new Map<string, DuplicatePaymentEntry & { unit: string }>();
  for (const { payment, ...row } of rows) {
    if (isVoidedPayment(payment)) continue;
    const id = paymentGroupId(payment);
    const seen = transactions.get(id);
    if (seen) {
      seen.amount = roundMoney(seen.amount + (Number(payment.amount) || 0));
      continue;
    }
    transactions.set(id, {
      paymentId: id,
      tenantId: payment.tenantId,
      tenantName: row.tenantName,
      tenantStatus: row.tenantStatus,
      plotName: row.plotName,
      unitNumber: row.unitNumber,
      unit: `${payment.plotId}|${unitKey(row.unitNumber)}`,
      amount: roundMoney(Number(payment.amount) || 0),
      mpesaCode: payment.mpesaCode.trim().toUpperCase(),
      paymentDate: payment.paymentDate,
      billingPeriod: payment.billingPeriod,
      bankVerified: payment.bankVerified,
      createdAt: payment.createdAt.toISOString(),
      createdByName: payment.createdByName,
    });
  }

  const occupied = (status: string) => status === "active" || status === "notice";
  const collect = (
    kind: DuplicatePaymentGroup["kind"],
    keyOf: (entry: DuplicatePaymentEntry & { unit: string }) => string
  ): DuplicatePaymentGroup[] => {
    const buckets = new Map<string, DuplicatePaymentEntry[]>();
    for (const transaction of transactions.values()) {
      const key = keyOf(transaction);
      if (!key) continue;
      const { unit: _unit, ...entry } = transaction;
      void _unit;
      buckets.set(key, [...(buckets.get(key) ?? []), entry]);
    }
    return [...buckets.entries()]
      .filter(([, entries]) => entries.length > 1)
      .map(([key, entries]) => {
        // Keep the best-evidenced row: bank-verified, then an occupied unit,
        // then whichever was recorded first.
        entries.sort(
          (a, b) =>
            Number(b.bankVerified) - Number(a.bankVerified) ||
            Number(occupied(b.tenantStatus)) - Number(occupied(a.tenantStatus)) ||
            a.createdAt.localeCompare(b.createdAt)
        );
        return { key: `${kind}:${key}`, kind, keepId: entries[0].paymentId, entries };
      });
  };

  const byCode = collect("code", (entry) => entry.mpesaCode);
  const codeSets = byCode.map((group) => new Set(group.entries.map((entry) => entry.paymentId)));
  const lookalikes = collect(
    "lookalike",
    (entry) => `${entry.unit}|${entry.amount}|${entry.paymentDate}`
  ).filter(
    (group) =>
      !codeSets.some((set) => group.entries.every((entry) => set.has(entry.paymentId)))
  );
  return [...byCode, ...lookalikes].sort((a, b) =>
    b.entries[0].paymentDate.localeCompare(a.entries[0].paymentDate)
  );
}
