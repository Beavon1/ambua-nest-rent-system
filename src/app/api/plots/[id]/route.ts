import { NextRequest } from "next/server";
import { db } from "@/db";
import { plots } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  assertSameAgency,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { logAuditEntry } from "@/lib/whatsapp-receipt";

export const dynamic = "force-dynamic";

const updatePlotSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  code: z.string().trim().max(40).optional(),
  location: z.string().trim().max(200).optional(),
  landlordName: z.string().trim().min(1).max(160).optional(),
  landlordPhone: z.string().trim().max(40).optional(),
  caretakerName: z.string().trim().max(160).optional(),
  caretakerPhone: z.string().trim().max(40).optional(),
  commissionRate: z.coerce.number().min(0).max(100).optional(),
  totalUnits: z.coerce.number().int().min(0).max(5000).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );

    const denied = requireRoles(
      actor,
      ["admin"],
      "edit plots or commission rates (Landlords and Caretakers have read-only plot access)"
    );
    if (denied) return denied;

    const parsed = updatePlotSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid plot update" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, id))
        .limit(1);
      if (!existing) return { status: 404 as const, error: "Plot not found" };

      const agencyErr = assertSameAgency(actor, existing.agencyId, "plot");
      if (agencyErr) return { response: agencyErr };

      const [row] = await db
        .update(plots)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(eq(plots.id, id))
        .returning();

      await logAuditEntry({
        agencyId: existing.agencyId,
        actorRole: "admin",
        actorName: "Agency Admin",
        action: "plot_updated",
        entityType: "plot",
        entityId: row.id,
        summary: `Updated plot "${row.name}" (Landlord: ${row.landlordName}, Caretaker: ${row.caretakerName || "None"}, Commission: ${row.commissionRate}%).`,
      });

      return { plot: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ plot: result.plot });
  } catch (error) {
    console.error("[PATCH /api/plots/[id]] Error:", error);
    return Response.json({ error: "Failed to update plot" }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const actor = await withDatabaseReady(() => resolveActorContext(request));

    const denied = requireRoles(
      actor,
      ["admin"],
      "delete plots (Landlords and Caretakers cannot delete plots)"
    );
    if (denied) return denied;

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, id))
        .limit(1);
      if (!existing) return { status: 404 as const, error: "Plot not found" };

      const agencyErr = assertSameAgency(actor, existing.agencyId, "plot");
      if (agencyErr) return { response: agencyErr };

      const [row] = await db.delete(plots).where(eq(plots.id, id)).returning();
      return { deleted: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ deleted: true, id: result.deleted.id });
  } catch (error) {
    console.error("[DELETE /api/plots/[id]] Error:", error);
    return Response.json({ error: "Failed to delete plot" }, { status: 500 });
  }
}
