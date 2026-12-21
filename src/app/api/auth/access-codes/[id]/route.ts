import { NextRequest } from "next/server";
import { db } from "@/db";
import { portalAccessCodes } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq } from "drizzle-orm";
import { revokeAccessCode } from "@/lib/access-codes";
import { forbiddenResponse, requireRoles, resolveActorContext } from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { normalizeRole, revokeSessionsForScope } from "@/lib/session";
import { recordAuthEvent } from "@/lib/auth-audit";
import { writeAuditLog } from "@/lib/audit";
import { clientIpFromRequest } from "@/lib/rate-limit";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(actor, ["admin"], "revoke portal access codes");
    if (denied) return denied;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot revoke portal access codes.");
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const [existing] = await withDatabaseReady(() =>
      db
        .select()
        .from(portalAccessCodes)
        .where(
          and(
            eq(portalAccessCodes.id, id),
            eq(portalAccessCodes.agencyId, actor.agencyId)
          )
        )
        .limit(1)
    );

    if (!existing) {
      return Response.json(
        { error: "Access code not found" },
        { status: 404 }
      );
    }

    if (normalizeRole(existing.role) === "admin") {
      return Response.json(
        {
          error:
            "Admin access codes are controlled by the ADMIN_ACCESS_CODE environment variable and cannot be revoked here.",
        },
        { status: 400 }
      );
    }

    const revoked = await withDatabaseReady(() =>
      revokeAccessCode(id, actor.agencyId)
    );
    if (!revoked) {
      return Response.json(
        { error: "Access code not found or already revoked" },
        { status: 404 }
      );
    }

    // Revoking a code also kills any live session issued from that scope, so a
    // leaked link stops working immediately rather than at session expiry.
    const killed = await withDatabaseReady(() =>
      revokeSessionsForScope(actor.agencyId, {
        role: normalizeRole(existing.role),
        landlordName: existing.landlordName || undefined,
        caretakerName: existing.caretakerName || undefined,
        tenantId: existing.tenantId || undefined,
      })
    );

    await recordAuthEvent({
      agencyId: actor.agencyId,
      role: existing.role,
      event: "code_revoked",
      actorName: actor.actorName,
      detail: `Revoked ${id}; ${killed} active session(s) terminated`,
      ip: clientIpFromRequest(request),
      userAgent: request.headers.get("user-agent") ?? "",
    });

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "access_code_revoked",
      entityType: "portal_access_code",
      entityId: id,
      summary: `Revoked a ${existing.role} portal code${
        existing.label ? ` ("${existing.label}")` : ""
      }; ${killed} live session(s) terminated.`,
      before: {
        role: existing.role,
        landlordName: existing.landlordName,
        caretakerName: existing.caretakerName,
        tenantId: existing.tenantId,
        revoked: false,
      },
      after: { revoked: true, sessionsTerminated: killed },
      ip: clientIpFromRequest(request),
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json({ ok: true, revokedSessions: killed });
  } catch (error) {
    console.error("[DELETE /api/auth/access-codes/[id]] Error:", error);
    return Response.json(
      { error: "Failed to revoke access code" },
      { status: 500 }
    );
  }
}
