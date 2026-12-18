import { NextRequest } from "next/server";
import { db } from "@/db";
import { payments } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { eq } from "drizzle-orm";
import {
  assertSameAgency,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";

export const dynamic = "force-dynamic";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const actor = await withDatabaseReady(() => resolveActorContext(request));

    const denied = requireRoles(actor, ["admin"], "delete payment records");
    if (denied) return denied;

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(payments)
        .where(eq(payments.id, id))
        .limit(1);
      if (!existing) return { error: "Payment not found", status: 404 as const };

      const agErr = assertSameAgency(actor, existing.agencyId, "payment");
      if (agErr) return { response: agErr };

      const [row] = await db
        .delete(payments)
        .where(eq(payments.id, id))
        .returning();
      return { deleted: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ deleted: true, id: result.deleted.id });
  } catch (error) {
    console.error("[DELETE /api/payments/[id]] Error:", error);
    return Response.json(
      { error: "Failed to delete payment" },
      { status: 500 }
    );
  }
}
