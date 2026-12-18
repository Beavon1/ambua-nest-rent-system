import { NextRequest } from "next/server";
import { db } from "@/db";
import { plots } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import {
  isPlotAccessibleByActor,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { logAuditEntry } from "@/lib/whatsapp-receipt";

export const dynamic = "force-dynamic";

const createPlotSchema = z.object({
  agencyId: z.string().trim().optional(),
  name: z.string().trim().min(1, "Plot name is required").max(160),
  code: z.string().trim().max(40).optional().default(""),
  location: z.string().trim().max(200).optional().default(""),
  landlordName: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .default("Benedict Nyatangi"),
  landlordPhone: z.string().trim().max(40).optional().default(""),
  caretakerName: z.string().trim().max(160).optional().default(""),
  caretakerPhone: z.string().trim().max(40).optional().default(""),
  commissionRate: z.coerce.number().min(0).max(100).optional().default(5),
  totalUnits: z.coerce.number().int().min(0).max(5000).optional().default(0),
  notes: z.string().trim().max(1000).optional().default(""),
});

export async function GET(request: NextRequest) {
  try {
    const rows = await withDatabaseReady(async () => {
      const actor = await resolveActorContext(request);
      const agencyPlots = await db
        .select()
        .from(plots)
        .where(eq(plots.agencyId, actor.agencyId))
        .orderBy(asc(plots.name));
      return agencyPlots.filter((p) => isPlotAccessibleByActor(actor, p));
    });
    return Response.json({ plots: rows });
  } catch (error) {
    console.error("[GET /api/plots] Error:", error);
    return Response.json({ error: "Failed to list plots" }, { status: 500 });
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
      "create rental plots (Landlords and Caretakers cannot create or edit plots)"
    );
    if (denied) return denied;

    const parsed = createPlotSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid plot payload" },
        { status: 400 }
      );
    }

    const created = await withDatabaseReady(async () => {
      const id = `plot-${crypto.randomUUID().slice(0, 12)}`;
      const now = new Date();
      const [row] = await db
        .insert(plots)
        .values({
          id,
          agencyId: actor.agencyId,
          name: parsed.data.name,
          code:
            parsed.data.code ||
            parsed.data.name
              .replace(/[^a-zA-Z0-9]/g, "")
              .slice(0, 6)
              .toUpperCase(),
          location: parsed.data.location,
          landlordName: parsed.data.landlordName,
          landlordPhone: parsed.data.landlordPhone,
          caretakerName: parsed.data.caretakerName,
          caretakerPhone: parsed.data.caretakerPhone,
          commissionRate: parsed.data.commissionRate,
          totalUnits: parsed.data.totalUnits,
          notes: parsed.data.notes,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await logAuditEntry({
        agencyId: actor.agencyId,
        actorRole: "admin",
        actorName: "Agency Admin",
        action: "plot_created",
        entityType: "plot",
        entityId: row.id,
        summary: `Created plot "${row.name}" under Landlord ${row.landlordName} (${row.commissionRate}% commission${row.caretakerName ? `, Caretaker: ${row.caretakerName}` : ", No Caretaker"}).`,
      });

      return row;
    });

    return Response.json({ plot: created }, { status: 201 });
  } catch (error) {
    console.error("[POST /api/plots] Error:", error);
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to create plot",
      },
      { status: 500 }
    );
  }
}
