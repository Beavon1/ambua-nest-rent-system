import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { withVendorDispatchDatabaseReady } from "@/db/bootstrap";
import { maintenanceRequests, plots, vendors } from "@/db/schema";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { writeAuditLog } from "@/lib/audit";
import { normalizeKenyanPhone } from "@/lib/phone";
import { vendorTradeLabel } from "@/lib/repair-routing";
import { sanitizePlainLine } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

const patchSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  trade: z.enum(["plumbing", "electrical", "carpentry", "painting", "general"]).optional(),
  phone: z.string().trim().max(40).optional(),
  area: z.string().trim().max(120).optional(),
  /** '' clears the landlord scope and makes this an agency-wide fundi. */
  landlordId: z.string().trim().max(60).optional(),
  landlordName: z.string().trim().max(160).optional(),
  isActive: z.boolean().optional(),
});

/** PATCH /api/vendors/[id] — edit a fundi (never touches existing tickets). */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withVendorDispatchDatabaseReady(async () => {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["admin"], "manage the vendors / fundis directory");
    if (denied) return denied;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Check the fundi details.", code: "INVALID_INPUT" },
        { status: 400, headers: NO_STORE }
      );
    }

    const [existing] = await db
      .select()
      .from(vendors)
      .where(and(eq(vendors.id, id), eq(vendors.workspaceId, actor.agencyId)))
      .limit(1);
    if (!existing) {
      return Response.json({ error: "Fundi not found.", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }

    const landlordKey =
      parsed.data.landlordId === undefined
        ? existing.landlordId
        : parsed.data.landlordId
          ? normalizeKenyanPhone(parsed.data.landlordId)
          : "";
    if (parsed.data.landlordId && !landlordKey) {
      return Response.json(
        { error: "A landlord fundi needs a valid Kenyan landlord phone number.", code: "INVALID_LANDLORD" },
        { status: 400, headers: NO_STORE }
      );
    }

    const [row] = await db
      .update(vendors)
      .set({
        ...(parsed.data.name !== undefined ? { name: sanitizePlainLine(parsed.data.name, 120) } : {}),
        ...(parsed.data.trade !== undefined ? { trade: parsed.data.trade } : {}),
        ...(parsed.data.phone !== undefined ? { phone: sanitizePlainLine(parsed.data.phone, 40) } : {}),
        ...(parsed.data.area !== undefined ? { area: sanitizePlainLine(parsed.data.area, 120) } : {}),
        ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
        ...(parsed.data.landlordId !== undefined
          ? {
              landlordId: landlordKey,
              landlordName: landlordKey
                ? sanitizePlainLine(parsed.data.landlordName ?? existing.landlordName, 160) || "Landlord"
                : "",
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(vendors.id, id), eq(vendors.workspaceId, actor.agencyId)))
      .returning();

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: parsed.data.isActive === false ? "vendor.deactivated" : "vendor.updated",
      entityType: "vendor",
      entityId: row.id,
      summary: `Updated fundi ${row.name} (${vendorTradeLabel(row.trade)})${row.isActive ? "" : " — deactivated"}.`,
      before: { name: existing.name, trade: existing.trade, phone: existing.phone, area: existing.area },
      after: { name: row.name, trade: row.trade, phone: row.phone, area: row.area, isActive: row.isActive },
    });

    return Response.json({ vendor: row }, { headers: NO_STORE });
  });
}

/**
 * DELETE /api/vendors/[id] — retire a fundi.
 *
 * The row is kept and `is_active` is set to FALSE so every historical ticket
 * keeps its service provider. Properties that used it as their default fundi are
 * cleared back to "no default" in the same write.
 */
export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withVendorDispatchDatabaseReady(async () => {
    const { id } = await context.params;
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "manage the vendors / fundis directory");
    if (denied) return denied;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const [existing] = await db
      .select()
      .from(vendors)
      .where(and(eq(vendors.id, id), eq(vendors.workspaceId, actor.agencyId)))
      .limit(1);
    if (!existing) {
      return Response.json({ error: "Fundi not found.", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }

    const [row] = await db
      .update(vendors)
      .set({ isActive: false, updatedAt: new Date() })
      .where(and(eq(vendors.id, id), eq(vendors.workspaceId, actor.agencyId)))
      .returning();

    const clearedProperties = await db
      .update(plots)
      .set({ defaultVendorId: null, updatedAt: new Date() })
      .where(and(eq(plots.agencyId, actor.agencyId), eq(plots.defaultVendorId, id)))
      .returning({ id: plots.id });

    /** Tickets keep the vendor id for history, but the assignment is inactive. */
    const openTickets = await db
      .select({ id: maintenanceRequests.id })
      .from(maintenanceRequests)
      .where(
        and(
          eq(maintenanceRequests.agencyId, actor.agencyId),
          eq(maintenanceRequests.vendorId, id)
        )
      )
      .limit(200);

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "vendor.deactivated",
      entityType: "vendor",
      entityId: row.id,
      summary: `Deactivated fundi ${row.name} · cleared as default on ${clearedProperties.length} propert${clearedProperties.length === 1 ? "y" : "ies"} · ${openTickets.length} historical ticket(s) keep the record.`,
      before: { isActive: existing.isActive },
      after: { isActive: false, clearedPlotIds: clearedProperties.map((plot) => plot.id) },
    });

    return Response.json(
      { vendor: row, clearedPlotIds: clearedProperties.map((plot) => plot.id) },
      { headers: NO_STORE }
    );
  });
}
