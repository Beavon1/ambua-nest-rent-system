import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  mpesaIngestionEvents,
  plots,
  tenants,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, desc, eq, inArray } from "drizzle-orm";
import {
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { parseReasons } from "@/lib/mpesa-reconcile";
import { payerAliasKey } from "@/lib/payer-aliases";
import { phoneVariants } from "@/lib/phone";

export const dynamic = "force-dynamic";

/**
 * GET /api/mpesa/review — the `Needs Review` queue.
 *
 * Returns confirmations that could not be auto-matched, each with the reasons
 * it needs a human and a short list of plausible tenancies so the office can
 * assign it in one click. Admin only.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(
      actor,
      ["admin"],
      "view the M-Pesa needs-review queue"
    );
    if (denied) return denied;

    const statusParam = request.nextUrl.searchParams.get("status") ?? "needs_review";
    const allowed = ["needs_review", "duplicate", "pending_verification", "rejected", "matched", "refund_flagged", "all"];
    const status = allowed.includes(statusParam) ? statusParam : "needs_review";
    const limitRaw = Number(request.nextUrl.searchParams.get("limit") ?? 50);
    const limit = Math.min(Math.max(limitRaw || 50, 1), 200);

    const data = await withDatabaseReady(async () => {
      const where =
        status === "all"
          ? eq(mpesaIngestionEvents.agencyId, actor.agencyId)
          : and(
              eq(mpesaIngestionEvents.agencyId, actor.agencyId),
              eq(mpesaIngestionEvents.status, status)
            );

      const events = await db
        .select()
        .from(mpesaIngestionEvents)
        .where(where)
        .orderBy(desc(mpesaIngestionEvents.createdAt))
        .limit(limit);

      const [agencyPlots, agencyTenants] = await Promise.all([
        db.select().from(plots).where(eq(plots.agencyId, actor.agencyId)),
        db.select().from(tenants).where(eq(tenants.agencyId, actor.agencyId)),
      ]);

      const plotById = new Map(agencyPlots.map((plot) => [plot.id, plot]));
      const activeTenants = agencyTenants.filter((t) => t.status !== "vacated" && t.status !== "vacant");

      const items = events.map((event) => {
        const senderVariants = new Set(
          phoneVariants(event.senderPhone).map((v) => v.replace(/\D/g, ""))
        );
        const ref = (event.accountReference || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

        const suggestions = activeTenants
          .filter((tenant) => {
            if (tenant.id === event.tenantId) return true;
            const phoneHit = tenant.phone
              ? phoneVariants(tenant.phone).some((v) =>
                  senderVariants.has(v.replace(/\D/g, ""))
                )
              : false;
            const unitHit =
              ref.length >= 2 &&
              tenant.unitNumber.toUpperCase().replace(/[^A-Z0-9]/g, "") === ref;
            const plot = plotById.get(tenant.plotId);
            const plotHit = Boolean(
              ref &&
                plot &&
                (plot.code.toUpperCase().replace(/[^A-Z0-9]/g, "") === ref ||
                  plot.name.toUpperCase().replace(/[^A-Z0-9]/g, "") === ref)
            );
            return phoneHit || unitHit || plotHit;
          })
          .slice(0, 6)
          .map((tenant) => {
            const plot = plotById.get(tenant.plotId);
            return {
              tenantId: tenant.id,
              tenantName: tenant.fullName,
              unitNumber: tenant.unitNumber,
              plotId: tenant.plotId,
              plotName: plot?.name ?? "",
              phone: tenant.phone,
            };
          });

        const linkedPlot = event.plotId ? plotById.get(event.plotId) : undefined;
        return {
          id: event.id,
          agencyId: event.agencyId,
          source: event.source,
          mpesaReceiptNumber: event.mpesaReceiptNumber,
          amount: Number(event.amount) || 0,
          senderPhone: event.senderPhone,
          senderName: event.senderName,
          accountReference: event.accountReference,
          billingPeriod: event.billingPeriod,
          status: event.status,
          matchStrategy: event.matchStrategy,
          matchConfidence: event.matchConfidence,
          reasons: parseReasons(event.reviewReasons),
          tenantId: event.tenantId,
          plotId: event.plotId,
          plotName: linkedPlot?.name ?? "",
          submissionId: event.submissionId,
          paymentId: event.paymentId,
          reviewedBy: event.reviewedBy,
          reviewedAt: event.reviewedAt,
          reviewNote: event.reviewNote,
          rawMessage: event.rawMessage,
          createdAt: event.createdAt.toISOString(),
          suggestions,
          canRemember: payerAliasKey(event) !== null,
        };
      });

      const pendingCounts = await db
        .select({ status: mpesaIngestionEvents.status })
        .from(mpesaIngestionEvents)
        .where(
          and(
            eq(mpesaIngestionEvents.agencyId, actor.agencyId),
            inArray(mpesaIngestionEvents.status, ["needs_review", "pending_verification", "refund_flagged"])
          )
        );

      return {
        items,
        counts: {
          needsReview: pendingCounts.filter((c) => c.status === "needs_review").length,
          pendingVerification: pendingCounts.filter(
            (c) => c.status === "pending_verification"
          ).length,
          refundFlagged: pendingCounts.filter((c) => c.status === "refund_flagged").length,
        },
      };
    });

    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[GET /api/mpesa/review] Error:", error);
    return Response.json(
      { error: "Failed to load the M-Pesa review queue" },
      { status: 500 }
    );
  }
}
