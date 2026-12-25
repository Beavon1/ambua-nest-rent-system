import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents, propertyListings } from "@/db/schema";
import { notFoundResponse } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/audit";
import { sanitizePlainLine } from "@/lib/sanitize";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.enum(["approve", "reject", "archive", "mark_taken", "mark_available", "confirm"]),
  note: z.string().trim().max(300).optional().default(""),
});

/** PATCH /api/marketplace/admin/listings/[id] — moderate any listing. */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const { actor, denied } = await requireMarketplaceAdmin(request, body);
    if (denied) return denied;
    const parsed = schema.safeParse(body);
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid action" }, { status: 400 });

    const { id } = await context.params;
    const [row] = await db
      .select({ listing: propertyListings, agentStatus: marketplaceAgents.verificationStatus })
      .from(propertyListings)
      .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
      .where(eq(propertyListings.id, id))
      .limit(1);
    if (!row) return notFoundResponse("Listing not found");

    const note = sanitizePlainLine(parsed.data.note, 300);
    const now = new Date();
    const patch: Partial<typeof propertyListings.$inferInsert> = { updatedAt: now };
    switch (parsed.data.action) {
      case "approve":
        if (row.agentStatus !== "verified") {
          return Response.json({ error: "Verify the agent first — only verified agents can have live listings.", code: "AGENT_NOT_VERIFIED" }, { status: 409 });
        }
        patch.moderationStatus = "live";
        patch.moderationNote = "";
        break;
      case "reject":
        patch.moderationStatus = "rejected";
        patch.moderationNote = note || "Rejected by Ambua Nest Realty.";
        break;
      case "archive":
        patch.moderationStatus = "archived";
        patch.moderationNote = note;
        break;
      case "mark_taken":
        patch.availabilityStatus = "taken";
        patch.lastConfirmedAt = now;
        break;
      case "mark_available":
        patch.availabilityStatus = "available";
        patch.lastConfirmedAt = now;
        break;
      case "confirm":
        patch.lastConfirmedAt = now;
        break;
    }
    const [updated] = await db.update(propertyListings).set(patch).where(eq(propertyListings.id, id)).returning();
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: `marketplace.moderation.${parsed.data.action}`,
      entityType: "property_listing",
      entityId: id,
      summary: `${row.listing.listingCode} ${parsed.data.action}${note ? ` — ${note}` : ""}`,
      before: { moderationStatus: row.listing.moderationStatus, availabilityStatus: row.listing.availabilityStatus },
      after: { moderationStatus: updated.moderationStatus, availabilityStatus: updated.availabilityStatus },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });
    return Response.json({ listing: updated });
  });
}
