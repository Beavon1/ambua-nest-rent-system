import { NextRequest } from "next/server";
import { db } from "@/db";
import { tenantMessages } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { eq } from "drizzle-orm";
import {
  assertSameAgency,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(actor, ["admin"], "delete message logs");
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(tenantMessages)
        .where(eq(tenantMessages.id, id))
        .limit(1);
      if (!existing) return { error: "Message not found", status: 404 as const };
      const agErr = assertSameAgency(actor, existing.agencyId, "message");
      if (agErr) return { response: agErr };

      const [row] = await db
        .delete(tenantMessages)
        .where(eq(tenantMessages.id, id))
        .returning();
      return { deleted: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json({ deleted: true, id: result.deleted.id });
  } catch (error) {
    console.error("[DELETE /api/messages/[id]] Error:", error);
    return Response.json({ error: "Failed to delete message" }, { status: 500 });
  }
}
