import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents, propertyListings } from "@/db/schema";
import { notFoundResponse } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/audit";
import { sanitizePlainLine } from "@/lib/sanitize";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { PRIMARY_AGENT_ID } from "@/lib/marketplace/constants";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.enum(["verify", "suspend", "reset_pending"]),
  note: z.string().trim().max(300).optional().default(""),
  /** On verify: also push the agent's pending listings live. */
  publishPending: z.boolean().optional().default(true),
});

/**
 * PATCH /api/marketplace/admin/agents/[id] — approve / suspend an agent.
 *
 * Suspending hides every live listing of that agent immediately (back to
 * `pending`), so a suspended scout can never keep advertising.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const { actor, denied } = await requireMarketplaceAdmin(request, body);
    if (denied) return denied;
    const parsed = schema.safeParse(body);
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid action" }, { status: 400 });

    const { id } = await context.params;
    const [agent] = await db.select().from(marketplaceAgents).where(eq(marketplaceAgents.id, id)).limit(1);
    if (!agent) return notFoundResponse("Agent not found");
    if (agent.id === PRIMARY_AGENT_ID && parsed.data.action !== "verify") {
      return Response.json({ error: "The Ambua Nest Realty primary agency profile cannot be suspended." }, { status: 400 });
    }

    const note = sanitizePlainLine(parsed.data.note, 300);
    const by = actor.actorName || "Ambua Nest Realty";
    const now = new Date();
    const status = parsed.data.action === "verify" ? "verified" : parsed.data.action === "suspend" ? "suspended" : "pending";

    const [updated] = await db
      .update(marketplaceAgents)
      .set({
        verificationStatus: status,
        verificationNote: note,
        verifiedBy: status === "verified" ? by : "",
        verifiedAt: status === "verified" ? now : null,
        updatedAt: now,
      })
      .where(eq(marketplaceAgents.id, id))
      .returning();

    let listingsAffected = 0;
    if (status === "verified" && parsed.data.publishPending) {
      const rows = await db
        .update(propertyListings)
        .set({ moderationStatus: "live", moderationNote: "", updatedAt: now })
        .where(and(eq(propertyListings.agentId, id), eq(propertyListings.moderationStatus, "pending")))
        .returning({ id: propertyListings.id });
      listingsAffected = rows.length;
    } else if (status !== "verified") {
      const rows = await db
        .update(propertyListings)
        .set({ moderationStatus: "pending", moderationNote: `Agent ${status}${note ? `: ${note}` : ""}`, updatedAt: now })
        .where(and(eq(propertyListings.agentId, id), eq(propertyListings.moderationStatus, "live")))
        .returning({ id: propertyListings.id });
      listingsAffected = rows.length;
    }

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: `marketplace.agent.${parsed.data.action}`,
      entityType: "marketplace_agent",
      entityId: id,
      summary: `${agent.fullName} (${agent.phone}) → ${status}; ${listingsAffected} listing(s) ${status === "verified" ? "published" : "hidden"}`,
      before: { verificationStatus: agent.verificationStatus },
      after: { verificationStatus: status, note },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });
    return Response.json({ agent: updated, listingsAffected });
  });
}
