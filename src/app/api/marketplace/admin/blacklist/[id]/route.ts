import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { clientBlacklist } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { internalError } from "@/lib/marketplace/admin-errors";
import { findBlacklistFlag } from "@/lib/marketplace/trust-server";
import { nextBlacklistStatus } from "@/lib/marketplace/trust";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  /**
   * activate → ACTIVE (hard block), dispute → DISPUTED (amber, contested),
   * clear → CLEARED (final, removes the warning).
   */
  action: z.enum(["activate", "dispute", "clear"]),
  note: z.string().trim().max(500).optional().default(""),
});

/**
 * PATCH /api/marketplace/admin/blacklist/[id] — the only way a flag changes
 * tier. Only the platform owner (`requireMarketplaceAdmin`) can call it.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    return await withDatabaseReady(async () => {
      const { actor, denied } = await requireMarketplaceAdmin(request);
      if (denied) return denied;
      const { id } = await context.params;
      const parsed = patchSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) {
        return Response.json({ error: "Choose activate, dispute or clear.", code: "VALIDATION" }, { status: 422 });
      }
      const flag = await findBlacklistFlag(id);
      if (!flag) return Response.json({ error: "Flag not found.", code: "NOT_FOUND" }, { status: 404 });

      const transition = nextBlacklistStatus(flag.status, parsed.data.action);
      if (!transition.ok) {
        return Response.json({ error: transition.error, code: "INVALID_TRANSITION", status: flag.status }, { status: 409 });
      }
      const now = new Date();
      const [updated] = await db
        .update(clientBlacklist)
        .set({
          status: transition.status,
          // Active and cleared are decisions; disputed stays open for resolution.
          resolvedAt: transition.status === "DISPUTED" ? null : now,
          notes: parsed.data.note
            ? [flag.notes, `[admin ${now.toISOString().slice(0, 10)}] ${parsed.data.note}`].filter(Boolean).join("\n")
            : flag.notes,
        })
        .where(eq(clientBlacklist.id, id))
        .returning();

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: `marketplace.client_flag.${parsed.data.action}`,
        entityType: "client_blacklist",
        entityId: id,
        summary: `Client flag ${id}: ${flag.status} → ${transition.status}`,
        before: { status: flag.status },
        after: { status: updated.status, resolvedAt: updated.resolvedAt },
        ip: request.headers.get("x-forwarded-for") ?? "",
        userAgent: request.headers.get("user-agent") ?? "",
      });
      return Response.json({ flag: { id: updated.id, status: updated.status, resolvedAt: updated.resolvedAt } });
    });
  } catch (error) {
    return internalError(error);
  }
}
