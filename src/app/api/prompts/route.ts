import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { plots, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  assertPlotScope,
  assertTenantScope,
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import {
  buildAccountReference,
  loadAgencyRails,
  loadPlotRails,
} from "@/lib/payment-rails";
import { tenantBillSnapshot } from "@/lib/utility-billing";
import {
  buildCaretakerPrompt,
  buildLandlordPrompt,
  buildTenantPrompt,
} from "@/lib/payment-prompts";
import {
  commissionSettlementForPlot,
  plotCollectionSnapshot,
  resolveCollectionMode,
} from "@/lib/collection-modes";
import { getCurrentPeriod } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * Copy-ready payment prompts.
 *
 *   tenant    — itemised rent + power + water + penalty, active rails, STK offer
 *   landlord  — commission settlement (direct-to-landlord) or payout confirmation
 *   caretaker — the short "unit, total, rail" line
 *
 * Every prompt is built from the session's own agency and the caller must be able
 * to see the underlying plot (`assertPlotScope`).
 */
const querySchema = z.object({
  kind: z.enum(["tenant", "landlord", "caretaker"]).default("tenant"),
  tenantId: z.string().trim().max(80).optional().default(""),
  plotId: z.string().trim().max(80).optional().default(""),
  billingPeriod: z.string().trim().max(10).optional().default(""),
});

function periodOf(value: string): string {
  return /^\d{4}-\d{2}$/.test(value) ? value : getCurrentPeriod();
}

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(
      actor,
      ["admin", "caretaker", "landlord", "tenant"],
      "view payment prompts"
    );
    if (roleErr) return roleErr;

    const parsed = querySchema.safeParse({
      kind: request.nextUrl.searchParams.get("kind") ?? "tenant",
      tenantId: request.nextUrl.searchParams.get("tenantId") ?? "",
      plotId: request.nextUrl.searchParams.get("plotId") ?? "",
      billingPeriod: request.nextUrl.searchParams.get("billingPeriod") ?? "",
    });
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid prompt request", code: "INVALID_INPUT" },
        { status: 400 }
      );
    }
    const { kind } = parsed.data;
    const billingPeriod = periodOf(parsed.data.billingPeriod);

    // ---- Tenant / caretaker: needs a tenant in this agency ----------------
    if (kind === "tenant" || kind === "caretaker") {
      if (kind === "caretaker" && actor.role === "tenant") {
        return forbiddenResponse("Forbidden: tenants cannot view caretaker prompts.");
      }
      if (!parsed.data.tenantId) {
        return Response.json({ error: "A tenant is required.", code: "INVALID_INPUT" }, { status: 400 });
      }
      const [row] = await db
        .select({ tenant: tenants, plot: plots })
        .from(tenants)
        .innerJoin(plots, eq(plots.id, tenants.plotId))
        .where(and(eq(tenants.id, parsed.data.tenantId), eq(tenants.agencyId, actor.agencyId)))
        .limit(1);
      if (!row) return Response.json({ error: "Tenant not found" }, { status: 404 });

      const scopeErr = assertPlotScope(actor, row.plot, "view this tenant's prompt");
      if (scopeErr) return scopeErr;
      const tenantErr = assertTenantScope(actor, row.tenant.id, "view this tenant's prompt");
      if (tenantErr) return tenantErr;

      const [{ summary, rail }, bill, snapshot] = await withDatabaseReady(() =>
        Promise.all([
          loadPlotRails(actor.agencyId, row.plot.id),
          tenantBillSnapshot({
            agencyId: actor.agencyId,
            tenantId: row.tenant.id,
            billingPeriod,
          }),
          plotCollectionSnapshot({
            agencyId: actor.agencyId,
            plotId: row.plot.id,
            billingPeriod,
          }),
        ])
      );
      if (!bill) return Response.json({ error: "Could not build the tenant bill" }, { status: 500 });

      const collectionMode = resolveCollectionMode({
        plotMode: row.plot.collectionMode,
        agencyDefault: summary.collectionModeDefault,
      });
      const accountReference = buildAccountReference({
        rule: rail.accountRefRule,
        unitNumber: row.tenant.unitNumber,
      });

      if (kind === "caretaker") {
        const prompt = buildCaretakerPrompt({
          agencyName: summary.agencyName,
          plotName: row.plot.name,
          unitNumber: row.tenant.unitNumber,
          totalDue: bill.totalDue,
          rail,
          accountReference,
        });
        return Response.json({ ok: true, kind, prompt, bill, rail, accountReference });
      }

      const prompt = buildTenantPrompt({
        agencyName: summary.agencyName,
        rails: summary,
        rail,
        bill,
        billingPeriod,
        accountReference,
        stkOffered: Boolean(summary.stkEnabled && rail.stkCapable),
        landlordDirect: collectionMode === "direct_to_landlord",
      });

      return Response.json(
        {
          ok: true,
          kind,
          prompt,
          bill,
          rail,
          rails: summary.rails,
          accountReference,
          collectionMode,
          commissionableRent: snapshot?.payable.rentCollected ?? bill.commissionableRent,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    // ---- Landlord: payout confirmation or commission invoice --------------
    if (actor.role === "tenant" || actor.role === "caretaker") {
      return forbiddenResponse("Forbidden: only admin or landlord can view landlord prompts.");
    }
    const plotId = parsed.data.plotId || "";
    if (!plotId) {
      return Response.json({ error: "A plot is required.", code: "INVALID_INPUT" }, { status: 400 });
    }
    const [plot] = await db
      .select()
      .from(plots)
      .where(and(eq(plots.id, plotId), eq(plots.agencyId, actor.agencyId)))
      .limit(1);
    if (!plot) return Response.json({ error: "Plot not found" }, { status: 404 });

    const scopeErr = assertPlotScope(actor, plot, "view this plot's landlord prompt");
    if (scopeErr) return scopeErr;

    const [snapshot, settlement, summary] = await withDatabaseReady(() =>
      Promise.all([
        plotCollectionSnapshot({ agencyId: actor.agencyId, plotId, billingPeriod }),
        commissionSettlementForPlot({ agencyId: actor.agencyId, plotId, billingPeriod }),
        loadAgencyRails(actor.agencyId),
      ])
    );
    if (!snapshot) return Response.json({ error: "Could not build the payout picture" }, { status: 500 });

    const agencyRail =
      summary.rails.find((line: (typeof summary.rails)[number]) => line.rail === "paybill") ??
      summary.rails[0] ??
      null;

    const prompt = buildLandlordPrompt({
      agencyName: summary.agencyName,
      landlordName: plot.landlordName,
      landlordPhone: plot.landlordPhone,
      plotName: plot.name,
      billingPeriod,
      collectionMode: snapshot.collectionMode,
      payable: snapshot.payable,
      agencyRail,
      commissionOwed: settlement.amount ?? snapshot.payable.commissionAmount,
      payoutReference: snapshot.referenceCode,
    });

    return Response.json(
      { ok: true, kind, prompt, snapshot, settlement, rail: agencyRail },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/prompts] Error:", error);
    return Response.json({ error: "Failed to build the payment prompt" }, { status: 500 });
  }
}
