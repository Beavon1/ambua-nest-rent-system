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
import { staffCan } from "@/lib/staff";
import {
  approvePayoutBatch,
  commissionSettlementForPlot,
  listPayoutBatches,
  markPayoutPaid,
  payoutTotals,
  plotCollectionSnapshot,
  plotsMissingBatch,
  upsertPayoutBatch,
} from "@/lib/collection-modes";
import { formatPeriodLabel, getCurrentPeriod } from "@/lib/format";

export const dynamic = "force-dynamic";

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
  payoutDestination: z.string().trim().max(60).optional().default(""),
  /** Net the CEO saw when approving; a changed figure must be seen first. */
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
    const batches = await withDatabaseReady(() =>
      listPayoutBatches({ agencyId: actor.agencyId, billingPeriod: period })
    );
    const missing = await withDatabaseReady(() =>
      plotsMissingBatch({ agencyId: actor.agencyId, billingPeriod: period })
    );

    return Response.json(
      {
        period,
        periodLabel: formatPeriodLabel(period),
        batches,
        totals: payoutTotals(batches),
        missingPlots: missing,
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
          markPayoutPaid({
            agencyId: actor.agencyId,
            batchId: data.batchId,
            referenceCode: data.referenceCode,
            payoutRail: data.payoutRail,
            payoutDestination: data.payoutDestination,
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
            Math.abs(built.batch.netLandlordPayable - data.expectedNet) > 0.005
          ) {
            return Response.json(
              {
                error: "New payments or expenses changed this payout. Check the new figures, then approve.",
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

    const batches = await listPayoutBatches({ agencyId: actor.agencyId, billingPeriod: period });
    return Response.json({
      ok: true,
      period,
      batches,
      totals: payoutTotals(batches),
      missingPlots: await plotsMissingBatch({ agencyId: actor.agencyId, billingPeriod: period }),
    });
  } catch (error) {
    console.error("[POST /api/payouts] Error:", error);
    return Response.json({ error: "Failed to update the payout batch" }, { status: 500 });
  }
}

/**
 * GET /api/payouts/commission?plotId=&period= is handled here through the
 * `commission` action so the landlord prompt and the payout screen share one
 * implementation.
 */
export async function PUT(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "view commission settlements");
    if (roleErr) return roleErr;

    const parsed = z
      .object({ plotId: z.string().trim().min(1), billingPeriod: z.string().trim().max(10).optional().default("") })
      .safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json({ error: "A plot is required.", code: "INVALID_INPUT" }, { status: 400 });
    }

    const [plot] = await db
      .select({ id: plots.id })
      .from(plots)
      .where(and(eq(plots.id, parsed.data.plotId), eq(plots.agencyId, actor.agencyId)))
      .limit(1);
    if (!plot) return Response.json({ error: "Plot not found" }, { status: 404 });

    const settlement = await commissionSettlementForPlot({
      agencyId: actor.agencyId,
      plotId: plot.id,
      billingPeriod: periodOf(parsed.data.billingPeriod),
    });
    const snapshot = await plotCollectionSnapshot({
      agencyId: actor.agencyId,
      plotId: plot.id,
      billingPeriod: periodOf(parsed.data.billingPeriod),
    });

    return Response.json({ ok: true, settlement, snapshot });
  } catch (error) {
    console.error("[PUT /api/payouts] Error:", error);
    return Response.json({ error: "Failed to load the commission settlement" }, { status: 500 });
  }
}
