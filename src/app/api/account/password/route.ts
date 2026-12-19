import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { agencies, agencyUsers, authSessions } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { hashPassword, verifyPassword } from "@/lib/agency-auth";
import { writeAuditLog } from "@/lib/audit";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { validateStaffPassword } from "@/lib/staff";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Enter your current password").max(200),
  newPassword: z.string().min(1, "Enter a new password").max(200),
});

/**
 * POST /api/account/password — a signed-in staff member (or a legacy agency
 * owner) replaces their own password.
 *
 * The current password is always verified first, so a stolen cookie alone can
 * never rotate the credentials. Changing the password clears
 * `must_change_password` on the staff row and retires every *other* live
 * session for that login — the session that performed the change keeps working
 * so the member is not bounced out mid-flow.
 */
export async function POST(request: NextRequest) {
  try {
    const ip = clientIpFromRequest(request);
    const body = await request.json().catch(() => null);
    const actor = await withDatabaseReady(() => resolveActorContext(request, body));

    const roleErr = requireRoles(actor, ["admin"], "change your password");
    if (roleErr) return roleErr;

    const limit = checkRateLimit({
      key: "password-change",
      identity: `${ip}:${actor.sessionId || actor.agencyId}`,
      limit: 8,
      windowMs: 10 * 60 * 1000,
    });
    if (!limit.ok) {
      return rateLimitResponse(limit.retryAfterMs);
    }

    const parsed = changePasswordSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid password change request",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const policyError = validateStaffPassword(parsed.data.newPassword);
    if (policyError) {
      return Response.json(
        { error: policyError, code: "WEAK_PASSWORD" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (parsed.data.newPassword === parsed.data.currentPassword) {
      return Response.json(
        {
          error: "Choose a password you have not used before.",
          code: "PASSWORD_UNCHANGED",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const result = await withDatabaseReady(async () => {
      // ---- Staff login (`agency_users`) -----------------------------------
      if (actor.userId) {
        const [staff] = await db
          .select()
          .from(agencyUsers)
          .where(
            and(eq(agencyUsers.id, actor.userId), eq(agencyUsers.agencyId, actor.agencyId))
          )
          .limit(1);

        if (!staff) {
          return { error: "This staff account no longer exists.", status: 404 as const };
        }
        if (staff.status !== "active") {
          return {
            error: "This staff account is suspended. Ask the agency owner to reactivate it.",
            status: 403 as const,
          };
        }
        if (!verifyPassword(parsed.data.currentPassword, staff.passwordHash)) {
          return { error: "Your current password is incorrect.", status: 400 as const };
        }

        await db
          .update(agencyUsers)
          .set({
            passwordHash: hashPassword(parsed.data.newPassword),
            mustChangePassword: false,
            updatedAt: new Date(),
          })
          .where(eq(agencyUsers.id, staff.id));

        await writeAuditLog({
          agencyId: actor.agencyId,
          actor,
          action: "staff.password_changed",
          entityType: "agency_user",
          entityId: staff.id,
          summary: `${staff.fullName} changed their own password.`,
          after: { mustChangePassword: false },
        });

        return {
          ok: true as const,
          label: staff.fullName,
          kind: "staff" as const,
        };
      }

      // ---- Legacy agency owner (agency email + password) -------------------
      const [agency] = await db
        .select({
          id: agencies.id,
          name: agencies.name,
          passwordHash: agencies.passwordHash,
          ownerName: agencies.ownerName,
        })
        .from(agencies)
        .where(eq(agencies.id, actor.agencyId))
        .limit(1);

      if (!agency) {
        return { error: "Workspace not found.", status: 404 as const };
      }
      if (!agency.passwordHash) {
        return {
          error:
            "This workspace signs in with an access code, not a password. Ask the agency owner to create a staff login from Office Team.",
          status: 409 as const,
          code: "PASSWORD_NOT_SET",
        };
      }
      if (!verifyPassword(parsed.data.currentPassword, agency.passwordHash)) {
        return { error: "Your current password is incorrect.", status: 400 as const };
      }

      await db
        .update(agencies)
        .set({ passwordHash: hashPassword(parsed.data.newPassword), updatedAt: new Date() })
        .where(eq(agencies.id, agency.id));

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "agency.password_changed",
        entityType: "agency",
        entityId: agency.id,
        summary: `${agency.ownerName || agency.name} changed the workspace owner password.`,
      });

      return { ok: true as const, label: agency.ownerName || agency.name, kind: "agency" as const };
    });

    if ("error" in result && result.error) {
      return Response.json(
        {
          error: result.error,
          code: "code" in result && result.code ? result.code : "PASSWORD_CHANGE_FAILED",
        },
        { status: result.status ?? 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Retire every other live session for this login; keep the current one.
    let revoked = 0;
    if (actor.userId) {
      const rows = await db
        .update(authSessions)
        .set({ revokedAt: sql`NOW()::text` })
        .where(
          and(
            eq(authSessions.agencyId, actor.agencyId),
            eq(authSessions.userId, actor.userId),
            eq(authSessions.revokedAt, ""),
            actor.sessionId ? ne(authSessions.id, actor.sessionId) : sql`TRUE`
          )
        )
        .returning({ id: authSessions.id })
        .catch(() => [] as { id: string }[]);
      revoked = rows.length;
    }

    return Response.json(
      {
        ok: true,
        message: "Password updated. Use the new password the next time you sign in.",
        otherSessionsSignedOut: revoked,
        redirectTo: "/dashboard",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[POST /api/account/password] Error:", error);
    return Response.json(
      { error: "Failed to change the password", code: "INTERNAL_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
