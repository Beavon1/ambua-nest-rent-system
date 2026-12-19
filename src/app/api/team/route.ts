import { NextRequest } from "next/server";
import crypto from "crypto";
import { z } from "zod";
import { db } from "@/db";
import { agencies, agencyUsers } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, asc, eq, sql } from "drizzle-orm";
import { writeAuditLog } from "@/lib/audit";
import { hashPassword, isValidEmail, normalizeEmail } from "@/lib/agency-auth";
import {
  requireActorScope,
  requireRoles,
  resolveActorContext,
  forbiddenResponse,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import {
  STAFF_ROLES,
  STAFF_ROLE_LABELS,
  isStaffRole,
  normalizeStaffRole,
  staffCan,
  validateStaffPassword,
  type StaffRole,
} from "@/lib/staff";
import type { AgencyStaffItem } from "@/lib/types";

export const dynamic = "force-dynamic";

const createStaffSchema = z.object({
  fullName: z.string().trim().min(2, "Enter the staff member's full name").max(160),
  email: z.string().trim().max(150).optional().default(""),
  phone: z.string().trim().max(40).optional().default(""),
  role: z.enum(["agency_owner", "office_manager", "field_agent"]),
  password: z.string().max(200),
  /**
   * TRUE (default) issues a temporary password: the staff member must replace
   * it at /settings/account before doing anything else. The CEO can opt out for
   * hand-delivered credentials.
   */
  mustChangePassword: z.boolean().optional().default(true),
});

function toStaffItem(
  row: typeof agencyUsers.$inferSelect,
  selfUserId: string
): AgencyStaffItem {
  const role = normalizeStaffRole(row.role);
  return {
    id: row.id,
    agencyId: row.agencyId,
    email: row.email,
    fullName: row.fullName,
    phone: row.phone || "",
    role,
    roleLabel: STAFF_ROLE_LABELS[role],
    status: row.status === "suspended" ? "suspended" : "active",
    mustChangePassword: Boolean(row.mustChangePassword),
    createdByName: row.createdByName || "",
    createdAt: row.createdAt.toISOString(),
    lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : "",
    isSelf: Boolean(selfUserId) && row.id === selfUserId,
  };
}

/**
 * GET /api/team — the agency's office staff directory.
 *
 * The CEO and office managers may read the roster; field agents only ever see
 * themselves (the workspace payload applies the same rule).
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "view the office team");
    if (roleErr) return roleErr;

    const rows = await withDatabaseReady(() =>
      db
        .select()
        .from(agencyUsers)
        .where(eq(agencyUsers.agencyId, actor.agencyId))
        .orderBy(asc(agencyUsers.fullName))
    );

    const isFieldAgent = normalizeStaffRole(actor.staffRole) === "field_agent";
    const visible = isFieldAgent
      ? rows.filter((row) => row.id === actor.userId)
      : rows;

    return Response.json(
      {
        staff: visible.map((row) => toStaffItem(row, actor.userId)),
        roles: STAFF_ROLES,
        roleLabels: STAFF_ROLE_LABELS,
        canManageTeam: staffCan(actor, "manage_team"),
        actorRole: normalizeStaffRole(actor.staffRole),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/team] Error:", error);
    return Response.json({ error: "Failed to load the team" }, { status: 500 });
  }
}

/**
 * POST /api/team — the CEO creates a staff login inside their own agency.
 * Cross-agency creation is impossible: `agency_id` always comes from the
 * session, never from the body.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await withDatabaseReady(() => resolveActorContext(request, body));
    const roleErr = requireRoles(actor, ["admin"], "create staff logins");
    if (roleErr) return roleErr;

    if (!staffCan(actor, "manage_team")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner (CEO) can create staff logins."
      );
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = createStaffSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid staff details",
          code: "INVALID_INPUT",
        },
        { status: 400 }
      );
    }

    const email = normalizeEmail(parsed.data.email);
    if (!isValidEmail(email)) {
      return Response.json(
        { error: "Enter a valid email address for the staff login.", code: "INVALID_EMAIL" },
        { status: 400 }
      );
    }

    const passwordError = validateStaffPassword(parsed.data.password);
    if (passwordError) {
      return Response.json({ error: passwordError, code: "WEAK_PASSWORD" }, { status: 400 });
    }

    const staffRole: StaffRole = isStaffRole(parsed.data.role)
      ? parsed.data.role
      : "field_agent";

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select({ id: agencyUsers.id, agencyId: agencyUsers.agencyId })
        .from(agencyUsers)
        .where(sql`lower(${agencyUsers.email}) = ${email}`)
        .limit(1);

      if (existing) {
        return {
          error:
            existing.agencyId === actor.agencyId
              ? "That email already has a login in your team."
              : "That email is already registered on the platform. Use a different email.",
          status: 409 as const,
        };
      }

      const [agency] = await db
        .select({ slug: agencies.slug, name: agencies.name })
        .from(agencies)
        .where(eq(agencies.id, actor.agencyId))
        .limit(1);

      if (!agency) {
        return { error: "Workspace not found", status: 404 as const };
      }

      const now = new Date();
      const [created] = await db
        .insert(agencyUsers)
        .values({
          id: `usr-${crypto.randomUUID().slice(0, 12)}`,
          agencyId: actor.agencyId,
          email,
          fullName: parsed.data.fullName,
          phone: parsed.data.phone,
          role: staffRole,
          passwordHash: hashPassword(parsed.data.password),
          status: "active",
          mustChangePassword: parsed.data.mustChangePassword,
          createdByUserId: actor.userId || "",
          createdByName: actor.actorName || "Agency owner",
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "staff.created",
        entityType: "agency_user",
        entityId: created.id,
        summary: `${actor.actorName || "Agency owner"} created a ${STAFF_ROLE_LABELS[staffRole]} login for ${created.fullName} (${created.email}).`,
        after: {
          role: staffRole,
          email: created.email,
          status: "active",
          mustChangePassword: parsed.data.mustChangePassword,
        },
      });

      return { staff: toStaffItem(created, actor.userId) };
    });

    if ("error" in result && result.error) {
      return Response.json(
        { error: result.error, code: "TEAM_CONFLICT" },
        { status: result.status ?? 400 }
      );
    }

    return Response.json(result, { status: 201 });
  } catch (error) {
    console.error("[POST /api/team] Error:", error);
    return Response.json({ error: "Failed to create the staff login" }, { status: 500 });
  }
}

/** Shared lookup used by the [id] route so both routes resolve one record once. */
export async function loadAgencyUser(agencyId: string, userId: string) {
  const [row] = await db
    .select()
    .from(agencyUsers)
    .where(and(eq(agencyUsers.agencyId, agencyId), eq(agencyUsers.id, userId)))
    .limit(1);
  return row ?? null;
}
