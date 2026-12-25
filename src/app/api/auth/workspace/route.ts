import { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { eq } from "drizzle-orm";
import {
  createSession,
  readSessionTokenFromRequest,
  revokeSessionByToken,
  withSessionCookie,
} from "@/lib/session";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { recordAuthEvent } from "@/lib/auth-audit";
import { clientIpFromRequest } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const switchSchema = z.object({
  agencyId: z.string().trim().min(1, "Choose a workspace").max(120),
});

/**
 * Re-issues the current admin session against another workspace.
 *
 * Only admin sessions may switch. Landlord / caretaker / tenant sessions are
 * permanently pinned to the workspace their access code was minted in, so a
 * portal user can never hop tenants by changing a request field.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body as Record<string, unknown> | null)
    );
    const denied = requireRoles(actor, ["admin"], "switch agency workspaces");
    if (denied) return denied;

    /**
     * STAFF PIN: a staff login (`agency_users`) belongs to exactly one agency.
     * Switching workspaces would re-mint the session without its staff role,
     * silently promoting a field agent to full owner of another agency — so
     * staff sessions are pinned instead.
     */
    if (actor.userId || actor.staffRole) {
      return Response.json(
        {
          error: "Staff logins are pinned to their own agency workspace.",
          code: "WORKSPACE_SCOPE",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const parsed = switchSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid workspace" },
        { status: 400 }
      );
    }

    const [target] = await withDatabaseReady(() =>
      db
        .select({ id: agencies.id, name: agencies.name })
        .from(agencies)
        .where(eq(agencies.id, parsed.data.agencyId))
        .limit(1)
    );

    if (!target) {
      return Response.json({ error: "Workspace not found" }, { status: 404 });
    }

    /**
     * TRIAL ISOLATION: a subscribing agency may only ever re-issue a session
     * for its own workspace. Cross-workspace switching is a platform-owner
     * capability only (Ambua Nest Realty's own account).
     */
    if (target.id !== actor.agencyId) {
      const [ownAgency] = await withDatabaseReady(() =>
        db
          .select({ isPlatformOwner: agencies.isPlatformOwner, isPrimary: agencies.isPrimary })
          .from(agencies)
          .where(eq(agencies.id, actor.agencyId))
          .limit(1)
      );
      const isPlatformOwner = Boolean(ownAgency?.isPlatformOwner || ownAgency?.isPrimary);
      if (!isPlatformOwner) {
        return Response.json(
          {
            error: "You can only open your own agency workspace.",
            code: "WORKSPACE_SCOPE",
          },
          { status: 403, headers: { "Cache-Control": "no-store" } }
        );
      }
    }

    const previousToken = readSessionTokenFromRequest(request);

    const { token, refreshToken, refreshExpiresAt, session } = await withDatabaseReady(() =>
      createSession(
        {
          role: "admin",
          agencyId: target.id,
          actorName: actor.actorName || "Agency Admin",
          userId: actor.userId,
          staffRole: actor.staffRole,
        },
        {
          ip: clientIpFromRequest(request),
          userAgent: request.headers.get("user-agent") ?? "",
        }
      )
    );

    // Retire the previous admin session so a workspace switch cannot leave a
    // second live admin cookie behind.
    if (previousToken) {
      await withDatabaseReady(() => revokeSessionByToken(previousToken)).catch(
        () => undefined
      );
    }

    await recordAuthEvent({
      agencyId: target.id,
      role: "admin",
      event: "workspace_switched",
      actorName: session.actorName,
      detail: `Active workspace set to ${target.name}`,
      ip: clientIpFromRequest(request),
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return withSessionCookie(
      Response.json(
        {
          ok: true,
          agencyId: target.id,
          agencyName: target.name,
          expiresAt: session.expiresAt.toISOString(),
        },
        { headers: { "Cache-Control": "no-store" } }
      ),
      token,
      session.expiresAt,
      refreshToken,
      refreshExpiresAt,
      session.role
    );
  } catch (error) {
    console.error("[POST /api/auth/workspace] Error:", error);
    return Response.json(
      { error: "Failed to switch workspace" },
      { status: 500 }
    );
  }
}
