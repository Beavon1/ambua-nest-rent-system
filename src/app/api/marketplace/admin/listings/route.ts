import { NextRequest } from "next/server";
import { desc, eq, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents, propertyListings } from "@/db/schema";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";

export const dynamic = "force-dynamic";

/** GET /api/marketplace/admin/listings?status=pending — moderation queue across all agents. */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const { denied } = await requireMarketplaceAdmin(request);
    if (denied) return denied;
    const status = (request.nextUrl.searchParams.get("status") ?? "").trim();
    const rows = await db
      .select({
        listing: propertyListings,
        agentName: marketplaceAgents.fullName,
        agencyName: marketplaceAgents.agencyName,
        agentPhone: marketplaceAgents.phone,
        agentStatus: marketplaceAgents.verificationStatus,
      })
      .from(propertyListings)
      .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
      .where(status ? eq(propertyListings.moderationStatus, status) : undefined)
      .orderBy(sql`CASE ${propertyListings.moderationStatus} WHEN 'pending' THEN 0 WHEN 'live' THEN 1 ELSE 2 END`, desc(propertyListings.createdAt))
      .limit(300);
    return Response.json({ listings: rows });
  });
}
