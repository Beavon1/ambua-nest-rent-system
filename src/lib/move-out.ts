/**
 * Move-out: photos, deposit settlement, sign-off and handing the unit back.
 *
 * What the tenant owes always comes from the ledger. Staff enter only the
 * cleaning and damage charges. A signature belongs to one exact set of figures:
 * if any figure changes afterwards, both signatures are cleared.
 */
import crypto from "crypto";
import { and, desc, eq, inArray, ne, notInArray } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  agreements,
  houseInspections,
  inspectionPhotos,
  moveOutSettlements,
  payments,
  plots,
  tenants,
  vacateNotices,
} from "@/db/schema";
import { formatKESDecimal, formatShortDate } from "./format";
import {
  depositCredit,
  depositOnFile,
  isVoidedPayment,
  rentCredit,
  roundMoney,
} from "./payment-allocation";
import { PdfWriter } from "./pdf";
import { eatDateISO } from "./time-eat";
import { LIVE_UNIT_STATUSES, unitKey } from "./unit-key";
import { lockPlotUnits } from "./unit-registry";
import { effectivePowerMode, isPrepaidPowerMode } from "./utility-billing";
import { loadWaterPaid, netWater, type DbOrTx } from "./water-balance";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type TenantRow = typeof tenants.$inferSelect;
type PlotRow = typeof plots.$inferSelect;
export type SettlementRow = typeof moveOutSettlements.$inferSelect;

export class MoveOutError extends Error {
  constructor(
    message: string,
    readonly status = 409
  ) {
    super(message);
  }
}

export interface SettlementFigures {
  depositHeld: number;
  /** Negative when the tenant overpaid rent: it is added to the refund. */
  rentArrears: number;
  unpaidWater: number;
  unpaidPower: number;
}

export async function ledgerFigures(
  conn: DbOrTx,
  tenant: TenantRow,
  plot: PlotRow,
  moveOutDate: string
): Promise<SettlementFigures> {
  const rows = await conn
    .select()
    .from(payments)
    .where(and(eq(payments.agencyId, plot.agencyId), eq(payments.tenantId, tenant.id)));
  const live = rows.filter((row) => !isVoidedPayment(row) && row.approvalStatus === "approved");
  const period = moveOutDate.slice(0, 7);
  const rentPaid = live
    .filter((row) => row.billingPeriod >= period)
    .reduce((sum, row) => sum + rentCredit(row), 0);
  const penalty = tenant.lockoutActive ? Math.max(0, Number(tenant.lockoutPenaltyDue) || 0) : 0;
  const paidWater = (await loadWaterPaid(plot.agencyId, [tenant.id], conn)).get(tenant.id) ?? 0;
  const water = netWater(tenant, paidWater);
  const tenantPays = (value: string) => (value || "tenant") === "tenant";
  return {
    depositHeld: depositOnFile(
      Number(tenant.depositAmount) || 0,
      live.reduce((sum, row) => sum + depositCredit(row), 0)
    ),
    rentArrears: roundMoney(
      (Number(tenant.monthlyRent) || 0) +
        Math.max(0, Number(tenant.arrearsBroughtForward) || 0) +
        penalty -
        rentPaid
    ),
    unpaidWater: tenantPays(plot.waterResponsibility) ? roundMoney(water.due - water.credit) : 0,
    unpaidPower:
      tenantPays(plot.powerResponsibility) &&
      !isPrepaidPowerMode(effectivePowerMode(plot.powerMode, tenant.powerModeOverride))
        ? roundMoney((Number(tenant.currentPowerBill) || 0) + (Number(tenant.powerArrears) || 0))
        : 0,
  };
}

export function netRefundOf(
  figures: SettlementFigures & { cleaningCharge: number; damageCharge: number }
): number {
  return roundMoney(
    figures.depositHeld -
      figures.rentArrears -
      figures.unpaidWater -
      figures.unpaidPower -
      figures.cleaningCharge -
      figures.damageCharge
  );
}

const CLEARED_SIGNATURES = {
  tenantSignatureName: "",
  tenantSignatureData: "",
  tenantSignedAt: "",
  staffSignatureName: "",
  staffSignatureData: "",
  staffSignedAt: "",
};

/** Applies fresh figures to an open settlement, voiding signatures on change. */
async function refresh(
  tx: Tx,
  row: SettlementRow,
  tenant: TenantRow,
  plot: PlotRow,
  edits: Partial<
    Pick<SettlementRow, "cleaningCharge" | "damageCharge" | "chargeNotes" | "moveOutDate">
  > = {}
): Promise<{ row: SettlementRow; signaturesCleared: boolean }> {
  const base = { ...row, ...edits };
  const figures = await ledgerFigures(tx, tenant, plot, base.moveOutDate);
  const next = { ...edits, ...figures, netRefund: netRefundOf({ ...base, ...figures }) };
  const changed = (Object.keys(next) as Array<keyof typeof next>).some((key) => next[key] !== row[key]);
  if (!changed) return { row, signaturesCleared: false };
  const [updated] = await tx
    .update(moveOutSettlements)
    .set({ ...next, ...CLEARED_SIGNATURES, updatedAt: new Date() })
    .where(eq(moveOutSettlements.id, row.id))
    .returning();
  return { row: updated, signaturesCleared: Boolean(row.tenantSignedAt || row.staffSignedAt) };
}

export async function startMoveOut(input: {
  tenant: TenantRow;
  plot: PlotRow;
  moveOutDate: string;
  startedByName: string;
}): Promise<SettlementRow> {
  return db.transaction(async (tx) => {
    const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, input.tenant.id)).for("update");
    const [existing] = await tx
      .select()
      .from(moveOutSettlements)
      .where(
        and(eq(moveOutSettlements.tenantId, input.tenant.id), ne(moveOutSettlements.status, "cancelled"))
      )
      .limit(1);
    if (existing) return existing;
    if (!tenant || (tenant.status !== "active" && tenant.status !== "notice")) {
      throw new MoveOutError("Only an occupied unit can start a move-out.");
    }
    const figures = await ledgerFigures(tx, tenant, input.plot, input.moveOutDate);
    const [row] = await tx
      .insert(moveOutSettlements)
      .values({
        id: `mos-${crypto.randomUUID().slice(0, 12)}`,
        reference: `DS-${input.moveOutDate.slice(0, 7).replace("-", "")}-${crypto
          .randomBytes(3)
          .toString("hex")
          .toUpperCase()}`,
        agencyId: input.plot.agencyId,
        plotId: input.plot.id,
        tenantId: tenant.id,
        tenantName: tenant.fullName,
        unitNumber: tenant.unitNumber,
        moveOutDate: input.moveOutDate,
        startedByName: input.startedByName,
        ...figures,
        netRefund: netRefundOf({ ...figures, cleaningCharge: 0, damageCharge: 0 }),
      })
      .returning();
    return row;
  });
}

export interface SettlementContext {
  settlement: SettlementRow;
  tenant: TenantRow;
  plot: PlotRow;
}

export async function loadSettlement(agencyId: string, id: string): Promise<SettlementContext | null> {
  const [row] = await db
    .select({ settlement: moveOutSettlements, tenant: tenants, plot: plots })
    .from(moveOutSettlements)
    .innerJoin(tenants, eq(tenants.id, moveOutSettlements.tenantId))
    .innerJoin(plots, eq(plots.id, moveOutSettlements.plotId))
    .where(and(eq(moveOutSettlements.id, id), eq(moveOutSettlements.agencyId, agencyId)))
    .limit(1);
  return row ?? null;
}

/** Locks the plot, tenant and settlement, in the order every unit change uses. */
async function withOpenSettlement<T>(
  context: SettlementContext,
  action: (tx: Tx, fresh: SettlementContext) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    await lockPlotUnits(tx, context.plot.id);
    const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, context.tenant.id)).for("update");
    const [settlement] = await tx
      .select()
      .from(moveOutSettlements)
      .where(eq(moveOutSettlements.id, context.settlement.id))
      .for("update");
    if (!tenant || !settlement || settlement.status !== "open") {
      throw new MoveOutError("This move-out is already closed.");
    }
    return action(tx, { tenant, settlement, plot: context.plot });
  });
}

export function updateSettlement(
  context: SettlementContext,
  edits: Partial<
    Pick<SettlementRow, "cleaningCharge" | "damageCharge" | "chargeNotes" | "moveOutDate">
  >
) {
  return withOpenSettlement(context, (tx, fresh) =>
    refresh(tx, fresh.settlement, fresh.tenant, fresh.plot, edits)
  );
}

export type SignResult =
  | { ok: true; settlement: SettlementRow }
  | { ok: false; settlement: SettlementRow };

/** `ok: false` means the figures moved since the signer read them. */
export function signSettlement(
  context: SettlementContext,
  input: { party: "tenant" | "staff"; name: string; signature: string; expectedNet: number }
): Promise<SignResult> {
  return withOpenSettlement(context, async (tx, fresh) => {
    const { row } = await refresh(tx, fresh.settlement, fresh.tenant, fresh.plot);
    if (roundMoney(input.expectedNet) !== row.netRefund) return { ok: false, settlement: row };
    const signedAt = new Date().toISOString();
    const [settlement] = await tx
      .update(moveOutSettlements)
      .set({
        ...(input.party === "tenant"
          ? {
              tenantSignatureName: input.name,
              tenantSignatureData: input.signature,
              tenantSignedAt: signedAt,
            }
          : {
              staffSignatureName: input.name,
              staffSignatureData: input.signature,
              staffSignedAt: signedAt,
            }),
        updatedAt: new Date(),
      })
      .where(eq(moveOutSettlements.id, row.id))
      .returning();
    return { ok: true, settlement };
  });
}

/**
 * Closes the tenancy and opens a clean vacant record of the same unit, so the
 * next tenant never inherits payments, photos or a portal link. The caller holds
 * the plot lock.
 */
export async function releaseUnit(tx: Tx, tenant: TenantRow, byName: string): Promise<string> {
  await tx
    .update(tenants)
    .set({ status: "vacated", lockoutActive: false, paymentPlanActive: false, updatedAt: new Date() })
    .where(eq(tenants.id, tenant.id));
  const others = await tx
    .select({ id: tenants.id, unitNumber: tenants.unitNumber })
    .from(tenants)
    .where(and(eq(tenants.plotId, tenant.plotId), inArray(tenants.status, [...LIVE_UNIT_STATUSES])));
  const live = others.find((row) => unitKey(row.unitNumber) === unitKey(tenant.unitNumber));
  if (live) return live.id;
  const id = `ten-${crypto.randomUUID().slice(0, 12)}`;
  await tx.insert(tenants).values({
    id,
    agencyId: tenant.agencyId,
    plotId: tenant.plotId,
    unitNumber: tenant.unitNumber,
    fullName: "Vacant Unit",
    monthlyRent: tenant.monthlyRent,
    status: "vacant",
    waterAccountNo: tenant.waterAccountNo,
    waterMeterNo: tenant.waterMeterNo,
    waterModeOverride: tenant.waterModeOverride,
    powerMeterNo: tenant.powerMeterNo,
    powerAccountNo: tenant.powerAccountNo,
    powerModeOverride: tenant.powerModeOverride,
    createdByName: byName,
    approvedByName: byName,
  });
  return id;
}

export type CompleteResult =
  | { ok: true; settlement: SettlementRow }
  | { ok: false; settlement: SettlementRow };

export function completeMoveOut(
  context: SettlementContext,
  input: { refundCode: string; refundDate: string; byName: string }
): Promise<CompleteResult> {
  return withOpenSettlement(context, async (tx, fresh) => {
    const { row, signaturesCleared } = await refresh(tx, fresh.settlement, fresh.tenant, fresh.plot);
    if (signaturesCleared) return { ok: false, settlement: row };
    if (!row.tenantSignedAt || !row.staffSignedAt) {
      throw new MoveOutError("Both the tenant and a staff member must sign first.");
    }
    if (row.netRefund > 0 && !input.refundCode) {
      throw new MoveOutError("Enter the M-Pesa code of the refund.", 400);
    }
    if (row.netRefund > 0) {
      const [used] = await tx
        .select({ unit: moveOutSettlements.unitNumber })
        .from(moveOutSettlements)
        .where(
          and(
            eq(moveOutSettlements.agencyId, row.agencyId),
            eq(moveOutSettlements.refundMpesaCode, input.refundCode)
          )
        )
        .limit(1);
      if (used) throw new MoveOutError(`That code is already on the refund for Unit ${used.unit}.`);
    }
    const now = new Date();
    const [inspection] = await tx
      .select()
      .from(houseInspections)
      .where(eq(houseInspections.tenantId, fresh.tenant.id))
      .orderBy(desc(houseInspections.createdAt))
      .limit(1);
    if (inspection && !inspection.moveOutLocked) {
      await tx
        .update(houseInspections)
        .set({
          moveOutSignedAt: eatDateISO(now),
          moveOutSignedBy: `${row.tenantSignatureName} / ${row.staffSignatureName}`,
          moveOutLocked: true,
          moveOutLockedAt: now.toISOString(),
          damageDeductionEstimate: row.damageCharge,
          updatedAt: now,
        })
        .where(eq(houseInspections.id, inspection.id));
      await tx
        .update(inspectionPhotos)
        .set({ isLocked: true, lockedAt: now.toISOString() })
        .where(
          and(
            eq(inspectionPhotos.inspectionId, inspection.id),
            eq(inspectionPhotos.phase, "move_out"),
            eq(inspectionPhotos.isLocked, false)
          )
        );
    }
    // Signed agreements are immutable; only unsigned drafts can be closed.
    await tx
      .update(agreements)
      .set({ status: "terminated", updatedAt: now })
      .where(and(eq(agreements.tenantId, fresh.tenant.id), eq(agreements.isLocked, false)));
    await tx
      .update(vacateNotices)
      .set({ status: "completed", updatedAt: now })
      .where(
        and(
          eq(vacateNotices.tenantId, fresh.tenant.id),
          notInArray(vacateNotices.status, ["completed", "cancelled", "withdrawn"])
        )
      );
    const vacantUnitId = await releaseUnit(tx, fresh.tenant, input.byName);
    const [settlement] = await tx
      .update(moveOutSettlements)
      .set({
        status: "completed",
        refundMpesaCode: row.netRefund > 0 ? input.refundCode : "",
        refundDate: row.netRefund > 0 ? input.refundDate : "",
        completedByName: input.byName,
        completedAt: now.toISOString(),
        vacantUnitId,
        updatedAt: now,
      })
      .where(eq(moveOutSettlements.id, row.id))
      .returning();
    return { ok: true, settlement };
  });
}

export function cancelMoveOut(context: SettlementContext): Promise<void> {
  return withOpenSettlement(context, async (tx) => {
    await tx
      .update(moveOutSettlements)
      .set({ status: "cancelled", ...CLEARED_SIGNATURES, updatedAt: new Date() })
      .where(eq(moveOutSettlements.id, context.settlement.id));
  });
}

export interface MoveOutPhoto {
  id: string;
  phase: string;
  areaLabel: string;
  conditionStatus: string;
  notes: string;
  uploadedByName: string;
  capturedAt: string;
  url: string;
}

export async function settlementPhotos(tenantId: string): Promise<MoveOutPhoto[]> {
  const rows = await db
    .select()
    .from(inspectionPhotos)
    .where(eq(inspectionPhotos.tenantId, tenantId))
    .orderBy(inspectionPhotos.createdAt);
  return rows.map((row) => ({
    id: row.id,
    phase: row.phase,
    areaLabel: row.areaLabel,
    conditionStatus: row.conditionStatus,
    notes: row.notes,
    uploadedByName: row.uploadedByName,
    capturedAt: row.capturedAt,
    url: row.photoUrl,
  }));
}

/** Label/amount lines shared by the screen and the PDF. */
export function settlementLines(row: SettlementRow): Array<{ label: string; amount: number }> {
  return [
    row.rentArrears < 0
      ? { label: "Rent paid in advance", amount: -row.rentArrears }
      : { label: "Rent arrears", amount: -row.rentArrears },
    row.unpaidWater < 0
      ? { label: "Water paid in advance", amount: -row.unpaidWater }
      : { label: "Unpaid water", amount: -row.unpaidWater },
    ...(row.unpaidPower ? [{ label: "Unpaid electricity", amount: -row.unpaidPower }] : []),
    { label: "Cleaning and repainting", amount: -row.cleaningCharge },
    { label: "Damage repairs", amount: -row.damageCharge },
  ].map((line) => ({ ...line, amount: line.amount || 0 }));
}

export async function settlementPdf(
  context: SettlementContext
): Promise<{ bytes: Uint8Array; filename: string }> {
  const { settlement: row, plot } = context;
  const [agency] = await db.select().from(agencies).where(eq(agencies.id, row.agencyId)).limit(1);
  const name = agency?.displayName || agency?.name || "";
  const pdf = await PdfWriter.create(
    `Deposit settlement ${row.reference}`,
    `${name} · Deposit settlement ${row.reference} · Generated ${formatShortDate(eatDateISO())}`
  );
  pdf.header({
    name,
    contact: agency?.phone ?? "",
    title: "DEPOSIT SETTLEMENT",
    subtitle: row.reference,
  });
  pdf.facts([
    ["Tenant", row.tenantName],
    ["Plot and unit", `${plot.name}, Unit ${row.unitNumber}`],
    ["Move-out date", formatShortDate(row.moveOutDate)],
    [
      "Status",
      row.status === "completed"
        ? `Completed ${formatShortDate(eatDateISO(row.completedAt))}`
        : row.status === "cancelled"
          ? "Cancelled"
          : "Draft, not yet completed",
    ],
  ]);
  const signed = (amount: number) =>
    amount < 0 ? `-${formatKESDecimal(-amount)}` : formatKESDecimal(amount);
  pdf.heading("Settlement");
  pdf.row("Deposit held", formatKESDecimal(row.depositHeld), { strong: true });
  for (const line of settlementLines(row)) pdf.row(line.label, signed(line.amount));
  pdf.total(
    row.netRefund >= 0 ? "Net refund to tenant" : "Balance owed by tenant",
    formatKESDecimal(Math.abs(row.netRefund))
  );
  if (row.chargeNotes) {
    pdf.heading("Notes on charges");
    pdf.paragraph(row.chargeNotes);
  }
  if (row.refundMpesaCode) {
    pdf.facts([
      ["Refund M-Pesa code", row.refundMpesaCode],
      ["Refund date", formatShortDate(row.refundDate)],
    ]);
  }
  pdf.heading("Sign-off");
  pdf.paragraph("Both parties agree to the figures above.");
  await pdf.signatures([
    {
      role: "Tenant",
      name: row.tenantSignatureName,
      date: row.tenantSignedAt ? formatShortDate(eatDateISO(row.tenantSignedAt)) : "",
      image: row.tenantSignatureData,
    },
    {
      role: "Agency staff",
      name: row.staffSignatureName,
      date: row.staffSignedAt ? formatShortDate(eatDateISO(row.staffSignedAt)) : "",
      image: row.staffSignatureData,
    },
  ]);
  return {
    bytes: await pdf.bytes(),
    filename: `deposit-settlement-${plot.name}-${row.unitNumber}-${row.reference}.pdf`,
  };
}
