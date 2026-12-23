import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { portalAccessLinks } from "@/db/schema";
import { forbiddenResponse, resolveActorContext, requireRoles } from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { sanitizePlainLine } from "@/lib/sanitize";
import { writeAuditLog } from "@/lib/audit";
import { phoneForStorage } from "@/lib/phone";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  isActive: z.boolean().optional(),
  recipientName: z.string().trim().max(120).optional(),
  recipientPhone: z.string().trim().max(30).optional(),
});

/** PATCH /api/admin/portal-links/[id] — re-activate or rename a link. */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const deniedRole = requireRoles(actor, ["admin"], "Only an agency admin can manage portal links.");
    if (deniedRole) return deniedRole;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot modify portal links.");
    }
    const deniedBilling = await requireWriteAccess(actor);
    if (deniedBilling) return deniedBilling;

    const { id } = await params;
    const body = await request.json().catch(() => null);
    const parsed = patchSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Nothing to update.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const [existing] = await db
      .select()
      .from(portalAccessLinks)
      .where(
        and(
          eq(portalAccessLinks.id, id),
          eq(portalAccessLinks.agencyId, actor.agencyId)
        )
      )
      .limit(1);

    if (!existing) {
      return Response.json(
        { error: "Portal link not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const now = new Date();
    const updates: Partial<typeof portalAccessLinks.$inferInsert> = {};
    if (typeof parsed.data.isActive === "boolean") {
      updates.isActive = parsed.data.isActive;
      updates.revokedAt = parsed.data.isActive ? "" : now.toISOString();
    }
    if (typeof parsed.data.recipientName === "string") {
      updates.recipientName = sanitizePlainLine(parsed.data.recipientName, 120);
    }
    if (typeof parsed.data.recipientPhone === "string") {
      updates.recipientPhone = phoneForStorage(
        sanitizePlainLine(parsed.data.recipientPhone, 30)
      );
    }

    if (Object.keys(updates).length === 0) {
      return Response.json(
        { error: "Nothing to update.", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const [updated] = await db
      .update(portalAccessLinks)
      .set(updates)
      .where(
        and(
          eq(portalAccessLinks.id, id),
          eq(portalAccessLinks.agencyId, actor.agencyId)
        )
      )
      .returning();

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "portal_link.update",
      entityType: "portal_access_link",
      entityId: id,
      summary:
        typeof parsed.data.isActive === "boolean"
          ? `Portal link ${parsed.data.isActive ? "re-activated" : "revoked"} for ${existing.recipientName}`
          : `Portal link details updated for ${existing.recipientName}`,
      before: {
        isActive: existing.isActive,
        recipientName: existing.recipientName,
        recipientPhone: existing.recipientPhone,
      },
      after: {
        isActive: updated.isActive,
        recipientName: updated.recipientName,
        recipientPhone: updated.recipientPhone,
      },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        link: {
          id: updated.id,
          isActive: updated.isActive && !updated.revokedAt,
          recipientName: updated.recipientName,
          recipientPhone: updated.recipientPhone,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

/** DELETE /api/admin/portal-links/[id] — permanent revoke (soft delete). */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const deniedRole = requireRoles(actor, ["admin"], "Only an agency admin can revoke portal links.");
    if (deniedRole) return deniedRole;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot revoke portal links.");
    }
    const deniedBilling = await requireWriteAccess(actor);
    if (deniedBilling) return deniedBilling;

    const { id } = await params;

    const [existing] = await db
      .select()
      .from(portalAccessLinks)
      .where(
        and(
          eq(portalAccessLinks.id, id),
          eq(portalAccessLinks.agencyId, actor.agencyId)
        )
      )
      .limit(1);

    if (!existing) {
      return Response.json(
        { error: "Portal link not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    await db
      .update(portalAccessLinks)
      .set({ isActive: false, revokedAt: new Date().toISOString(), token: "" })
      .where(
        and(
          eq(portalAccessLinks.id, id),
          eq(portalAccessLinks.agencyId, actor.agencyId)
        )
      );

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "portal_link.revoke",
      entityType: "portal_access_link",
      entityId: id,
      summary: `Portal link revoked for ${existing.recipientName} (${existing.role})`,
      before: { isActive: existing.isActive },
      after: { isActive: false },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      { ok: true, revoked: true },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
