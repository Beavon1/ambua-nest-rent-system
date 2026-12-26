import { NextRequest } from "next/server";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { listingPhoneHistory, marketplaceAgents, propertyListings } from "@/db/schema";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { internalError } from "@/lib/marketplace/admin-errors";

export const dynamic = "force-dynamic";

/** GET /api/marketplace/admin/listings — audit evidence and contact history for AdminQueue. */
export async function GET(request: NextRequest) {
  try {
    return await withDatabaseReady(async () => {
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
          agentAccountType: marketplaceAgents.accountType,
          trustedBypass: marketplaceAgents.trustedBypass,
        })
        .from(propertyListings)
        .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
        .where(status ? eq(propertyListings.moderationStatus, status) : undefined)
        .orderBy(sql`CASE ${propertyListings.moderationStatus} WHEN 'pending' THEN 0 WHEN 'live' THEN 1 ELSE 2 END`, desc(propertyListings.createdAt))
        .limit(300);
      const ids = rows.map((row) => row.listing.id);
      const history = ids.length
        ? await db.select().from(listingPhoneHistory).where(inArray(listingPhoneHistory.listingId, ids)).orderBy(desc(listingPhoneHistory.changedAt)).limit(1000)
        : [];
      const byListing = new Map<string, typeof history>();
      for (const entry of history) byListing.set(entry.listingId, [...(byListing.get(entry.listingId) ?? []), entry]);
      return Response.json({ listings: rows.map((row) => ({ ...row, phoneHistory: byListing.get(row.listing.id) ?? [] })) });
    });
  } catch (error) {
    return internalError(error);
  }
}
