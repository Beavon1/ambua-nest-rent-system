import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { plots } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { isFieldAgent, staffCan } from "@/lib/staff";
import {
  amountToSettle,
  approvePayoutBatch,
  buildSettlements,
  plotsMissingBatch,
  recordSettlementPayment,
  settlementTotals,
  upsertPayoutBatch,
  type PlotCollectionSnapshot,
} from "@/lib/collection-modes";
import { depositsHeldForAgency } from "@/lib/deposits-held";
import { formatPeriodLabel, getCurrentPeriod, shiftPeriod } from "@/lib/format";
import { commissionLabel, settlementDaysLabel, type SettlementFlag } from "@/lib/plot-terms";

export const dynamic = "force-dynamic";

/** Unsettled months this far back stay on the board. */
const LOOK_BACK_MONTHS = 3;

export interface SettlementRow {
  plotId: string;
  plotName: string;
  landlordName: string;
  billingPeriod: string;
  periodLabel: string;
  collectionMode: string;
  commissionLabel: string;
  commissionAmount: number;
  rentCollected: number;
  dueDays: string;
  windowStart: string;
  windowEnd: string;
  amount: number;
  outstanding: number;
  status: string;
  flag: SettlementFlag;
}

function toRow(row: PlotCollectionSnapshot): SettlementRow {
  return {
    plotId: row.plotId,
    plotName: row.plotName,
    landlordName: row.landlordName,
    billingPeriod: row.billingPeriod,
    periodLabel: formatPeriodLabel(row.billingPeriod),
    collectionMode: row.collectionMode,
    commissionLabel: commissionLabel(row.payable),
    commissionAmount: row.payable.commissionAmount,
    rentCollected: row.payable.rentCollected,
    dueDays: settlementDaysLabel(row.terms),
    windowStart: row.windowStart,
    windowEnd: row.windowEnd,
    amount: row.amount,
    outstanding: row.outstanding,
    status: row.payoutStatus,
    flag: row.flag,
  };
}

/** The month on screen, earlier months still open, and what the agency holds. */
async function settlementBoard(agencyId: string, period: string) {
  const earlier = Array.from({ length: LOOK_BACK_MONTHS }, (_, i) => shiftPeriod(getCurrentPeriod(), -i - 1));
  const months = Array.from(new Set([period, getCurrentPeriod(), ...earlier]));
  const [all, deposits] = await Promise.all([
    buildSettlements({ agencyId, periods: months }),
    depositsHeldForAgency(agencyId),
  ]);
  const month = all.filter((row) => row.billingPeriod === period);
  return {
    rows: month.map(toRow),
    /** Every month that is due or overdue today, oldest first. */
    alerts: all
      .filter((row) => row.flag === "due" || row.flag === "overdue")
      .sort((a, b) => a.windowEnd.localeCompare(b.windowEnd))
      .map(toRow),
    totals: { ...settlementTotals(month), depositsHeld: deposits.agency },
  };
}
export type SettlementBoardData = Awaited<ReturnType<typeof settlementBoard>>;

/**
 * Landlord payouts (agency-collected) and commission settlements
 * (direct-to-landlord).
 *
 * Every read and write is filtered by the session's `agency_id`. Approving a
 * payout is a CEO action (`approve_records`), and marking it paid requires a
 * reference number — that pairing is what keeps a payout auditable.
 */
const actionSchema = z.object({
  action: z.enum(["build", "build_all", "approve", "reject", "mark_paid"]),
  plotId: z.string().trim().max(80).optional().default(""),
  batchId: z.string().trim().max(80).optional().default(""),
  billingPeriod: z.string().trim().max(10).optional().default(""),
  expensesAmount: z.coerce.number().min(0).optional(),
  referenceCode: z.string().trim().max(60).optional().default(""),
  payoutRail: z.enum(["paybill", "till", "bank", "cash"]).optional(),
  /** Amount remitted or received; the whole balance when omitted. */
  amount: z.coerce.number().positive().max(1_000_000_000).optional(),
  /** Amount the CEO saw when approving; a changed figure must be seen first. */
  expectedNet: z.coerce.number().optional(),
  paidDate: z.string().trim().max(10).optional(),
  reason: z.string().trim().max(300).optional().default(""),
  note: z.string().trim().max(300).optional().default(""),
});

function periodOf(value: string | null | undefined): string {
  return /^\d{4}-\d{2}$/.test(value ?? "") ? value! : getCurrentPeriod();
}

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "view landlord payouts");
    if (roleErr) return roleErr;

    const period = periodOf(request.nextUrl.searchParams.get("period"));
    if (isFieldAgent(actor)) return forbiddenResponse("Forbidden: settlements are for office staff.");
    const board = await withDatabaseReady(() => settlementBoard(actor.agencyId, period));

    return Response.json(
      {
        period,
        periodLabel: formatPeriodLabel(period),
        ...board,
        canApprove: staffCan(actor, "approve_records"),
        canBuild: staffCan(actor, "direct_write"),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/payouts] Error:", error);
    return Response.json({ error: "Failed to load payouts" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(actor, ["admin"], "manage landlord payouts");
    if (roleErr) return roleErr;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = actionSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid action", code: "INVALID_INPUT" },
        { status: 400 }
      );
    }
    const data = parsed.data;
    const period = periodOf(data.billingPeriod);

    if (data.action === "build" || data.action === "build_all") {
      if (!staffCan(actor, "direct_write")) {
        return forbiddenResponse("Forbidden: field agents cannot build payout batches.");
      }

      if (data.action === "build") {
        if (!data.plotId) {
          return Response.json({ error: "A plot is required.", code: "INVALID_INPUT" }, { status: 400 });
        }
        const result = await withDatabaseReady(() =>
          upsertPayoutBatch({
            agencyId: actor.agencyId,
            plotId: data.plotId,
            billingPeriod: period,
            expensesAmount: data.expensesAmount,
            note: data.note,
            actorName: actor.actorName,
          })
        );
        if (!result.ok) {
          return Response.json(
            { error: result.error, code: result.code },
            { status: result.code === "NOT_FOUND" ? 404 : 409 }
          );
        }
      } else {
        const missing = await withDatabaseReady(() =>
          plotsMissingBatch({ agencyId: actor.agencyId, billingPeriod: period })
        );
        for (const plot of missing) {
          await upsertPayoutBatch({
            agencyId: actor.agencyId,
            plotId: plot.id,
            billingPeriod: period,
            actorName: actor.actorName,
          }).catch(() => undefined);
        }
      }
    } else {
      // Approval, rejection and payment are CEO-only.
      if (!staffCan(actor, "approve_records")) {
        return forbiddenResponse(
          "Forbidden: only the agency owner (CEO) can approve or settle a landlord payout."
        );
      }

      if (data.action === "mark_paid") {
        const result = await withDatabaseReady(() =>
          recordSettlementPayment({
            agencyId: actor.agencyId,
            batchId: data.batchId,
            referenceCode: data.referenceCode,
            amount: data.amount,
            rail: data.payoutRail,
            paidDate: data.paidDate,
            actorName: actor.actorName,
          })
        );
        if (!result.ok) {
          const status = result.code === "NOT_FOUND" ? 404 : 409;
          return Response.json({ error: result.error, code: result.code }, { status });
        }
      } else {
        let batchId = data.batchId;
        if (data.action === "approve" && data.plotId) {
          // Refresh the draft so approval always fixes the current figures.
          const built = await withDatabaseReady(() =>
            upsertPayoutBatch({
              agencyId: actor.agencyId,
              plotId: data.plotId,
              billingPeriod: period,
              actorName: actor.actorName,
            })
          );
          if (!built.ok || !built.batch) {
            return Response.json({ error: built.error, code: built.code }, { status: 409 });
          }
          if (
            data.expectedNet !== undefined &&
            Math.abs(amountToSettle(built.batch) - data.expectedNet) > 0.005
          ) {
            return Response.json(
              {
                error: "New payments or expenses changed this statement. Check the new figures, then approve.",
                code: "FIGURES_CHANGED",
              },
              { status: 409 }
            );
          }
          batchId = built.batch.id;
        }
        if (!batchId) {
          return Response.json({ error: "A payout batch is required.", code: "INVALID_INPUT" }, { status: 400 });
        }
        const result = await withDatabaseReady(() =>
          approvePayoutBatch({
            agencyId: actor.agencyId,
            batchId,
            actorUserId: actor.userId ?? "",
            actorName: actor.actorName,
            approve: data.action === "approve",
            reason: data.reason,
          })
        );
        if (!result.ok) {
          return Response.json(
            { error: result.error, code: result.code },
            { status: result.code === "NOT_FOUND" ? 404 : 409 }
          );
        }
      }
    }

    return Response.json({ ok: true, period, ...(await settlementBoard(actor.agencyId, period)) });
  } catch (error) {
    console.error("[POST /api/payouts] Error:", error);
    return Response.json({ error: "Failed to update the payout batch" }, { status: 500 });
  }
}
