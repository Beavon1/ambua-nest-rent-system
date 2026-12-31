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
import { withStructuredErrors } from "@/lib/marketplace/admin-errors";
import { auditPatch, getListingPhoneHistory, runListingAudit, syncApprovedListingsCount } from "@/lib/marketplace/audit-server";
import { shouldQueueHouseAlerts } from "@/lib/marketplace/house-alerts";
import { queueHouseAlertMatchesSafely } from "@/lib/marketplace/house-alert-queue";
import { notifyListingGoLiveFromRow } from "@/lib/notifications/dispatch";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.enum(["approve", "reject", "archive", "mark_taken", "mark_available", "confirm", "re_audit"]),
  note: z.string().trim().max(300).optional().default(""),
});

/** PATCH /api/marketplace/admin/listings/[id] — moderation plus explicit audit re-checks. */
export const PATCH = withStructuredErrors(async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const { actor, denied } = await requireMarketplaceAdmin(request, body);
    if (denied) return denied;
    const parsed = schema.safeParse(body);
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid action" }, { status: 400 });

    const { id } = await context.params;
    const [row] = await db
      .select({ listing: propertyListings, agent: marketplaceAgents })
      .from(propertyListings)
      .innerJoin(marketplaceAgents, eq(marketplaceAgents.id, propertyListings.agentId))
      .where(eq(propertyListings.id, id))
      .limit(1);
    if (!row) return notFoundResponse("Listing not found");
    const { listing, agent } = row;
    const note = sanitizePlainLine(parsed.data.note, 300);
    const now = new Date();
    const patch: Partial<typeof propertyListings.$inferInsert> = { updatedAt: now };
    let audit = null;

    switch (parsed.data.action) {
      case "approve":
        if (agent.verificationStatus !== "verified") {
          return Response.json({ error: "Verify the agent first — only verified agents can have live listings.", code: "AGENT_NOT_VERIFIED" }, { status: 409 });
        }
        if (!listing.videoUrl && !listing.tiktokVideoId && agent.accountType !== "scout_only") {
          return Response.json({ error: "Video-first: add a walkthrough before this listing can go live — paste a valid TikTok video link or upload a walkthrough video.", code: "VIDEO_FIRST_REQUIRED" }, { status: 409 });
        }
        if (listing.auditStatus === "blocked") {
          return Response.json({ error: "This listing is blocked by the Anti-Scam Audit Gate. Re-audit or reject it; it cannot be published.", code: "AUDIT_BLOCKED" }, { status: 409 });
        }
        patch.moderationStatus = "live";
        patch.moderationNote = note || (listing.auditStatus === "flagged_review" ? "Admin reviewed the flagged audit evidence; see audit_flags." : "");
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
        patch.lastVerifiedAt = now;
        patch.takenAt = now;
        patch.takenByActor = actor.userId || actor.actorName || "";
        patch.statusActorRole = "admin";
        break;
      case "mark_available":
        patch.availabilityStatus = "available";
        patch.lastConfirmedAt = now;
        patch.lastVerifiedAt = now;
        patch.reopenedAt = now;
        patch.reopenedByActor = actor.userId || actor.actorName || "";
        patch.statusActorRole = "admin";
        break;
      case "confirm":
        patch.lastConfirmedAt = now;
        patch.lastVerifiedAt = now;
        break;
      case "re_audit": {
        audit = await runListingAudit({ agent, listing, currentListingId: id });
        Object.assign(patch, auditPatch(audit));
        patch.moderationStatus = audit.auditStatus === "blocked" ? "rejected" : audit.auditStatus === "flagged_review" && !agent.trustedBypass ? "pending" : agent.verificationStatus === "verified" ? "live" : "pending";
        patch.moderationNote = audit.auditStatus === "blocked" ? audit.reasons.join("; ") : audit.auditStatus === "flagged_review" && !agent.trustedBypass ? audit.reasons.join("; ") : "";
        break;
      }
    }
    const [updated] = await db.update(propertyListings).set(patch).where(eq(propertyListings.id, id)).returning();
    if (shouldQueueHouseAlerts({ ...listing, agentVerificationStatus: agent.verificationStatus }, { ...updated, agentVerificationStatus: agent.verificationStatus })) {
      await queueHouseAlertMatchesSafely(id);
      notifyListingGoLiveFromRow(updated);
    }
    await syncApprovedListingsCount(agent.id);
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: `marketplace.moderation.${parsed.data.action}`,
      entityType: "property_listing",
      entityId: id,
      summary: `${listing.listingCode} ${parsed.data.action}${note ? ` — ${note}` : ""}`,
      before: { moderationStatus: listing.moderationStatus, availabilityStatus: listing.availabilityStatus, auditStatus: listing.auditStatus },
      after: { moderationStatus: updated.moderationStatus, availabilityStatus: updated.availabilityStatus, auditStatus: updated.auditStatus, auditFlags: updated.auditFlags },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });
    return Response.json({ listing: updated, audit, phoneHistory: await getListingPhoneHistory(id) });
  });
});
