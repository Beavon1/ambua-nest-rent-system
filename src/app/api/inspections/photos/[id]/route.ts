import { NextRequest } from "next/server";
import { db } from "@/db";
import { houseInspections, inspectionPhotos, plots } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  assertPlotScope,
  forbiddenResponse,
  requireRoles,
  resolveActorContext,
  assertTenantScope,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const patchPhotoSchema = z.object({
  areaLabel: z.string().trim().min(1).max(120).optional(),
  conditionStatus: z
    .enum(["good", "fair", "wear", "damage", "missing"])
    .optional(),
  notes: z.string().trim().max(1500).optional(),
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
      ["admin", "caretaker", "tenant"],
      "edit inspection photos or condition tags"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = patchPhotoSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid photo update" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [photo] = await db
        .select()
        .from(inspectionPhotos)
        .where(eq(inspectionPhotos.id, id))
        .limit(1);

      if (!photo) {
        return { error: "Inspection photo not found", status: 404 as const };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, photo.plotId))
        .limit(1);
      if (!plot) {
        return { error: "Plot not found", status: 404 as const };
      }

      const scopeErr = assertPlotScope(
        actor,
        plot,
        "edit inspection photos for this plot"
      );
      if (scopeErr) return { response: scopeErr };

      const tenantErr = assertTenantScope(
        actor,
        photo.tenantId,
        "edit another tenant's inspection photos"
      );
      if (tenantErr) return { response: tenantErr };

      if (
        actor.role === "tenant" &&
        actor.tenantId &&
        actor.tenantId !== photo.tenantId
      ) {
        return {
          response: forbiddenResponse(
            "Forbidden: Tenants can only edit their own unit photos."
          ),
        };
      }

      const [parent] = await db
        .select()
        .from(houseInspections)
        .where(eq(houseInspections.id, photo.inspectionId))
        .limit(1);

      const phaseLocked =
        photo.isLocked ||
        (photo.phase === "move_in" && parent?.moveInLocked) ||
        (photo.phase === "move_out" && parent?.moveOutLocked);

      if (phaseLocked) {
        return {
          error:
            "This inspection photo is Signed & Locked (Immutable) and cannot be edited.",
          status: 403 as const,
        };
      }

      const [updated] = await db
        .update(inspectionPhotos)
        .set(parsed.data)
        .where(eq(inspectionPhotos.id, id))
        .returning();

      return { photo: updated, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ photo: result.photo });
  } catch (error) {
    console.error("[PATCH /api/inspections/photos/[id]] Error:", error);
    const msg =
      error instanceof Error ? error.message : "Failed to update photo";
    const status = msg.includes("Immutable") ? 403 : 500;
    return Response.json({ error: msg }, { status });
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
      ["admin", "caretaker"],
      "delete unlocked inspection photos"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const result = await withDatabaseReady(async () => {
      const [photo] = await db
        .select()
        .from(inspectionPhotos)
        .where(eq(inspectionPhotos.id, id))
        .limit(1);

      if (!photo) {
        return { error: "Inspection photo not found", status: 404 as const };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, photo.plotId))
        .limit(1);
      if (!plot) {
        return { error: "Plot not found", status: 404 as const };
      }

      const scopeErr = assertPlotScope(
        actor,
        plot,
        "delete inspection photos for this plot"
      );
      if (scopeErr) return { response: scopeErr };

      const tenantErr = assertTenantScope(
        actor,
        photo.tenantId,
        "delete another tenant's inspection photos"
      );
      if (tenantErr) return { response: tenantErr };

      const [parent] = await db
        .select()
        .from(houseInspections)
        .where(eq(houseInspections.id, photo.inspectionId))
        .limit(1);

      const phaseLocked =
        photo.isLocked ||
        (photo.phase === "move_in" && parent?.moveInLocked) ||
        (photo.phase === "move_out" && parent?.moveOutLocked);

      if (phaseLocked) {
        return {
          error:
            "This inspection photo is Signed & Locked (Immutable) and cannot be deleted.",
          status: 403 as const,
        };
      }

      const [deleted] = await db
        .delete(inspectionPhotos)
        .where(eq(inspectionPhotos.id, id))
        .returning();

      return { deleted, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ deleted: true, id: result.deleted.id });
  } catch (error) {
    console.error("[DELETE /api/inspections/photos/[id]] Error:", error);
    const msg =
      error instanceof Error ? error.message : "Failed to delete photo";
    const status = msg.includes("Immutable") ? 403 : 500;
    return Response.json({ error: msg }, { status });
  }
}
