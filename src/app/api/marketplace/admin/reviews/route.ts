import { NextRequest } from "next/server";
import { desc, eq, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents, scoutReviews } from "@/db/schema";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { internalError } from "@/lib/marketplace/admin-errors";
import { isPaymentDisputeNote, REVIEW_STATUSES, shortHash } from "@/lib/marketplace/trust";

export const dynamic = "force-dynamic";

/**
 * GET /api/marketplace/admin/reviews?status=HIDDEN|APPROVED|all
 *
 * Platform-owner moderation view. Comments are returned verbatim, because a
 * held review's wording (payment, Till 9597373, disputes) is what the admin
 * needs to read. The phone is never returned, only a short hash reference.
 */
export async function GET(request: NextRequest) {
  try {
    return await withDatabaseReady(async () => {
      const { denied } = await requireMarketplaceAdmin(request);
      if (denied) return denied;
      const statusParam = (request.nextUrl.searchParams.get("status") ?? "HIDDEN").trim().toUpperCase();
      const status = (REVIEW_STATUSES as readonly string[]).includes(statusParam) ? statusParam : "all";
      const rows = await db
        .select({
          review: scoutReviews,
          scoutName: marketplaceAgents.fullName,
          scoutAgency: marketplaceAgents.agencyName,
          ratingAvg: marketplaceAgents.ratingAvg,
          reviewCount: marketplaceAgents.reviewCount,
        })
        .from(scoutReviews)
        .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, scoutReviews.scoutId))
        .where(status === "all" ? undefined : eq(scoutReviews.status, status))
        .orderBy(sql`CASE ${scoutReviews.status} WHEN 'HIDDEN' THEN 0 ELSE 1 END`, desc(scoutReviews.createdAt))
        .limit(300);
      return Response.json({
        reviews: rows.map((row) => ({
          id: row.review.id,
          scoutId: row.review.scoutId,
          scoutName: row.scoutName,
          scoutAgency: row.scoutAgency,
          reviewerName: row.review.reviewerName,
          contactRef: row.review.contactRef,
          phoneRef: shortHash(row.review.phoneHash),
          rating: row.review.rating,
          comment: row.review.comment,
          paymentDisputeWording: isPaymentDisputeNote(row.review.comment),
          verifiedMatch: row.review.verifiedMatch,
          status: row.review.status,
          holdReason: row.review.holdReason,
          moderatedBy: row.review.moderatedBy,
          createdAt: row.review.createdAt,
        })),
      });
    });
  } catch (error) {
    return internalError(error);
  }
}
