import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { moveInServices } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { notFoundResponse } from "@/lib/rbac";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { internalError } from "@/lib/marketplace/admin-errors";
import { validateMoveInServiceInput } from "@/lib/marketplace/move-in-services";
import { isAllowedMutationOrigin, originDeniedResponse } from "@/lib/marketplace/security";

export const dynamic = "force-dynamic";

/** PATCH /api/marketplace/admin/move-in-services/[id] — edit/verify providers (platform admin, audited). */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    return await withDatabaseReady(async () => {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const { actor, denied } = await requireMarketplaceAdmin(request, body);
      if (denied) return denied;
      if (!isAllowedMutationOrigin(request)) return originDeniedResponse();

      const { id } = await context.params;
      const [existing] = await db.select().from(moveInServices).where(eq(moveInServices.id, id)).limit(1);
      if (!existing) return notFoundResponse("Move-in service not found");

      const validated = validateMoveInServiceInput({
        name: body?.name ?? existing.name,
        category: body?.category ?? existing.category,
        phone: body?.phone ?? existing.phone,
        areaCoverage: body?.areaCoverage ?? body?.area_coverage ?? existing.areaCoverage,
        pricingNote: body?.pricingNote ?? body?.pricing_note ?? existing.pricingNote,
        verified: body?.verified ?? existing.verified,
        active: body?.active ?? existing.active,
      });
      if (!validated.ok) {
        return Response.json(
          { error: validated.error, field: validated.field, code: "MOVE_IN_SERVICE_INVALID" },
          { status: 422, headers: { "Cache-Control": "no-store" } }
        );
      }

      const [updated] = await db
        .update(moveInServices)
        .set({ ...validated.value, updatedAt: new Date() })
        .where(eq(moveInServices.id, id))
        .returning();

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "move_in_service.update",
        entityType: "move_in_service",
        entityId: id,
        summary: `${existing.name} updated in move-in directory`,
        before: { name: existing.name, category: existing.category, verified: existing.verified, active: existing.active },
        after: { name: updated.name, category: updated.category, verified: updated.verified, active: updated.active },
        ip: request.headers.get("x-forwarded-for") ?? "",
        userAgent: request.headers.get("user-agent") ?? "",
      });

      return Response.json({ service: updated }, { headers: { "Cache-Control": "no-store" } });
    });
  } catch (error) {
    return internalError(error);
  }
}

/** DELETE /api/marketplace/admin/move-in-services/[id] — remove a provider (platform admin, audited). */
export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    return await withDatabaseReady(async () => {
      const { actor, denied } = await requireMarketplaceAdmin(request);
      if (denied) return denied;
      if (!isAllowedMutationOrigin(request)) return originDeniedResponse();

      const { id } = await context.params;
      const [existing] = await db.select().from(moveInServices).where(eq(moveInServices.id, id)).limit(1);
      if (!existing) return notFoundResponse("Move-in service not found");

      await db.delete(moveInServices).where(eq(moveInServices.id, id));

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "move_in_service.delete",
        entityType: "move_in_service",
        entityId: id,
        summary: `${existing.name} removed from move-in directory`,
        before: { name: existing.name, category: existing.category, verified: existing.verified, active: existing.active },
        ip: request.headers.get("x-forwarded-for") ?? "",
        userAgent: request.headers.get("user-agent") ?? "",
      });

      return Response.json({ ok: true, id }, { headers: { "Cache-Control": "no-store" } });
    });
  } catch (error) {
    return internalError(error);
  }
}
