import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { propertyListings } from "@/db/schema";
import { forbiddenResponse, notFoundResponse, requireRoles, resolveActorContext } from "@/lib/rbac";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { writeAuditLog } from "@/lib/audit";
import { canonicalArea } from "@/lib/marketplace/constants";
import { canManageListing, decidePublish, validateUnitType } from "@/lib/marketplace/policy";
import { resolveMarketplaceActor } from "@/lib/marketplace/server";
import { listingInputSchema, verifyMediaUrl } from "@/lib/marketplace/listing-input";
import { planListingMedia } from "@/lib/marketplace/listing-media";

export const dynamic = "force-dynamic";

const patchSchema = listingInputSchema.partial().extend({
  /** `confirm` re-stamps `last_confirmed_at` without other changes. */
  action: z.enum(["update", "mark_taken", "mark_available", "mark_reserved", "confirm", "archive"]).optional().default("update"),
});

/** GET /api/marketplace/listings/[id] — owner or admin. */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "view a marketplace listing");
    if (denied) return denied;
    const { id } = await context.params;
    const [listing] = await db.select().from(propertyListings).where(eq(propertyListings.id, id)).limit(1);
    if (!listing) return notFoundResponse("Listing not found");
    const resolved = await resolveMarketplaceActor(actor);
    if (!canManageListing(resolved, listing)) return forbiddenResponse("Forbidden: you can only view your own listings.");
    return Response.json({ listing });
  });
}

/**
 * PATCH /api/marketplace/listings/[id]
 *
 * Ownership is enforced server-side: an agent can only touch listings whose
 * `agent_id` is their own profile; the platform admin can touch all of them.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["admin"], "edit marketplace listings");
    if (denied) return denied;

    const { id } = await context.params;
    const [listing] = await db.select().from(propertyListings).where(eq(propertyListings.id, id)).limit(1);
    if (!listing) return notFoundResponse("Listing not found");

    const resolved = await resolveMarketplaceActor(actor);
    if (!canManageListing(resolved, listing)) {
      return forbiddenResponse("Forbidden: you can only edit or mark your own listings.");
    }
    if (!resolved.isPlatformAdmin && resolved.agent?.verificationStatus === "suspended") {
      return forbiddenResponse("This agent profile is suspended.");
    }

    const parsed = patchSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid update" }, { status: 400 });
    }
    const data = parsed.data;
    const patch: Partial<typeof propertyListings.$inferInsert> = { updatedAt: new Date() };

    switch (data.action) {
      case "mark_taken":
        patch.availabilityStatus = "taken";
        patch.lastConfirmedAt = new Date();
        break;
      case "mark_reserved":
        patch.availabilityStatus = "reserved";
        patch.lastConfirmedAt = new Date();
        break;
      case "mark_available":
        patch.availabilityStatus = "available";
        patch.lastConfirmedAt = new Date();
        break;
      case "confirm":
        patch.lastConfirmedAt = new Date();
        break;
      case "archive":
        patch.moderationStatus = "archived";
        break;
      case "update": {
        if (data.title !== undefined) patch.title = sanitizePlainLine(data.title, 140);
        if (data.description !== undefined) patch.description = sanitizeMultilineText(data.description, 2000);
        if (data.unitType !== undefined) {
          const unit = validateUnitType(data.unitType);
          if (!unit.ok) return Response.json({ error: unit.error, code: "UNIT_TYPE_NOT_ALLOWED" }, { status: 400 });
          patch.unitType = unit.unitType;
        }
        if (data.eldoretArea !== undefined) {
          const area = canonicalArea(data.eldoretArea);
          if (!area) return Response.json({ error: "Pick a supported Eldoret estate." }, { status: 400 });
          patch.eldoretArea = area;
        }
        if (data.monthlyRentKes !== undefined) patch.monthlyRentKes = data.monthlyRentKes;
        if (data.depositKes !== undefined) patch.depositKes = data.depositKes;
        if (data.availabilityStatus !== undefined) {
          patch.availabilityStatus = data.availabilityStatus;
          patch.lastConfirmedAt = new Date();
        }
        if (data.amenities !== undefined) patch.amenities = data.amenities.map((item) => sanitizePlainLine(item, 40)).filter(Boolean);
        const mediaChecks: Array<Promise<string | null>> = [];
        if (data.videoUrl !== undefined || data.tiktokVideoUrl !== undefined) {
          const media = await planListingMedia(
            { videoUrl: listing.videoUrl, tiktokVideoId: listing.tiktokVideoId, tiktokVideoUrl: listing.tiktokVideoUrl },
            { videoUrl: data.videoUrl, tiktokVideoUrl: data.tiktokVideoUrl }
          );
          if (!media.ok) return Response.json({ error: media.error, code: media.code }, { status: 400 });
          patch.videoUrl = media.patch.videoUrl;
          patch.tiktokVideoId = media.patch.tiktokVideoId;
          patch.tiktokVideoUrl = media.patch.tiktokVideoUrl;
          mediaChecks.push(verifyMediaUrl(media.patch.videoUrl, "video"));
        }
        if (data.thumbnailUrl !== undefined) {
          patch.thumbnailUrl = data.thumbnailUrl;
          mediaChecks.push(verifyMediaUrl(data.thumbnailUrl, "image"));
        }
        if (data.photoUrls !== undefined) {
          patch.photoUrls = data.photoUrls;
          mediaChecks.push(...data.photoUrls.map((url) => verifyMediaUrl(url, "image")));
        }
        const mediaError = (await Promise.all(mediaChecks)).find(Boolean);
        if (mediaError) return Response.json({ error: mediaError, code: "MEDIA_REJECTED" }, { status: 400 });

        // Re-moderate edited content from agents who are not verified; an
        // already-live listing by a verified agent stays live.
        if (!resolved.isPlatformAdmin) {
          const publish = decidePublish(resolved.agent);
          if (!publish.allowed) {
            patch.moderationStatus = "pending";
            patch.moderationNote = publish.reason;
          } else if (listing.moderationStatus === "rejected") {
            patch.moderationStatus = "pending";
            patch.moderationNote = "Resubmitted after edits.";
          }
        }
        break;
      }
    }

    const [updated] = await db.update(propertyListings).set(patch).where(eq(propertyListings.id, id)).returning();
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: `marketplace.listing.${data.action}`,
      entityType: "property_listing",
      entityId: id,
      summary: `${listing.listingCode} ${data.action} → ${updated.availabilityStatus}/${updated.moderationStatus}`,
      before: { availabilityStatus: listing.availabilityStatus, moderationStatus: listing.moderationStatus },
      after: { availabilityStatus: updated.availabilityStatus, moderationStatus: updated.moderationStatus },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });
    return Response.json({ listing: updated });
  });
}
