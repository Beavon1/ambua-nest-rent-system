import { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { plots } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  isPlotAccessibleByActor,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { formatPeriodLabel } from "@/lib/format";
import { eatDateISO } from "@/lib/time-eat";
import {
  buildCommissionLedger,
  commissionStatusLabel,
  recordCommissionProof,
} from "@/lib/commissions";

export const dynamic = "force-dynamic";

/**
 * GET /api/commissions?period=YYYY-MM
 *
 * The landlord commission ledger: agency commission, payout-day
 * settlement, PENDING / PAID / OVERDUE. Agency admins see every plot; a
 * landlord session or landlord portal link only sees its own properties.
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    if (actor.role === "caretaker" || actor.role === "tenant") {
      return Response.json(
        { error: "Commission data is not available to this role." },
        { status: 403 }
      );
    }

    const url = new URL(request.url);
    const period = url.searchParams.get("period") ?? eatDateISO().slice(0, 7);
    const plotId = url.searchParams.get("plotId") ?? "";

    const agencyPlots = await db
      .select()
      .from(plots)
      .where(eq(plots.agencyId, actor.agencyId));
    const accessible = agencyPlots
      .filter((plot) => isPlotAccessibleByActor(actor, plot))
      .map((plot) => plot.id);
    const scoped = plotId
      ? accessible.filter((id) => id === plotId)
      : accessible;

    const ledger = await buildCommissionLedger(actor.agencyId, {
      plotIds: scoped,
      period,
    });

    return Response.json(
      {
        period,
        periodLabel: formatPeriodLabel(period),
        rows: ledger.rows.map((row) => ({
          ...row,
          statusBadge: commissionStatusLabel(row.status),
        })),
        totals: ledger.totals,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

const proofSchema = z.object({
  plotId: z.string().trim().min(1, "Choose the property"),
  billingPeriod: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}$/, "Use the YYYY-MM billing period"),
  rawMessage: z.string().trim().min(10, "Paste the proof message").max(4000),
  overrideCode: z.string().trim().max(20).optional().default(""),
  overrideAmount: z.coerce.number().min(0).max(10_000_000).optional().default(0),
  overrideMessageAt: z.string().trim().max(30).optional().default(""),
});

/**
 * POST /api/commissions — paste the landlord's commission payment message.
 *
 * Records a COMMISSION_RECEIVED entry against the month's COMMISSION_DUE and
 * stores the message verbatim. The month is marked settled only when the
 * matched receipts cover the amount due. Part payments and overpayments are
 * flagged for review. Replays are refused and written to the audit trail.
 * Admin-only: commission figures are never edited from a portal.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(
      actor,
      ["admin"],
      "verify landlord commission proofs"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = proofSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid commission proof" },
        { status: 400 }
      );
    }

    const [plot] = await db
      .select()
      .from(plots)
      .where(
        and(eq(plots.id, parsed.data.plotId), eq(plots.agencyId, actor.agencyId))
      )
      .limit(1);
    if (!plot) {
      return Response.json({ error: "Property not found" }, { status: 404 });
    }

    const result = await recordCommissionProof({
      agencyId: actor.agencyId,
      plotId: plot.id,
      billingPeriod: parsed.data.billingPeriod,
      rawMessage: parsed.data.rawMessage,
      overrideCode: parsed.data.overrideCode,
      overrideAmount: parsed.data.overrideAmount,
      overrideMessageAt: parsed.data.overrideMessageAt,
      actorName: actor.actorName || "Admin",
      actorRole: "admin",
      actorScope: actor.sessionId ? `session:${actor.sessionId}` : "",
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    if (!result.ok) {
      const status =
        result.code === "PLOT_NOT_FOUND"
          ? 404
          : result.code === "INVALID_PROOF"
            ? 422
            : 409;
      return Response.json(
        { error: result.error, code: result.code, collectionModeSource: result.collectionModeSource },
        { status }
      );
    }

    const message =
      result.balanceStatus === "SETTLED"
        ? `Proof ${result.mpesaCode} recorded — commission settled in full.`
        : result.balanceStatus === "OVERPAID"
          ? `Proof ${result.mpesaCode} recorded — more than the amount due, flagged for review.`
          : `Proof ${result.mpesaCode} recorded — part payment, balance still due.`;

    return Response.json(
      { ...result, ok: true, message },
      { status: 201 }
    );
  });
}
