import { NextRequest } from "next/server";
import { db } from "@/db";
import { systemNotifications } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const markReadSchema = z.object({
  id: z.string().trim().optional(),
  agencyId: z.string().trim().optional(),
  recipientRole: z
    .enum(["agent", "caretaker", "landlord", "tenant"])
    .optional(),
  markAll: z.boolean().optional().default(false),
});

export async function GET(request: NextRequest) {
  try {
    const requestedRole = request.nextUrl.searchParams.get("role");

    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const rows = await withDatabaseReady(async () => {
      const effectiveRole =
        actor.role === "admin"
          ? requestedRole || "agent"
          : actor.role;

      return db
        .select()
        .from(systemNotifications)
        .where(
          and(
            eq(systemNotifications.agencyId, actor.agencyId),
            eq(systemNotifications.recipientRole, effectiveRole)
          )
        )
        .orderBy(desc(systemNotifications.createdAt))
        .limit(60);
    });

    return Response.json({ notifications: rows });
  } catch (error) {
    console.error("[GET /api/notifications] Error:", error);
    return Response.json(
      { error: "Failed to load notifications" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const parsed = markReadSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "Invalid request" }, { status: 400 });
    }

    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    await withDatabaseReady(async () => {
      const effectiveRole =
        actor.role === "admin"
          ? parsed.data.recipientRole || "agent"
          : actor.role;

      if (parsed.data.id) {
        const whereCond =
          actor.role === "admin"
            ? and(
                eq(systemNotifications.id, parsed.data.id),
                eq(systemNotifications.agencyId, actor.agencyId)
              )
            : and(
                eq(systemNotifications.id, parsed.data.id),
                eq(systemNotifications.agencyId, actor.agencyId),
                eq(systemNotifications.recipientRole, effectiveRole)
              );
        await db
          .update(systemNotifications)
          .set({ isRead: true })
          .where(whereCond);
      } else if (parsed.data.markAll) {
        await db
          .update(systemNotifications)
          .set({ isRead: true })
          .where(
            and(
              eq(systemNotifications.agencyId, actor.agencyId),
              eq(systemNotifications.recipientRole, effectiveRole)
            )
          );
      }
    });

    return Response.json({ ok: true });
  } catch (error) {
    console.error("[PATCH /api/notifications] Error:", error);
    return Response.json(
      { error: "Failed to update notification" },
      { status: 500 }
    );
  }
}
