import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { payerAliases } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { listPayerAliases } from "@/lib/payer-aliases";
import {
  forbiddenResponse,
  getAccessiblePlotIds,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

/** Remembered third-party payers. */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "view remembered payers");
    if (denied) return denied;
    return Response.json(
      { aliases: await listPayerAliases(actor.agencyId, await getAccessiblePlotIds(actor)) },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

export async function DELETE(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied =
      requireRoles(actor, ["admin"], "remove remembered payers") ??
      (await requireWriteAccess(actor));
    if (denied) return denied;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: only office staff can remove remembered payers.");
    }
    const id = request.nextUrl.searchParams.get("id") ?? "";
    const [removed] = await db
      .delete(payerAliases)
      .where(and(eq(payerAliases.id, id), eq(payerAliases.agencyId, actor.agencyId)))
      .returning();
    if (!removed) return Response.json({ error: "Payer not found" }, { status: 404 });
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "payer_alias.removed",
      entityType: "payer_alias",
      entityId: removed.id,
      summary: `Stopped matching ${removed.payerLabel || removed.payerPhoneOrName} automatically`,
      before: { payer: removed.payerPhoneOrName, tenantId: removed.unitId },
    });
    return Response.json({ ok: true });
  });
}
