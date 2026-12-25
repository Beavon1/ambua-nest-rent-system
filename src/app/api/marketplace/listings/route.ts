import { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { propertyListings } from "@/db/schema";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { writeAuditLog } from "@/lib/audit";
import { canonicalArea } from "@/lib/marketplace/constants";
import { decidePublish, validateUnitType } from "@/lib/marketplace/policy";
import { listingInputSchema, verifyMediaUrl } from "@/lib/marketplace/listing-input";
import { planListingMedia } from "@/lib/marketplace/listing-media";
import { isUniqueViolation, newId, nextListingCode, resolveMarketplaceActor } from "@/lib/marketplace/server";

export const dynamic = "force-dynamic";

/** GET /api/marketplace/listings — the signed-in agent's own listings (all statuses). */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "view marketplace listings");
    if (denied) return denied;
    const resolved = await resolveMarketplaceActor(actor);
    if (!resolved.agent) return Response.json({ listings: [], agent: null });
    const listings = await db
      .select()
      .from(propertyListings)
      .where(eq(propertyListings.agentId, resolved.agent.id))
      .orderBy(desc(propertyListings.createdAt));
    return Response.json({ listings, agent: resolved.agent });
  });
}

/**
 * POST /api/marketplace/listings — create a listing.
 *
 * Verified agents go live immediately; everyone else is saved as `pending`
 * (and told so). Single rooms are rejected up front.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["admin"], "publish marketplace listings");
    if (denied) return denied;

    const resolved = await resolveMarketplaceActor(actor);
    if (!resolved.agent) {
      return Response.json({ error: "Register your agent profile first.", code: "NO_AGENT_PROFILE" }, { status: 403 });
    }
    if (resolved.agent.verificationStatus === "suspended") {
      return Response.json({ error: "This agent profile is suspended.", code: "AGENT_SUSPENDED" }, { status: 403 });
    }

    const parsed = listingInputSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid listing" }, { status: 400 });
    }
    const data = parsed.data;
    const unit = validateUnitType(data.unitType);
    if (!unit.ok) return Response.json({ error: unit.error, code: "UNIT_TYPE_NOT_ALLOWED" }, { status: 400 });
    const area = canonicalArea(data.eldoretArea);
    if (!area) return Response.json({ error: "Pick a supported Eldoret estate." }, { status: 400 });

    // One walkthrough per listing: an R2 upload OR a TikTok link (resolved here, never trusted from the client).
    const media = await planListingMedia(
      { videoUrl: "", tiktokVideoId: null, tiktokVideoUrl: null },
      { videoUrl: data.videoUrl ?? "", tiktokVideoUrl: data.tiktokVideoUrl ?? "" }
    );
    if (!media.ok) return Response.json({ error: media.error, code: media.code }, { status: 400 });

    const mediaErrors = await Promise.all([
      verifyMediaUrl(media.patch.videoUrl, "video"),
      verifyMediaUrl(data.thumbnailUrl, "image"),
      ...data.photoUrls.map((url) => verifyMediaUrl(url, "image")),
    ]);
    const mediaError = mediaErrors.find(Boolean);
    if (mediaError) return Response.json({ error: mediaError, code: "MEDIA_REJECTED" }, { status: 400 });

    const publish = decidePublish(resolved.agent);
    const values = {
      agentId: resolved.agent.id,
      title: sanitizePlainLine(data.title, 140),
      description: sanitizeMultilineText(data.description, 2000),
      unitType: unit.unitType,
      eldoretArea: area,
      monthlyRentKes: data.monthlyRentKes,
      depositKes: data.depositKes,
      videoUrl: media.patch.videoUrl,
      tiktokVideoId: media.patch.tiktokVideoId,
      tiktokVideoUrl: media.patch.tiktokVideoUrl,
      thumbnailUrl: data.thumbnailUrl,
      photoUrls: data.photoUrls,
      amenities: data.amenities.map((item) => sanitizePlainLine(item, 40)).filter(Boolean),
      availabilityStatus: data.availabilityStatus,
      moderationStatus: publish.moderationStatus,
      moderationNote: publish.allowed ? "" : publish.reason,
      lastConfirmedAt: new Date(),
      updatedAt: new Date(),
    };

    // Listing codes are sequential; retry a couple of times on a race.
    let created: typeof propertyListings.$inferSelect | null = null;
    for (let attempt = 0; attempt < 3 && !created; attempt += 1) {
      const listingCode = await nextListingCode();
      try {
        const [row] = await db.insert(propertyListings).values({ id: newId("lst"), listingCode, ...values }).returning();
        created = row;
      } catch (error) {
        if (!isUniqueViolation(error) || attempt === 2) throw error;
      }
    }
    if (!created) return Response.json({ error: "Could not allocate a listing code. Try again." }, { status: 500 });

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "marketplace.listing.create",
      entityType: "property_listing",
      entityId: created.id,
      summary: `${created.listingCode} ${created.title} — ${created.moderationStatus}`,
      after: { listingCode: created.listingCode, unitType: created.unitType, area, rent: created.monthlyRentKes, moderationStatus: created.moderationStatus },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        listing: created,
        published: publish.allowed,
        message: publish.allowed
          ? `${created.listingCode} is live on www.ambuanestrealty.co.ke/houses.`
          : publish.reason,
      },
      { status: 201 }
    );
  });
}
