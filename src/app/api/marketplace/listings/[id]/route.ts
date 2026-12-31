import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents, propertyListings } from "@/db/schema";
import { forbiddenResponse, notFoundResponse, requireRoles, resolveActorContext } from "@/lib/rbac";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { writeAuditLog } from "@/lib/audit";
import { normalizeKenyanPhone } from "@/lib/phone";
import { canonicalArea } from "@/lib/marketplace/constants";
import { canManageListing, decideAuditedPublish, decidePublish, validateUnitType } from "@/lib/marketplace/policy";
import { resolveMarketplaceActor } from "@/lib/marketplace/server";
import { listingPatchSchema, verifyMediaUrl, verifyPlatformImportedMedia } from "@/lib/marketplace/listing-input";
import { parseViewingFeeKes, VIEWING_FEE_FIELD } from "@/lib/marketplace/listing-copy";
import { planListingMedia, SCOUT_R2_UPLOADS_DISABLED_MESSAGE } from "@/lib/marketplace/listing-media";
import { auditPatch, getListingPhoneHistory, recordListingPhoneChanges, runListingAudit, syncApprovedListingsCount } from "@/lib/marketplace/audit-server";
import { evaluateListingAudit, type ListingAuditResult } from "@/lib/marketplace/tiktok-audit";
import { deriveMediaKind } from "@/lib/marketplace/video-first";
import { normalizeUnitCategory } from "@/lib/marketplace/unit-categories";
import { shouldQueueHouseAlerts } from "@/lib/marketplace/house-alerts";
import { queueHouseAlertMatchesSafely } from "@/lib/marketplace/house-alert-queue";
import { notifyListingGoLiveFromRow } from "@/lib/notifications/dispatch";

export const dynamic = "force-dynamic";

const patchSchema = listingPatchSchema.extend({
  /** `confirm` re-stamps `last_confirmed_at` without other changes. */
  action: z.enum(["update", "mark_taken", "mark_available", "mark_reserved", "confirm", "archive"]).optional().default("update"),
  /** Marks a contact edit as following an inquiry; this only adds a review flag. */
  inquiryContext: z.boolean().optional().default(false),
});

/** GET /api/marketplace/listings/[id] — owner or platform admin, plus phone history. */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin", "scout_only"], "view a marketplace listing");
    if (denied) return denied;
    const { id } = await context.params;
    const [listing] = await db.select().from(propertyListings).where(eq(propertyListings.id, id)).limit(1);
    if (!listing) return notFoundResponse("Listing not found");
    const resolved = await resolveMarketplaceActor(actor);
    if (!canManageListing(resolved, listing)) return forbiddenResponse("Forbidden: you can only view your own listings.");
    return Response.json({ listing, phoneHistory: await getListingPhoneHistory(id) });
  });
}

/**
 * PATCH /api/marketplace/listings/[id]
 *
 * Ownership is enforced server-side. Contact edits are appended to
 * listing_phone_history before the re-audit reads recent-change evidence.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["admin", "scout_only"], "edit marketplace listings");
    if (denied) return denied;

    const { id } = await context.params;
    const [listing] = await db.select().from(propertyListings).where(eq(propertyListings.id, id)).limit(1);
    if (!listing) return notFoundResponse("Listing not found");
    const [listingAgent] = await db.select().from(marketplaceAgents).where(eq(marketplaceAgents.id, listing.agentId)).limit(1);
    if (!listingAgent) return notFoundResponse("Listing agent not found");

    const resolved = await resolveMarketplaceActor(actor);
    if (!canManageListing(resolved, listing)) {
      return forbiddenResponse("Forbidden: you can only edit or mark your own listings.");
    }
    if (!resolved.isPlatformAdmin && listingAgent.verificationStatus === "suspended") {
      return forbiddenResponse("This agent profile is suspended.");
    }

    // The optional viewing fee is public, so an invalid amount is a field-level
    // 422. An omitted key keeps the stored fee; an explicit null/"" clears it.
    const payload: Record<string, unknown> = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    const viewingFee = parseViewingFeeKes(payload[VIEWING_FEE_FIELD]);
    if (!viewingFee.ok) {
      return Response.json(
        { error: viewingFee.message, field: VIEWING_FEE_FIELD, code: "VIEWING_FEE_INVALID" },
        { status: 422 }
      );
    }
    const parsed = patchSchema.safeParse(
      viewingFee.value === undefined ? payload : { ...payload, [VIEWING_FEE_FIELD]: viewingFee.value }
    );
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid update" }, { status: 400 });
    }
    const data = parsed.data;
    const isScout = listingAgent.accountType === "scout_only" || actor.role === "scout_only";
    if (isScout && actor.role !== "scout_only" && !resolved.isPlatformAdmin) {
      return forbiddenResponse("Forbidden: scout_only listing edits require the Scout Portal session.");
    }
    const patch: Partial<typeof propertyListings.$inferInsert> = { updatedAt: new Date() };
    let audit: ListingAuditResult | null = null;
    const phoneChanges: Array<{ phoneType: "call" | "whatsapp"; oldPhone: string; newPhone: string }> = [];

    // Derive the status-change actor fingerprint so taken_at / reopened_at
    // rows are auditable (owner vs. assigned scout vs. admin).
    const statusActorId = resolved.agent?.id || actor.userId || actor.actorName || "";
    const statusActorRole: "owner" | "assigned_scout" | "admin" = resolved.isPlatformAdmin
      ? "admin"
      : resolved.agent?.id === listing.agentId
        ? "owner"
        : "assigned_scout";

    switch (data.action) {
      case "mark_taken":
        patch.availabilityStatus = "taken";
        patch.lastConfirmedAt = new Date();
        patch.lastVerifiedAt = new Date();
        patch.takenAt = new Date();
        patch.takenByActor = statusActorId;
        patch.statusActorRole = statusActorRole;
        break;
      case "mark_reserved":
        patch.availabilityStatus = "reserved";
        patch.lastConfirmedAt = new Date();
        patch.lastVerifiedAt = new Date();
        break;
      case "mark_available":
        patch.availabilityStatus = "available";
        patch.lastConfirmedAt = new Date();
        patch.lastVerifiedAt = new Date();
        patch.reopenedAt = new Date();
        patch.reopenedByActor = statusActorId;
        patch.statusActorRole = statusActorRole;
        break;
      case "confirm":
        patch.lastConfirmedAt = new Date();
        patch.lastVerifiedAt = new Date();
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
          patch.unitCategory = unit.unitCategory;
        }
        if (data.unitCategory !== undefined) {
          const category = normalizeUnitCategory(data.unitCategory);
          if (!category) return Response.json({ error: "unitCategory must be a supported unit category.", code: "UNIT_TYPE_NOT_ALLOWED" }, { status: 400 });
          patch.unitCategory = category;
        }
        if (data.visibilityScope !== undefined) patch.visibilityScope = data.visibilityScope;
        if (data.eldoretArea !== undefined) {
          const area = canonicalArea(data.eldoretArea);
          if (!area) return Response.json({ error: "Pick a supported Eldoret estate." }, { status: 400 });
          patch.eldoretArea = area;
        }
        if (data.county !== undefined) patch.county = sanitizePlainLine(data.county, 80) || listingAgent.primaryCounty || "Uasin Gishu";
        if (data.city !== undefined) {
          patch.city = sanitizePlainLine(data.city, 80) || "Eldoret";
        }
        if (data.monthlyRentKes !== undefined) patch.monthlyRentKes = data.monthlyRentKes;
        if (data.depositKes !== undefined) patch.depositKes = data.depositKes;
        // NULL is a real value here: it clears the amount and the feed falls
        // back to "Viewing fee charges apply" without a figure.
        if (data.viewingFeeKes !== undefined) patch.viewingFeeKes = data.viewingFeeKes;
        if (data.availabilityStatus !== undefined) {
          patch.availabilityStatus = data.availabilityStatus;
          patch.lastConfirmedAt = new Date();
        }
        if (data.managedBy !== undefined) patch.managedBy = data.managedBy;
        if (data.amenities !== undefined) patch.amenities = data.amenities.map((item) => sanitizePlainLine(item, 40)).filter(Boolean);

        const mediaChecks: Array<Promise<string | null>> = [];
        const tiktokInput = data.tiktokVideoUrl ?? data.tiktokUrl;
        // Same import rule as create: the stored MP4 from
        // /api/(scout|marketplace)/import-tiktok may live alongside the
        // canonical TikTok link, and scout_only accounts may keep a verified
        // imported walkthrough. The flag never substitutes for verification.
        const wantsTikTokImport = data.tiktokImport === true && Boolean((tiktokInput ?? "").trim());
        // Re-sending the exact object already stored on this listing (e.g. an
        // old import whose TikTok link was later cleared) is not "new R2 media".
        const resendOfStoredVideo = Boolean(data.videoUrl) && data.videoUrl === listing.videoUrl;
        const importedVideoUrl =
          wantsTikTokImport || resendOfStoredVideo ? (data.videoUrl ?? listing.videoUrl ?? "").trim() : "";
        let scoutImportedVideoVerified = false;
        let scoutCoverUrl = "";
        if (isScout) {
          if (data.photoUrls?.length) {
            return Response.json({ error: SCOUT_R2_UPLOADS_DISABLED_MESSAGE, code: "SCOUT_R2_UPLOADS_DISABLED" }, { status: 400 });
          }
          if (importedVideoUrl) {
            const videoProblem = await verifyPlatformImportedMedia(importedVideoUrl, "video", listing.agentId);
            if (videoProblem) return Response.json({ error: videoProblem, code: "SCOUT_MEDIA_REJECTED" }, { status: 400 });
            scoutImportedVideoVerified = true;
          } else if (data.videoUrl) {
            return Response.json({ error: SCOUT_R2_UPLOADS_DISABLED_MESSAGE, code: "SCOUT_R2_UPLOADS_DISABLED" }, { status: 400 });
          }
          if (data.thumbnailUrl) {
            const coverProblem = await verifyPlatformImportedMedia(data.thumbnailUrl, "image", listing.agentId);
            if (coverProblem) return Response.json({ error: coverProblem, code: "SCOUT_MEDIA_REJECTED" }, { status: 400 });
            scoutCoverUrl = data.thumbnailUrl;
          }
        }
        if (data.videoUrl !== undefined || tiktokInput !== undefined || data.draft !== undefined) {
          const media = await planListingMedia(
            { videoUrl: listing.videoUrl, tiktokVideoId: listing.tiktokVideoId, tiktokVideoUrl: listing.tiktokVideoUrl },
            { videoUrl: data.videoUrl, tiktokVideoUrl: tiktokInput },
            fetch,
            {
              // A valid TikTok link alone satisfies the walkthrough gate for
              // every account; no uploaded video (or R2 storage) is required.
              tiktokOnly: isScout,
              allowDraft: data.draft === true || data.publish === false,
              platformImportedVideo: Boolean(importedVideoUrl) && (!isScout || scoutImportedVideoVerified),
            }
          );
          if (!media.ok) return Response.json({ error: media.error, code: media.code }, { status: 400 });
          patch.videoUrl = media.patch.videoUrl;
          patch.mediaKind = deriveMediaKind(media.patch);
          patch.tiktokVideoId = media.patch.tiktokVideoId;
          patch.tiktokVideoUrl = media.patch.tiktokVideoUrl;
          patch.tiktokUrl = media.patch.tiktokVideoUrl;
          if (!isScout) mediaChecks.push(verifyMediaUrl(media.patch.videoUrl, "video", listing.agentId));
        }
        if (data.thumbnailUrl !== undefined) {
          // Scouts may only carry the cover the platform imported for them.
          patch.thumbnailUrl = isScout ? scoutCoverUrl : data.thumbnailUrl;
          if (!isScout) mediaChecks.push(verifyMediaUrl(data.thumbnailUrl, "image", listing.agentId));
        }
        if (data.photoUrls !== undefined) {
          patch.photoUrls = isScout ? [] : data.photoUrls;
          if (!isScout) mediaChecks.push(...data.photoUrls.map((url) => verifyMediaUrl(url, "image", listing.agentId)));
        }
        const mediaError = (await Promise.all(mediaChecks)).find(Boolean);
        if (mediaError) return Response.json({ error: mediaError, code: "MEDIA_REJECTED" }, { status: 400 });

        const oldCallPhone = listing.callPhone || listingAgent.phone;
        const oldWhatsappPhone = listing.whatsappPhone || listingAgent.whatsappPhone || listingAgent.phone;
        if (data.callPhone !== undefined) {
          const phone = normalizeKenyanPhone(data.callPhone);
          if (!phone) return Response.json({ error: "Enter a valid Kenyan Call number.", code: "PHONE_INVALID" }, { status: 400 });
          patch.callPhone = phone;
          if (phone !== oldCallPhone) phoneChanges.push({ phoneType: "call", oldPhone: oldCallPhone, newPhone: phone });
        }
        if (data.whatsappPhone !== undefined) {
          const phone = normalizeKenyanPhone(data.whatsappPhone);
          if (!phone) return Response.json({ error: "Enter a valid Kenyan WhatsApp number.", code: "PHONE_INVALID" }, { status: 400 });
          patch.whatsappPhone = phone;
          if (phone !== oldWhatsappPhone) phoneChanges.push({ phoneType: "whatsapp", oldPhone: oldWhatsappPhone, newPhone: phone });
        }
        break;
      }
    }

    // Apply the base edit first, then append contact history. The audit below
    // therefore sees the new edit in its seven-day window.
    const [updated] = await db.update(propertyListings).set(patch).where(eq(propertyListings.id, id)).returning();
    if (data.action === "update" && phoneChanges.length) {
      await recordListingPhoneChanges(
        id,
        listing.agentId,
        phoneChanges,
        resolved.agent?.id || actor.userId || actor.actorName || "unknown",
        actor.role === "scout_only" ? "scout" : resolved.isPlatformAdmin ? "admin" : "profile"
      );
    }

    const hasTikTok = Boolean(updated.tiktokVideoId || updated.tiktokVideoUrl);
    const shouldAudit = data.action === "update" && (isScout || hasTikTok);
    if (shouldAudit) {
      const prospective = {
        ...updated,
        // The row now contains the base edit; auditPatch is applied below.
      };
      try {
        audit = await runListingAudit({
          agent: listingAgent,
          listing: prospective,
          currentListingId: id,
          rawUrl: data.tiktokVideoUrl || updated.tiktokVideoUrl || undefined,
          postInquiryPhoneChange: data.inquiryContext && phoneChanges.length > 0,
        });
      } catch (error) {
        // Fail closed if the evidence store itself is unavailable.
        audit = evaluateListingAudit({
          agent: listingAgent,
          listing: prospective,
          videoExists: false,
          oembedError: error instanceof Error ? error.message : "Audit evidence is unavailable.",
        });
      }
      const publish = decideAuditedPublish(listingAgent, audit.auditStatus, audit.reasons.join("; "));
      const moderationStatus = audit.auditStatus === "blocked" ? "rejected" : publish.moderationStatus;
      const moderationNote = audit.auditStatus === "blocked"
        ? audit.reasons.join("; ") || "Blocked by the Anti-Scam Audit Gate."
        : publish.allowed
          ? updated.moderationStatus === "rejected" ? "Resubmitted after edits; ready for review." : ""
          : publish.reason;
      const [audited] = await db
        .update(propertyListings)
        .set({ ...auditPatch(audit), moderationStatus, moderationNote, updatedAt: new Date() })
        .where(eq(propertyListings.id, id))
        .returning();
      Object.assign(updated, audited);
    } else if (data.action === "update" && !resolved.isPlatformAdmin) {
      // Preserve the legacy verification behavior for non-TikTok manager listings.
      const publish = decidePublish(listingAgent);
      if (!publish.allowed) {
        const [held] = await db
          .update(propertyListings)
          .set({ moderationStatus: "pending", moderationNote: publish.reason, updatedAt: new Date() })
          .where(eq(propertyListings.id, id))
          .returning();
        Object.assign(updated, held);
      }
    }
    if (shouldQueueHouseAlerts({ ...listing, agentVerificationStatus: listingAgent.verificationStatus }, { ...updated, agentVerificationStatus: listingAgent.verificationStatus })) {
      await queueHouseAlertMatchesSafely(id);
      notifyListingGoLiveFromRow(updated);
    }
    await syncApprovedListingsCount(listing.agentId);

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: `marketplace.listing.${data.action}`,
      entityType: "property_listing",
      entityId: id,
      summary: `${listing.listingCode} ${data.action} → ${updated.availabilityStatus}/${updated.moderationStatus}/${updated.auditStatus}`,
      before: { availabilityStatus: listing.availabilityStatus, moderationStatus: listing.moderationStatus, auditStatus: listing.auditStatus },
      after: {
        availabilityStatus: updated.availabilityStatus,
        moderationStatus: updated.moderationStatus,
        auditStatus: updated.auditStatus,
        riskScore: updated.riskScore,
        visibilityScope: updated.visibilityScope,
        mediaKind: updated.mediaKind,
        viewingFeeKes: updated.viewingFeeKes,
        phoneChanges: phoneChanges.map((change) => ({ phoneType: change.phoneType, oldPhone: change.oldPhone, newPhone: change.newPhone })),
      },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });
    return Response.json({ listing: updated, audit, phoneHistory: await getListingPhoneHistory(id) });
  });
}

/** DELETE /api/marketplace/listings/[id] — owner or platform admin only. */
export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin", "scout_only"], "delete marketplace listings");
    if (denied) return denied;
    const { id } = await context.params;
    const [listing] = await db.select().from(propertyListings).where(eq(propertyListings.id, id)).limit(1);
    if (!listing) return notFoundResponse("Listing not found");
    const resolved = await resolveMarketplaceActor(actor);
    if (!canManageListing(resolved, listing)) return forbiddenResponse("Forbidden: you can only delete your own listings.");
    if (!resolved.isPlatformAdmin && resolved.agent?.verificationStatus === "suspended") return forbiddenResponse("This agent profile is suspended.");
    await db.delete(propertyListings).where(eq(propertyListings.id, id));
    await syncApprovedListingsCount(listing.agentId);
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "marketplace.listing.delete",
      entityType: "property_listing",
      entityId: id,
      summary: `${listing.listingCode} deleted by ${resolved.agent?.fullName || "platform admin"}`,
      before: { moderationStatus: listing.moderationStatus, auditStatus: listing.auditStatus },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });
    return Response.json({ ok: true, id });
  });
}
