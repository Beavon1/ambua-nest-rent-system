import { NextRequest } from "next/server";
import { desc, eq, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { agencies, marketplaceAgents, propertyListings } from "@/db/schema";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { internalError } from "@/lib/marketplace/admin-errors";
import { adminMarketplaceAgentDto } from "@/lib/marketplace/dto";

export const dynamic = "force-dynamic";

/** GET /api/marketplace/admin/agents?status=pending — the verification queue. */
export async function GET(request: NextRequest) {
  try {
    return await withDatabaseReady(async () => {
      const { denied } = await requireMarketplaceAdmin(request);
      if (denied) return denied;
      const status = (request.nextUrl.searchParams.get("status") ?? "").trim();
      const rows = await db
        .select({
          agent: marketplaceAgents,
          workspaceName: agencies.name,
          listingCount: sql<number>`(SELECT COUNT(*)::int FROM property_listings pl WHERE pl.agent_id = ${marketplaceAgents.id})`,
          liveCount: sql<number>`(SELECT COUNT(*)::int FROM property_listings pl WHERE pl.agent_id = ${marketplaceAgents.id} AND pl.moderation_status = 'live')`,
        })
        .from(marketplaceAgents)
        .leftJoin(agencies, eq(agencies.id, marketplaceAgents.agencyId))
        .where(status ? eq(marketplaceAgents.verificationStatus, status) : undefined)
        .orderBy(sql`CASE ${marketplaceAgents.verificationStatus} WHEN 'pending' THEN 0 WHEN 'verified' THEN 1 ELSE 2 END`, desc(marketplaceAgents.createdAt));
      const [counts] = await db
        .select({
          pending: sql<number>`COUNT(*) FILTER (WHERE verification_status = 'pending')::int`,
          verified: sql<number>`COUNT(*) FILTER (WHERE verification_status = 'verified')::int`,
          suspended: sql<number>`COUNT(*) FILTER (WHERE verification_status = 'suspended')::int`,
        })
        .from(marketplaceAgents);
      const [listingCounts] = await db
        .select({
          pending: sql<number>`COUNT(*) FILTER (WHERE moderation_status = 'pending')::int`,
          live: sql<number>`COUNT(*) FILTER (WHERE moderation_status = 'live')::int`,
        })
        .from(propertyListings);
      return Response.json({
        agents: rows.map(({ agent, ...rest }) => ({ ...rest, agent: adminMarketplaceAgentDto(agent) })),
        counts,
        listingCounts,
      });
    });
  } catch (error) {
    return internalError(error);
  }
}
