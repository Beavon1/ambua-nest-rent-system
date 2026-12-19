import { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { agencyUsers, authSessions } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq, ne, sql } from "drizzle-orm";
import { writeAuditLog } from "@/lib/audit";
import { hashPassword } from "@/lib/agency-auth";
import {
  forbiddenResponse,
  notFoundResponse,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import {
  STAFF_ROLE_LABELS,
  isStaffRole,
  normalizeStaffRole,
  staffCan,
  validateStaffPassword,
  type StaffRole,
} from "@/lib/staff";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  status: z.enum(["active", "suspended"]).optional(),
  role: z.enum(["agency_owner", "office_manager", "field_agent"]).optional(),
  fullName: z.string().trim().min(2).max(160).optional(),
  phone: z.string().trim().max(40).optional(),
  password: z.string().max(200).optional(),
  /** Explicit action keeps the audit trail readable. */
  action: z.enum(["suspend", "reactivate", "reset_password"]).optional(),
});

async function revokeUserSessions(agencyId: string, userId: string): Promise<number> {
  const rows = await db
    .update(authSessions)
    .set({ revokedAt: sql`NOW()::text` })
    .where(
      and(
        eq(authSessions.agencyId, agencyId),
        eq(authSessions.userId, userId),
        eq(authSessions.revokedAt, "")
      )
    )
    .returning({ id: authSessions.id });
  return rows.length;
}

async function countOtherActiveOwners(
  agencyId: string,
  excludeUserId: string
): Promise<number> {
  const rows = await db
    .select({ id: agencyUsers.id })
    .from(agencyUsers)
    .where(
      and(
        eq(agencyUsers.agencyId, agencyId),
        eq(agencyUsers.role, "agency_owner"),
        eq(agencyUsers.status, "active"),
        ne(agencyUsers.id, excludeUserId)
      )
    );
  return rows.length;
}

/**
 * PATCH /api/team/[id] — one-click suspend / reactivate, role change, name,
 * phone or password reset. CEO only, always inside the CEO's own agency.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const actor = await withDatabaseReady(() => resolveActorContext(request, body));
    const roleErr = requireRoles(actor, ["admin"], "manage the office team");
    if (roleErr) return roleErr;

    if (!staffCan(actor, "manage_team")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner (CEO) can change staff accounts."
      );
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = patchSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid staff update" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [target] = await db
        .select()
        .from(agencyUsers)
        .where(
          and(eq(agencyUsers.agencyId, actor.agencyId), eq(agencyUsers.id, id))
        )
        .limit(1);

      if (!target) return { notFound: true as const };

      const nextStatus =
        parsed.data.action === "suspend"
          ? "suspended"
          : parsed.data.action === "reactivate"
          ? "active"
          : parsed.data.status ?? (target.status === "suspended" ? "suspended" : "active");

      const nextRole: StaffRole = isStaffRole(parsed.data.role)
        ? parsed.data.role
        : normalizeStaffRole(target.role);

      // The last active CEO can never be suspended or demoted — that would lock
      // the agency out of its own approval queue.
      const losesOwnership =
        (target.role === "agency_owner" && target.status === "active") &&
        (nextStatus !== "active" || nextRole !== "agency_owner");
      if (losesOwnership) {
        const others = await countOtherActiveOwners(actor.agencyId, target.id);
        if (others === 0) {
          return {
            error:
              "This is the only active agency owner. Promote another staff member to Agency Owner (CEO) first.",
            status: 409 as const,
          };
        }
      }

      if (parsed.data.password) {
        const passwordError = validateStaffPassword(parsed.data.password);
        if (passwordError) {
          return { error: passwordError, status: 400 as const };
        }
      }

      const [updated] = await db
        .update(agencyUsers)
        .set({
          status: nextStatus,
          role: nextRole,
          fullName: parsed.data.fullName ?? target.fullName,
          phone: parsed.data.phone ?? target.phone,
          ...(parsed.data.password
            ? {
                passwordHash: hashPassword(parsed.data.password),
                // A CEO-issued password is always temporary: the staff member
                // replaces it at /settings/account after signing in.
                mustChangePassword: true,
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(
          and(eq(agencyUsers.agencyId, actor.agencyId), eq(agencyUsers.id, target.id))
        )
        .returning();

      let revoked = 0;
      if (nextStatus !== "active" || parsed.data.password || nextRole !== target.role) {
        revoked = await revokeUserSessions(actor.agencyId, target.id);
      }

      const action =
        parsed.data.action ??
        (nextStatus !== target.status
          ? nextStatus === "suspended"
            ? "suspend"
            : "reactivate"
          : nextRole !== target.role
          ? "role_change"
          : "update");

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: `staff.${action}`,
        entityType: "agency_user",
        entityId: target.id,
        summary: `${actor.actorName || "Agency owner"} ${
          action === "suspend"
            ? "suspended"
            : action === "reactivate"
            ? "reactivated"
            : action === "reset_password"
            ? "reset the password for"
            : "updated"
        } ${target.fullName} (${STAFF_ROLE_LABELS[nextRole]}).`,
        before: {
          status: target.status,
          role: target.role,
        },
        after: {
          status: nextStatus,
          role: nextRole,
          sessionsRevoked: revoked,
        },
      });

      return { staff: updated, sessionsRevoked: revoked };
    });

    if ("notFound" in result) {
      return notFoundResponse("Staff member not found in this agency.");
    }
    if ("error" in result && result.error) {
      return Response.json(
        { error: result.error, code: "TEAM_UPDATE_BLOCKED" },
        { status: result.status ?? 400 }
      );
    }

    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[PATCH /api/team/[id]] Error:", error);
    return Response.json({ error: "Failed to update the staff account" }, { status: 500 });
  }
}

/**
 * DELETE /api/team/[id] — deactivate (soft) instead of deleting, so the audit
 * trail keeps naming the person who created or approved records.
 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const roleErr = requireRoles(actor, ["admin"], "manage the office team");
    if (roleErr) return roleErr;

    if (!staffCan(actor, "manage_team")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner (CEO) can deactivate staff accounts."
      );
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const result = await withDatabaseReady(async () => {
      const [target] = await db
        .select()
        .from(agencyUsers)
        .where(and(eq(agencyUsers.agencyId, actor.agencyId), eq(agencyUsers.id, id)))
        .limit(1);

      if (!target) return { notFound: true as const };

      if (target.role === "agency_owner" && target.status === "active") {
        const others = await countOtherActiveOwners(actor.agencyId, target.id);
        if (others === 0) {
          return {
            error:
              "This is the only active agency owner and cannot be deactivated.",
            status: 409 as const,
          };
        }
      }

      await db
        .update(agencyUsers)
        .set({ status: "suspended", updatedAt: new Date() })
        .where(and(eq(agencyUsers.agencyId, actor.agencyId), eq(agencyUsers.id, target.id)));

      const revoked = await revokeUserSessions(actor.agencyId, target.id);

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "staff.deactivated",
        entityType: "agency_user",
        entityId: target.id,
        summary: `${actor.actorName || "Agency owner"} deactivated ${target.fullName}'s login.`,
        after: { status: "suspended", sessionsRevoked: revoked },
      });

      return { ok: true, sessionsRevoked: revoked };
    });

    if ("notFound" in result) {
      return notFoundResponse("Staff member not found in this agency.");
    }
    if ("error" in result && result.error) {
      return Response.json({ error: result.error }, { status: result.status ?? 400 });
    }

    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[DELETE /api/team/[id]] Error:", error);
    return Response.json({ error: "Failed to deactivate the staff account" }, { status: 500 });
  }
}
