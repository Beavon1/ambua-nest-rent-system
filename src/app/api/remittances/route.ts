import { NextRequest } from "next/server";
import { db } from "@/db";
import { agencies, plots, remittances } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { getCurrentPeriod, getTodayISO } from "@/lib/format";
import { inArray } from "drizzle-orm";
import {
  assertSameAgency,
  isPlotAccessibleByActor,
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";

import { commissionOn, resolvePlotTerms } from "@/lib/plot-terms";
import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const createRemittanceSchema = z.object({
  plotId: z.string().trim().min(1, "Plot is required"),
  landlordName: z.string().trim().min(1).max(160).optional(),
  billingPeriod: z.string().trim().optional().default(""),
  grossCollected: z.coerce.number().min(0),
  /** The plot's own commission when omitted. */
  commissionRate: z.coerce.number().min(0).max(100).optional(),
  commissionAmount: z.coerce.number().min(0).optional(),
  netRemitted: z.coerce.number().min(0).optional(),
  remittanceDate: z.string().trim().optional().default(""),
  referenceCode: z.string().trim().max(80).optional().default(""),
  paymentMethod: z
    .enum(["Bank Transfer", "M-Pesa", "Cash", "Cheque"])
    .optional()
    .default("Bank Transfer"),
  status: z.enum(["remitted", "collected"]).optional().default("remitted"),
  stampLabel: z
    .string()
    .trim()
    .max(120)
    .optional()
    .default("COLLECTED & REMITTED TO LANDLORD"),
  notes: z.string().trim().max(1000).optional().default(""),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const rows = await withDatabaseReady(async () => {
      if (actor.role === "caretaker" || actor.role === "tenant") return [];
      const agencyPlots = await db
        .select()
        .from(plots)
        .where(eq(plots.agencyId, actor.agencyId));
      const allowedPlotIds = agencyPlots
        .filter((p) => isPlotAccessibleByActor(actor, p))
        .map((p) => p.id);
      if (allowedPlotIds.length === 0) return [];
      return db
        .select()
        .from(remittances)
        .where(inArray(remittances.plotId, allowedPlotIds))
        .orderBy(desc(remittances.remittanceDate), desc(remittances.createdAt));
    });
    return Response.json({ remittances: rows });
  } catch (error) {
    console.error("[GET /api/remittances] Error:", error);
    return Response.json(
      { error: "Failed to list landlord remittances" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );
    const denied = requireRoles(
      actor,
      ["admin"],
      "stamp and record landlord remittance payouts"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = createRemittanceSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid remittance payload" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, parsed.data.plotId))
        .limit(1);

      if (!plot) {
        return { error: "Plot not found", status: 404 as const };
      }

      const agErr = assertSameAgency(actor, plot.agencyId, "plot");
      if (agErr) return { response: agErr };

      const billingPeriod = /^\d{4}-\d{2}$/.test(parsed.data.billingPeriod)
        ? parsed.data.billingPeriod
        : getCurrentPeriod();
      const remittanceDate = /^\d{4}-\d{2}-\d{2}$/.test(
        parsed.data.remittanceDate
      )
        ? parsed.data.remittanceDate
        : getTodayISO();

      const grossCollected = parsed.data.grossCollected;
      const [agency] = await db
        .select()
        .from(agencies)
        .where(eq(agencies.id, plot.agencyId))
        .limit(1);
      const terms = resolvePlotTerms(plot, agency);
      if (terms.collectionMode === "direct_to_landlord") {
        return {
          error: "The landlord collects the rent on this plot, so there is nothing to remit.",
          status: 409 as const,
        };
      }
      const commissionRate = parsed.data.commissionRate ?? terms.commissionRate;
      const commissionAmount =
        parsed.data.commissionAmount ??
        commissionOn(
          grossCollected,
          parsed.data.commissionRate === undefined
            ? terms
            : { commissionType: "percent", commissionRate, commissionFlat: 0 }
        );
      const netRemitted =
        parsed.data.netRemitted ??
        Number(Math.max(0, grossCollected - commissionAmount).toFixed(2));

      const now = new Date();
      const [created] = await db
        .insert(remittances)
        .values({
          id: `rem-${crypto.randomUUID().slice(0, 12)}`,
          agencyId: plot.agencyId,
          plotId: plot.id,
          landlordName: parsed.data.landlordName || plot.landlordName,
          billingPeriod,
          grossCollected,
          commissionRate,
          commissionAmount,
          netRemitted,
          remittanceDate,
          referenceCode: parsed.data.referenceCode.toUpperCase(),
          paymentMethod: parsed.data.paymentMethod,
          status: parsed.data.status,
          stampLabel:
            parsed.data.stampLabel || "COLLECTED & REMITTED TO LANDLORD",
          notes: parsed.data.notes,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      return { remittance: created, status: 201 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ remittance: result.remittance }, { status: 201 });
  } catch (error) {
    console.error("[POST /api/remittances] Error:", error);
    return Response.json(
      { error: "Failed to record landlord remittance" },
      { status: 500 }
    );
  }
}
