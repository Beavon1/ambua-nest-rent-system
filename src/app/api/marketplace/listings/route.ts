import { NextRequest } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { propertyListings } from "@/db/schema";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { writeAuditLog } from "@/lib/audit";
import { normalizeKenyanPhone } from "@/lib/phone";
import { canonicalArea } from "@/lib/marketplace/constants";
import { decideAuditedPublish, validateUnitType } from "@/lib/marketplace/policy";
import { listingInputSchema, verifyMediaUrl, verifyPlatformImportedMedia } from "@/lib/marketplace/listing-input";
import { parseViewingFeeKes, VIEWING_FEE_FIELD } from "@/lib/marketplace/listing-copy";
import { planListingMedia, SCOUT_R2_UPLOADS_DISABLED_MESSAGE } from "@/lib/marketplace/listing-media";
import { isUniqueViolation, newId, nextListingCode, resolveMarketplaceActor } from "@/lib/marketplace/server";
import { auditPatch, recordListingPhoneChanges, runListingAudit, syncApprovedListingsCount } from "@/lib/marketplace/audit-server";
import { marketplaceAgentDto } from "@/lib/marketplace/dto";
import { isManagedBy } from "@/lib/property-management";
import { deriveMediaKind, validateVideoDurationSeconds } from "@/lib/marketplace/video-first";
import { normalizeVisibilityScope } from "@/lib/marketplace/visibility";
import { normalizeUnitCategory } from "@/lib/marketplace/unit-categories";
import { validateTikTokUrlStrict } from "@/lib/marketplace/tiktok";
import { shouldQueueHouseAlerts } from "@/lib/marketplace/house-alerts";
import { queueHouseAlertMatchesSafely } from "@/lib/marketplace/house-alert-queue";
import { notifyListingGoLiveFromRow } from "@/lib/notifications/dispatch";

export const dynamic = "force-dynamic";

/** GET /api/marketplace/listings — the signed-in agent's own listings (all statuses). */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin", "scout_only"], "view marketplace listings");
    if (denied) return denied;
    const resolved = await resolveMarketplaceActor(actor);
    if (!resolved.agent) return Response.json({ listings: [], agent: null });
    // `?managedBy=AGENT|LANDLORD` narrows the list; an unknown value is a 400, not a silent empty list.
    const managedByParam = (request.nextUrl.searchParams.get("managedBy") ?? "").trim().toUpperCase();
    if (managedByParam && !isManagedBy(managedByParam)) {
      return Response.json({ error: "managedBy must be AGENT or LANDLORD.", code: "MANAGED_BY_INVALID" }, { status: 400 });
    }
    const listings = await db
      .select()
      .from(propertyListings)
      .where(
        managedByParam
          ? and(eq(propertyListings.agentId, resolved.agent?.id ?? ""), eq(propertyListings.managedBy, managedByParam))
          : eq(propertyListings.agentId, resolved.agent?.id ?? "")
      )
      .orderBy(desc(propertyListings.createdAt));
    return Response.json({ listings, agent: resolved.agent ? marketplaceAgentDto(resolved.agent) : null });
  });
}

/**
 * POST /api/marketplace/listings — create and audit a listing.
 *
 * Verified agents with a clean audit go live immediately. Review flags stay in
 * AdminQueue; hard blocks are saved as rejected evidence rather than published.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["admin", "scout_only"], "publish marketplace listings");
    if (denied) return denied;

    const resolved = await resolveMarketplaceActor(actor);
    if (!resolved.agent) {
      return Response.json({ error: "Register your agent profile first.", code: "NO_AGENT_PROFILE" }, { status: 403 });
    }
    const isScout = resolved.agent.accountType === "scout_only" || actor.role === "scout_only";
    if (isScout && resolved.agent.accountType !== "scout_only") {
      return Response.json({ error: "This session is not bound to a scout_only profile.", code: "SCOUT_PROFILE_REQUIRED" }, { status: 403 });
    }
    if (resolved.agent.verificationStatus === "suspended") {
      return Response.json({ error: "This agent profile is suspended.", code: "AGENT_SUSPENDED" }, { status: 403 });
    }

    // The viewing fee is optional and shown publicly, so it gets its own
    // field-level 422 (non-numeric / negative) instead of the generic 400.
    const payload: Record<string, unknown> = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    const viewingFee = parseViewingFeeKes(payload[VIEWING_FEE_FIELD]);
    if (!viewingFee.ok) {
      return Response.json(
        { error: viewingFee.message, field: VIEWING_FEE_FIELD, code: "VIEWING_FEE_INVALID" },
        { status: 422 }
      );
    }
    const parsed = listingInputSchema.safeParse({ ...payload, [VIEWING_FEE_FIELD]: viewingFee.value });
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid listing" }, { status: 400 });
    }
    const data = parsed.data;
    const unit = validateUnitType(data.unitType);
    if (!unit.ok) return Response.json({ error: unit.error, code: "UNIT_TYPE_NOT_ALLOWED" }, { status: 400 });
    const area = canonicalArea(data.eldoretArea);
    if (!area) return Response.json({ error: "Pick a supported Eldoret estate." }, { status: 400 });

    if (data.videoDurationSeconds !== undefined) {
      const duration = validateVideoDurationSeconds(data.videoDurationSeconds);
      if (!duration.ok) {
        return Response.json({ error: duration.error, field: "videoDurationSeconds", code: "VIDEO_DURATION_INVALID" }, { status: 422 });
      }
    }

    const tiktokInput = data.tiktokVideoUrl || data.tiktokUrl || "";

    // A TikTok import stores the post's clean MP4 in the caller's own bucket
    // namespace (`/api/(scout|marketplace)/import-tiktok`). The client flag
    // alone unlocks nothing: for scouts the object is re-verified here
    // (our bucket, listings/<agentId>/… key, existence, size, MP4 magic
    // bytes), and for agents `verifyMediaUrl` runs below. Anything else keeps
    // the existing scout_only rule: no arbitrary R2 media.
    const wantsTikTokImport = data.tiktokImport === true && Boolean(tiktokInput.trim());
    const importedVideoUrl = wantsTikTokImport ? (data.videoUrl ?? "").trim() : "";
    let scoutImportedVideoVerified = false;
    let scoutCoverUrl = "";
    if (isScout) {
      if (data.photoUrls.length) {
        return Response.json({ error: SCOUT_R2_UPLOADS_DISABLED_MESSAGE, code: "SCOUT_R2_UPLOADS_DISABLED" }, { status: 400 });
      }
      if (importedVideoUrl) {
        const videoProblem = await verifyPlatformImportedMedia(importedVideoUrl, "video", resolved.agent.id);
        if (videoProblem) return Response.json({ error: videoProblem, code: "SCOUT_MEDIA_REJECTED" }, { status: 400 });
        scoutImportedVideoVerified = true;
      } else if (data.videoUrl) {
        return Response.json({ error: SCOUT_R2_UPLOADS_DISABLED_MESSAGE, code: "SCOUT_R2_UPLOADS_DISABLED" }, { status: 400 });
      }
      if (data.thumbnailUrl) {
        const coverProblem = await verifyPlatformImportedMedia(data.thumbnailUrl, "image", resolved.agent.id);
        if (coverProblem) return Response.json({ error: coverProblem, code: "SCOUT_MEDIA_REJECTED" }, { status: 400 });
        scoutCoverUrl = data.thumbnailUrl;
      }
    }

    // One walkthrough per listing: an R2 upload OR a TikTok link. The planner
    // receives tiktokOnly for scouts, preserving the 0021 mutual-exclusivity rule.
    // The single exception is a verified platform-imported TikTok video, which
    // keeps the stored MP4 *and* the canonical link (attribution + audit).
    // Direct TikTok publishing: a valid TikTok walkthrough link satisfies the
    // video-first gate for every account (manager/admin included) — the
    // planner resolves it to `tiktokVideoId` with `videoUrl` left empty, so
    // no R2 storage and no uploaded MP4 are ever required.
    if (tiktokInput && data.tiktokUrl && !data.tiktokVideoUrl) {
      const strict = validateTikTokUrlStrict(tiktokInput);
      if (!strict.ok) return Response.json({ error: strict.error, code: "TIKTOK_LINK_INVALID" }, { status: 400 });
    }
    const isDraft = data.draft === true || data.publish === false;
    const media = await planListingMedia(
      { videoUrl: "", tiktokVideoId: null, tiktokVideoUrl: null },
      { videoUrl: data.videoUrl ?? "", tiktokVideoUrl: tiktokInput },
      fetch,
      {
        tiktokOnly: isScout,
        allowDraft: isDraft,
        platformImportedVideo: Boolean(importedVideoUrl) && (!isScout || scoutImportedVideoVerified),
      }
    );
    if (!media.ok) return Response.json({ error: media.error, code: media.code }, { status: 400 });

    const mediaErrors = isScout
      ? []
      : await Promise.all([
          verifyMediaUrl(media.patch.videoUrl, "video", resolved.agent?.id ?? ""),
          verifyMediaUrl(data.thumbnailUrl, "image", resolved.agent?.id ?? ""),
          ...data.photoUrls.map((url) => verifyMediaUrl(url, "image", resolved.agent?.id ?? "")),
        ]);
    const mediaError = mediaErrors.find(Boolean);
    if (mediaError) return Response.json({ error: mediaError, code: "MEDIA_REJECTED" }, { status: 400 });

    const county = sanitizePlainLine(data.county || resolved.agent.primaryCounty || "Uasin Gishu", 80) || "Uasin Gishu";
    const city = sanitizePlainLine(data.city || resolved.agent.primaryCity || "Eldoret", 80) || "Eldoret";
    const callPhone = normalizeKenyanPhone(data.callPhone || resolved.agent.phone);
    const whatsappPhone = normalizeKenyanPhone(data.whatsappPhone || resolved.agent.whatsappPhone || resolved.agent.phone);
    if (!callPhone || !whatsappPhone) {
      return Response.json({ error: "Call and WhatsApp numbers must be valid Kenyan numbers.", code: "PHONE_INVALID" }, { status: 400 });
    }

    const title = sanitizePlainLine(data.title, 140);
    const description = sanitizeMultilineText(data.description, 2000);
    const amenities = data.amenities.map((item) => sanitizePlainLine(item, 40)).filter(Boolean);
    const audit = await runListingAudit({
      agent: resolved.agent,
      listing: {
        agentId: resolved.agent.id,
        title,
        description,
        unitType: unit.unitType,
        eldoretArea: area,
        county,
        city,
        monthlyRentKes: data.monthlyRentKes,
        // The viewing fee is a separate one-off charge; it is never added to
        // (or audited as) the monthly rent band.
        viewingFeeKes: data.viewingFeeKes ?? null,
        videoUrl: media.patch.videoUrl,
        tiktokVideoId: media.patch.tiktokVideoId,
        tiktokVideoUrl: media.patch.tiktokVideoUrl,
        amenities,
      },
      rawUrl: data.tiktokVideoUrl || media.patch.tiktokVideoUrl || undefined,
    });
    const publish = decideAuditedPublish(resolved.agent, audit.auditStatus, audit.reasons.join("; "));
    const moderationStatus = audit.auditStatus === "blocked"
      ? "rejected"
      : isDraft
        ? "pending"
        : publish.moderationStatus;
    const moderationNote = audit.auditStatus === "blocked"
      ? audit.reasons.join("; ") || "Blocked by the Anti-Scam Audit Gate."
      : isDraft
        ? "Draft saved — add a walkthrough video or a valid TikTok link to publish."
        : publish.allowed ? "" : publish.reason;

    const values = {
      agentId: resolved.agent.id,
      title,
      description,
      unitType: unit.unitType,
      eldoretArea: area,
      county,
      city,
      monthlyRentKes: data.monthlyRentKes,
      depositKes: data.depositKes,
      viewingFeeKes: data.viewingFeeKes ?? null,
      callPhone,
      whatsappPhone,
      videoUrl: media.patch.videoUrl,
      mediaKind: deriveMediaKind(media.patch),
      tiktokVideoId: media.patch.tiktokVideoId,
      tiktokVideoUrl: media.patch.tiktokVideoUrl,
      tiktokUrl: media.patch.tiktokVideoUrl,
      unitCategory: normalizeUnitCategory(data.unitCategory ?? "") || unit.unitCategory,
      visibilityScope: normalizeVisibilityScope(data.visibilityScope),
      // Scouts get their cover from the import (verified above), never an upload.
      thumbnailUrl: isScout ? scoutCoverUrl : data.thumbnailUrl,
      photoUrls: isScout ? [] : data.photoUrls,
      amenities,
      availabilityStatus: data.availabilityStatus,
      managedBy: data.managedBy,
      moderationStatus,
      moderationNote,
      ...auditPatch(audit),
      lastConfirmedAt: new Date(),
      lastVerifiedAt: new Date(),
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
    if (shouldQueueHouseAlerts(null, { ...created, agentVerificationStatus: resolved.agent.verificationStatus })) {
      await queueHouseAlertMatchesSafely(created.id);
      notifyListingGoLiveFromRow(created);
    }
    const phoneSource = actor.role === "scout_only" ? "scout" : resolved.isPlatformAdmin ? "admin" : "profile";
    const initialPhoneChanges: Array<{ phoneType: "call" | "whatsapp"; oldPhone: string; newPhone: string }> = [];
    if (callPhone !== resolved.agent.phone) {
      initialPhoneChanges.push({ phoneType: "call", oldPhone: resolved.agent.phone, newPhone: callPhone });
    }
    const profileWhatsapp = resolved.agent.whatsappPhone || resolved.agent.phone;
    if (whatsappPhone !== profileWhatsapp) {
      initialPhoneChanges.push({ phoneType: "whatsapp", oldPhone: profileWhatsapp, newPhone: whatsappPhone });
    }
    if (initialPhoneChanges.length) {
      await recordListingPhoneChanges(created.id, resolved.agent.id, initialPhoneChanges, resolved.agent.id, phoneSource);
    }
    await syncApprovedListingsCount(resolved.agent?.id ?? "");

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "marketplace.listing.create",
      entityType: "property_listing",
      entityId: created.id,
      summary: `${created.listingCode} ${created.title} — ${created.moderationStatus}/${created.auditStatus}`,
      after: {
        listingCode: created.listingCode,
        unitType: created.unitType,
        area,
        county,
        rent: created.monthlyRentKes,
        viewingFeeKes: created.viewingFeeKes,
        moderationStatus: created.moderationStatus,
        visibilityScope: created.visibilityScope,
        mediaKind: created.mediaKind,
        unitCategory: created.unitCategory,
        draft: created.moderationStatus === "pending" && Boolean(moderationNote.startsWith("Draft")),
        auditStatus: created.auditStatus,
        riskScore: created.riskScore,
        auditFlags: created.auditFlags,
      },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    const message = isDraft
      ? `${created.listingCode} saved as a draft. Add a walkthrough video or a valid TikTok link to publish.`
      : created.moderationStatus === "live"
      ? `${created.listingCode} is live on www.ambuanestrealty.co.ke/houses.`
      : created.auditStatus === "blocked"
        ? `${created.listingCode} was blocked by the Anti-Scam Audit Gate and is not public.`
        : (publish.allowed ? "" : publish.reason) || `${created.listingCode} is held in AdminQueue for review.`;
    return Response.json({ listing: created, published: created.moderationStatus === "live", audit, message }, { status: 201 });
  });
}
