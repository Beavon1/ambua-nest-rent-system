import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { scoutReviews } from "@/db/schema";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { internalError } from "@/lib/marketplace/admin-errors";
import { recomputeScoutRating } from "@/lib/marketplace/trust-server";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  /** `APPROVED` publishes the review; `HIDDEN` removes it from the public rating. */
  status: z.enum(["APPROVED", "HIDDEN"]),
});

/**
 * PATCH /api/marketplace/admin/reviews/[id] — hide or unhide a review. Every
 * change recomputes the hunter's average and count from APPROVED rows only.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    return await withDatabaseReady(async () => {
      const { actor, denied } = await requireMarketplaceAdmin(request);
      if (denied) return denied;
      const { id } = await context.params;
      const parsed = patchSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) {
        return Response.json({ error: "Choose APPROVED or HIDDEN.", code: "VALIDATION" }, { status: 422 });
      }
      const [before] = await db.select().from(scoutReviews).where(eq(scoutReviews.id, id)).limit(1);
      if (!before) return Response.json({ error: "Review not found.", code: "NOT_FOUND" }, { status: 404 });

      const moderatedBy = actor.actorName || "platform admin";
      const [updated] = await db
        .update(scoutReviews)
        .set({
          status: parsed.data.status,
          // Once an admin has decided, the automatic hold reason no longer applies.
          holdReason: parsed.data.status === "APPROVED" ? "" : before.holdReason || "admin_hidden",
          moderatedBy,
        })
        .where(eq(scoutReviews.id, id))
        .returning();
      const rating = await recomputeScoutRating(before.scoutId);

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: `marketplace.review.${parsed.data.status === "APPROVED" ? "unhide" : "hide"}`,
        entityType: "scout_review",
        entityId: id,
        summary: `Review ${id} (${before.rating}★) set to ${parsed.data.status}; hunter now ${rating.ratingAvg.toFixed(1)}★ from ${rating.reviewCount}.`,
        before: { status: before.status, holdReason: before.holdReason },
        after: { status: updated.status, holdReason: updated.holdReason },
        ip: request.headers.get("x-forwarded-for") ?? "",
        userAgent: request.headers.get("user-agent") ?? "",
      });
      return Response.json({ review: { id: updated.id, status: updated.status, holdReason: updated.holdReason }, rating });
    });
  } catch (error) {
    return internalError(error);
  }
}
