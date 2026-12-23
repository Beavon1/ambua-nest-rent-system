/**
 * One live record per physical unit.
 *
 * `tenants` doubles as the unit table, so "Unit A3" can end up twice on a plot:
 * once vacant and once occupied. Everything that creates, moves or removes a
 * unit goes through here, holding a lock on the plot row so two requests can
 * never both decide that a unit is free.
 */
import { and, eq, inArray, ne } from "drizzle-orm";
import { db, pool } from "@/db";
import {
  agreements,
  houseInspections,
  maintenanceRequests,
  mpesaSubmissions,
  payments,
  plots,
  portalAccessLinks,
  tenants,
  vacateNotices,
} from "@/db/schema";
import type { ActorContext } from "./rbac";
import { writeAuditLog } from "./audit";
import { formatKES } from "./format";
import { isVoidedPayment, paymentGroupId, roundMoney } from "./payment-allocation";
import { auditVoid, lockPaymentGroup, voidGroupInTx } from "./payment-adjustments";
import {
  LIVE_UNIT_STATUSES,
  UNIT_UNIQUE_INDEX_SQL,
  isLiveUnitStatus,
  unitKey,
} from "./unit-key";

type TenantRow = typeof tenants.$inferSelect;
type PaymentRow = typeof payments.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = Pick<typeof db, "select">;

export class UnitConflictError extends Error {
  constructor(
    message: string,
    readonly existing: { id: string; status: string } | null
  ) {
    super(message);
    this.name = "UnitConflictError";
  }
}

export function unitConflictResponse(error: UnitConflictError): Response {
  return Response.json(
    {
      error: error.message,
      code: "UNIT_EXISTS",
      existingUnitId: error.existing?.id ?? "",
      existingStatus: error.existing?.status ?? "",
    },
    { status: 409 }
  );
}

/** True for a violation of the live-unit unique index (the database backstop). */
export function isUnitIndexViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; current && depth < 4; depth += 1) {
    const item = current as { code?: string; constraint?: string; cause?: unknown };
    if (item.code === "23505" && item.constraint === "uq_tenants_plot_unit_live") return true;
    current = item.cause;
  }
  return false;
}

/** Serialises unit changes on a plot for the rest of the transaction. */
export async function lockPlotUnits(tx: Tx, plotId: string): Promise<void> {
  await tx.select({ id: plots.id }).from(plots).where(eq(plots.id, plotId)).for("update");
}

async function liveUnitsNamed(
  reader: Reader,
  plotId: string,
  unitNumber: string,
  excludeId = ""
): Promise<TenantRow[]> {
  const key = unitKey(unitNumber);
  const rows = await reader
    .select()
    .from(tenants)
    .where(
      and(eq(tenants.plotId, plotId), inArray(tenants.status, [...LIVE_UNIT_STATUSES]))
    );
  return rows.filter((row) => row.id !== excludeId && unitKey(row.unitNumber) === key);
}

/** Throws `UnitConflictError` when another live record already is this unit. */
export async function assertUnitFree(
  tx: Tx,
  input: { plotId: string; unitNumber: string; excludeId?: string }
): Promise<void> {
  const matches = await liveUnitsNamed(tx, input.plotId, input.unitNumber, input.excludeId);
  if (matches.length === 0) return;
  const existing = matches.find((row) => row.status !== "vacant") ?? matches[0];
  throw new UnitConflictError(
    existing.status === "vacant"
      ? `Unit ${existing.unitNumber} already exists on this plot and is vacant. Choose it under "Existing vacant unit" instead of adding it again.`
      : `Unit ${existing.unitNumber} already exists on this plot and is occupied by ${existing.fullName}.`,
    { id: existing.id, status: existing.status }
  );
}

/**
 * Claims a vacant unit for a new tenant. Returns the row to overwrite, or null
 * when the vacant record still holds a previous tenant's history — that record
 * is then closed as `vacated` and a fresh one must be inserted, so the new
 * tenant never inherits someone else's payments, agreement or portal link.
 */
export async function claimVacantUnit(
  tx: Tx,
  input: { plotId: string; vacantUnitId: string }
): Promise<{ unit: TenantRow; reuse: boolean }> {
  const [unit] = await tx
    .select()
    .from(tenants)
    .where(and(eq(tenants.id, input.vacantUnitId), eq(tenants.plotId, input.plotId)))
    .for("update");
  if (!unit || unit.status !== "vacant") {
    throw new UnitConflictError(
      unit
        ? `Unit ${unit.unitNumber} is no longer vacant. Refresh and choose another unit.`
        : "That vacant unit was not found on this plot. Refresh and choose again.",
      unit ? { id: unit.id, status: unit.status } : null
    );
  }
  const others = (await liveUnitsNamed(tx, input.plotId, unit.unitNumber, unit.id))[0];
  if (others) {
    throw new UnitConflictError(
      `Unit ${unit.unitNumber} is recorded twice on this plot. Clean up the duplicate first (Tenants → Duplicate units).`,
      { id: others.id, status: others.status }
    );
  }

  // One at a time: a transaction runs on a single connection.
  let hasRows = false;
  for (const table of [
    payments,
    agreements,
    houseInspections,
    vacateNotices,
    portalAccessLinks,
    maintenanceRequests,
  ]) {
    const rows = await tx
      .select({ id: table.id })
      .from(table)
      .where(eq(table.tenantId, unit.id))
      .limit(1);
    if (rows.length > 0) {
      hasRows = true;
      break;
    }
  }
  const hasHistory =
    hasRows ||
    (Number(unit.currentWaterBill) || 0) !== 0 ||
    (Number(unit.waterArrears) || 0) !== 0;
  if (hasHistory) {
    await tx
      .update(tenants)
      .set({ status: "vacated", updatedAt: new Date() })
      .where(eq(tenants.id, unit.id));
  }
  return { unit, reuse: !hasHistory };
}

/** Re-attempts the unique index once clean-up may have removed the last clash. */
async function retryUnitIndex(): Promise<void> {
  try {
    await pool.query(UNIT_UNIQUE_INDEX_SQL);
  } catch {
    // Other duplicates remain; the app-level check still applies meanwhile.
  }
}

/* ------------------------------------------------------------------------- */
/* Merge / delete                                                            */
/* ------------------------------------------------------------------------- */

export interface LeftoverPayment {
  /** Original row of the transaction. */
  paymentId: string;
  amount: number;
  mpesaCode: string;
  paymentDate: string;
  billingPeriod: string;
}

export interface UnitCleanupPreview {
  unit: {
    id: string;
    plotId: string;
    unitNumber: string;
    fullName: string;
    monthlyRent: number;
    status: string;
  };
  /** Other live records of the same unit: where the money can be moved. */
  duplicates: Array<{
    id: string;
    fullName: string;
    unitNumber: string;
    monthlyRent: number;
    status: string;
  }>;
  payments: LeftoverPayment[];
  /** Why this record cannot be removed ('' = it can). */
  blocker: string;
}

function leftoverPayments(rows: PaymentRow[]): LeftoverPayment[] {
  const groups = new Map<string, LeftoverPayment>();
  for (const row of rows) {
    if (isVoidedPayment(row)) continue;
    const id = paymentGroupId(row);
    const seen = groups.get(id);
    if (seen) {
      seen.amount = roundMoney(seen.amount + (Number(row.amount) || 0));
    } else {
      groups.set(id, {
        paymentId: id,
        amount: Number(row.amount) || 0,
        mpesaCode: row.mpesaCode,
        paymentDate: row.paymentDate,
        billingPeriod: row.billingPeriod,
      });
    }
  }
  return [...groups.values()].sort((a, b) => b.paymentDate.localeCompare(a.paymentDate));
}

async function removalBlocker(
  reader: Reader,
  unit: TenantRow,
  allowOccupied = false
): Promise<string> {
  if (!allowOccupied && (unit.status === "active" || unit.status === "notice")) {
    return `${unit.fullName} still occupies this record. Only a vacant duplicate can be removed.`;
  }
  const [signed] = await reader
    .select({ id: agreements.id })
    .from(agreements)
    .where(and(eq(agreements.tenantId, unit.id), eq(agreements.isLocked, true)))
    .limit(1);
  if (signed) {
    return "This record holds a signed tenancy agreement, which must be kept. Mark it Vacated instead of deleting it.";
  }
  const inspections = await reader
    .select({ moveIn: houseInspections.moveInLocked, moveOut: houseInspections.moveOutLocked })
    .from(houseInspections)
    .where(eq(houseInspections.tenantId, unit.id));
  if (inspections.some((row) => row.moveIn || row.moveOut)) {
    return "This record holds a signed house inspection, which must be kept. Mark it Vacated instead of deleting it.";
  }
  return "";
}

export async function previewUnitCleanup(unit: TenantRow): Promise<UnitCleanupPreview> {
  const [duplicates, paymentRows, blocker] = await Promise.all([
    isLiveUnitStatus(unit.status)
      ? liveUnitsNamed(db, unit.plotId, unit.unitNumber, unit.id)
      : Promise.resolve([]),
    db.select().from(payments).where(eq(payments.tenantId, unit.id)),
    removalBlocker(db, unit),
  ]);
  return {
    unit: {
      id: unit.id,
      plotId: unit.plotId,
      unitNumber: unit.unitNumber,
      fullName: unit.fullName,
      monthlyRent: Number(unit.monthlyRent) || 0,
      status: unit.status,
    },
    duplicates: duplicates.map((row) => ({
      id: row.id,
      fullName: row.fullName,
      unitNumber: row.unitNumber,
      monthlyRent: Number(row.monthlyRent) || 0,
      status: row.status,
    })),
    payments: leftoverPayments(paymentRows),
    blocker,
  };
}

export interface PaymentResolution {
  paymentId: string;
  action: "reassign" | "void";
  /** Tenant record that receives a reassigned payment (same plot). */
  toTenantId: string;
}

export type UnitCleanupResult =
  | { ok: true; deletedId: string; reassigned: number; voided: number }
  | { ok: false; status: number; code: string; error: string; payments?: LeftoverPayment[] };

class CleanupAbort extends Error {
  constructor(readonly result: Extract<UnitCleanupResult, { ok: false }>) {
    super(result.error);
  }
}

/**
 * Deletes a vacant unit record after every live payment on it was reassigned or
 * voided. All or nothing: if any step fails, no payment moves and nothing is
 * deleted.
 */
export async function cleanupUnit(input: {
  agencyId: string;
  unitId: string;
  resolutions: PaymentResolution[];
  reason: string;
  actor: ActorContext;
  /** The plain "delete tenant" action may also remove an occupied record. */
  allowOccupied?: boolean;
}): Promise<UnitCleanupResult> {
  const abort = (
    status: number,
    code: string,
    error: string,
    left?: LeftoverPayment[]
  ): never => {
    throw new CleanupAbort({ ok: false, status, code, error, payments: left });
  };

  try {
    const done = await db.transaction(async (tx) => {
      const [found] = await tx
        .select({ plotId: tenants.plotId })
        .from(tenants)
        .innerJoin(plots, eq(plots.id, tenants.plotId))
        .where(and(eq(tenants.id, input.unitId), eq(plots.agencyId, input.agencyId)))
        .limit(1);
      if (!found) return abort(404, "NOT_FOUND", "Unit not found.");
      await lockPlotUnits(tx, found.plotId);
      const [unit] = await tx
        .select()
        .from(tenants)
        .where(eq(tenants.id, input.unitId))
        .for("update");
      if (!unit) return abort(404, "NOT_FOUND", "Unit not found.");

      const blocker = await removalBlocker(tx, unit, input.allowOccupied);
      if (blocker) return abort(409, "UNIT_LOCKED", blocker);

      const onUnit = await tx.select().from(payments).where(eq(payments.tenantId, unit.id));
      const leftovers = leftoverPayments(onUnit);
      const byId = new Map(input.resolutions.map((item) => [item.paymentId, item]));
      const unresolved = leftovers.filter((item) => !byId.has(item.paymentId));
      if (unresolved.length > 0) {
        return abort(
          409,
          "PAYMENTS_LEFT",
          `This unit still carries ${unresolved.length} payment${
            unresolved.length === 1 ? "" : "s"
          }. Reassign or void ${unresolved.length === 1 ? "it" : "them"} first.`,
          unresolved
        );
      }

      const voids: Array<{ rows: PaymentRow[]; total: number }> = [];
      const moves: Array<{ payment: LeftoverPayment; to: TenantRow }> = [];
      for (const item of leftovers) {
        const resolution = byId.get(item.paymentId)!;
        if (resolution.action === "void") {
          const voided = await voidGroupInTx(tx, {
            agencyId: input.agencyId,
            paymentId: item.paymentId,
            reason: input.reason,
            actor: input.actor,
          });
          if (!voided.ok) return abort(voided.status, voided.code, voided.error);
          voids.push({ rows: voided.rows, total: voided.total });
          continue;
        }
        const [target] = await tx
          .select()
          .from(tenants)
          .where(
            and(
              eq(tenants.id, resolution.toTenantId),
              eq(tenants.plotId, unit.plotId),
              ne(tenants.id, unit.id)
            )
          )
          .limit(1);
        if (!target || target.status === "vacant") {
          return abort(
            400,
            "BAD_TARGET",
            "Choose a tenant on the same plot to receive the payment."
          );
        }
        const group = await lockPaymentGroup(tx, input.agencyId, item.paymentId);
        await tx
          .update(payments)
          .set({ tenantId: target.id, updatedAt: new Date() })
          .where(
            inArray(
              payments.id,
              group.map((row) => row.id)
            )
          );
        // Its M-Pesa submission follows, or the cascade below would erase it.
        await tx
          .update(mpesaSubmissions)
          .set({ tenantId: target.id })
          .where(
            and(
              eq(mpesaSubmissions.tenantId, unit.id),
              inArray(
                mpesaSubmissions.paymentId,
                group.map((row) => row.id)
              )
            )
          );
        moves.push({ payment: item, to: target });
      }

      await tx
        .update(portalAccessLinks)
        .set({ isActive: false, revokedAt: new Date().toISOString(), token: "" })
        .where(
          and(eq(portalAccessLinks.tenantId, unit.id), eq(portalAccessLinks.isActive, true))
        );
      // Voided rows go with the unit, so the audit entry keeps them in full.
      const removedPayments = await tx
        .select()
        .from(payments)
        .where(eq(payments.tenantId, unit.id));
      await tx.delete(tenants).where(eq(tenants.id, unit.id));
      return { unit, moves, voids, removedPayments };
    });

    for (const item of done.voids) {
      await auditVoid({
        agencyId: input.agencyId,
        actor: input.actor,
        reason: input.reason,
        rows: item.rows,
        total: item.total,
        source: `unit_cleanup:${done.unit.id}`,
      });
    }
    for (const move of done.moves) {
      await writeAuditLog({
        agencyId: input.agencyId,
        actor: input.actor,
        action: "payment_reassigned",
        entityType: "payment",
        entityId: move.payment.paymentId,
        summary: `${input.actor.actorName || "Agency Admin"} moved ${formatKES(
          move.payment.amount
        )} (${move.payment.mpesaCode || "no code"}) from duplicate Unit ${
          done.unit.unitNumber
        } to ${move.to.fullName} (Unit ${move.to.unitNumber}). Reason: ${input.reason}`,
        before: { tenantId: done.unit.id, unitNumber: done.unit.unitNumber },
        after: { tenantId: move.to.id, unitNumber: move.to.unitNumber, reason: input.reason },
        metadata: { staffUserId: input.actor.userId || "" },
      });
    }
    await writeAuditLog({
      agencyId: input.agencyId,
      actor: input.actor,
      action: "unit_deleted",
      entityType: "tenant",
      entityId: done.unit.id,
      summary: `${input.actor.actorName || "Agency Admin"} deleted unit record ${
        done.unit.unitNumber
      } (${done.unit.fullName}, ${formatKES(Number(done.unit.monthlyRent) || 0)}/month): ${
        done.moves.length
      } payment(s) reassigned, ${done.voids.length} voided. Reason: ${input.reason}`,
      before: {
        unit: done.unit,
        voidedPayments: done.removedPayments.map((row) => ({
          id: row.id,
          amount: row.amount,
          mpesaCode: row.mpesaCode,
          paymentDate: row.paymentDate,
          billingPeriod: row.billingPeriod,
          voidedAt: row.voidedAt,
          voidReason: row.voidReason,
          voidedByName: row.voidedByName,
        })),
      },
      after: { deleted: true, reason: input.reason },
      metadata: { plotId: done.unit.plotId, staffUserId: input.actor.userId || "" },
    });
    await retryUnitIndex();
    return {
      ok: true,
      deletedId: done.unit.id,
      reassigned: done.moves.length,
      voided: done.voids.length,
    };
  } catch (error) {
    if (error instanceof CleanupAbort) return error.result;
    throw error;
  }
}
