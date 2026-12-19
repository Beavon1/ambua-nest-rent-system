import { NextRequest } from "next/server";
import { db } from "@/db";
import { bankMessages } from "@/db/schema";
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
    const denied = requireRoles(actor, ["admin"], "delete bank message logs");
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(bankMessages)
        .where(eq(bankMessages.id, id))
        .limit(1);
      if (!existing) {
        return { error: "Bank message not found", status: 404 as const };
      }

      const agErr = assertSameAgency(actor, existing.agencyId, "bank message");
      if (agErr) return { response: agErr };

      const [row] = await db
        .delete(bankMessages)
        .where(eq(bankMessages.id, id))
        .returning();
      return { deleted: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json({ deleted: true, id: result.deleted.id });
  } catch (error) {
    console.error("[DELETE /api/bank-messages/[id]] Error:", error);
    return Response.json(
      { error: "Failed to delete bank message" },
      { status: 500 }
    );
  }
}
