import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { houseInspections, inspectionPhotos, plots, tenants } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { acknowledgeMoveInPhotos } from "@/lib/move-in-photos";
import { assertPlotScope, requireRoles, resolveActorContext } from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/inspections/[id]/acknowledgment
 *
 * Admin / caretaker: ask the tenant to acknowledge the move-in photos (asking
 * again after new photos re-opens it). Tenant: acknowledge them.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(
      actor,
      ["admin", "caretaker", "tenant"],
      "manage photo acknowledgments"
    );
    if (denied) return denied;

    const [row] = await db
      .select({ inspection: houseInspections, plot: plots, tenant: tenants })
      .from(houseInspections)
      .innerJoin(plots, eq(plots.id, houseInspections.plotId))
      .innerJoin(tenants, eq(tenants.id, houseInspections.tenantId))
      .where(and(eq(houseInspections.id, id), eq(houseInspections.agencyId, actor.agencyId)))
      .limit(1);
    if (!row || (actor.role === "tenant" && row.tenant.id !== actor.tenantId)) {
      return Response.json({ error: "Inspection not found", code: "NOT_FOUND" }, { status: 404 });
    }

    if (actor.role === "tenant") {
      const done = await acknowledgeMoveInPhotos({
        agencyId: actor.agencyId,
        tenantId: row.tenant.id,
        name: row.tenant.fullName,
      });
      if (done) {
        await writeAuditLog({
          agencyId: actor.agencyId,
          actor,
          action: "inspection.photos_acknowledged",
          entityType: "house_inspection",
          entityId: done.inspectionId,
          summary: `${row.tenant.fullName} acknowledged the move-in photos for ${row.plot.name} Unit ${row.tenant.unitNumber}`,
        });
      }
      return Response.json({ ok: true });
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const scopeErr = assertPlotScope(actor, row.plot, "request a photo acknowledgment");
    if (scopeErr) return scopeErr;
    const [photo] = await db
      .select({ id: inspectionPhotos.id })
      .from(inspectionPhotos)
      .where(and(eq(inspectionPhotos.inspectionId, id), eq(inspectionPhotos.phase, "move_in")))
      .limit(1);
    if (!photo) {
      return Response.json(
        { error: "Add move-in photos before asking the tenant to acknowledge them." },
        { status: 409 }
      );
    }
    await db
      .update(houseInspections)
      .set({
        tenantAckRequestedAt: new Date().toISOString(),
        tenantAckRequestedBy: actor.actorName || actor.caretakerName || actor.role,
        tenantAckAt: "",
        tenantAckName: "",
        updatedAt: new Date(),
      })
      .where(eq(houseInspections.id, id));
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "inspection.acknowledgment_requested",
      entityType: "house_inspection",
      entityId: id,
      summary: `Asked ${row.tenant.fullName} to acknowledge the move-in photos for ${row.plot.name} Unit ${row.tenant.unitNumber}`,
      before: {
        tenantAckAt: row.inspection.tenantAckAt,
        tenantAckName: row.inspection.tenantAckName,
      },
    });
    return Response.json({ ok: true });
  });
}
