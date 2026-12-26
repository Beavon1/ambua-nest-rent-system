/**
 * Live-only automated TikTok cross-posting (Portal/APK -> TikTok Content Posting API).
 *
 * Cross-posting MUST only be triggered when a listing transitions to
 * `status === "live"` and the scout has `autoCrossPost` enabled in
 * `scout_tiktok_accounts`.
 */

import crypto from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  listingTiktokPublishes,
  scoutTiktokAccounts,
  type PropertyListingRow,
} from "@/db/schema";
import { canonicalArea, UNIT_TYPE_LABELS, formatKesShort } from "@/lib/marketplace/constants";

export interface InitTiktokUploadInput {
  accessToken: string;
  videoUrl: string;
  listingCode: string;
  area: string;
  unitType: string;
  monthlyRentKes: number;
  title?: string;
}

export interface InitTiktokUploadResult {
  ok: boolean;
  publishId: string;
  status: "processing" | "failed";
  errorMessage?: string;
}

export function buildTiktokListingCaption(input: {
  listingCode: string;
  area: string;
  unitType: string;
  monthlyRentKes: number;
  title?: string;
}): string {
  const area = canonicalArea(input.area) || input.area || "Eldoret";
  const label =
    UNIT_TYPE_LABELS[input.unitType as keyof typeof UNIT_TYPE_LABELS] ??
    input.unitType;
  const price = formatKesShort(input.monthlyRentKes);
  const headline = input.title?.trim() || `${label} in ${area}`;
  return `${headline} | ${price}/mo | Code: ${input.listingCode} #EldoretHomes #AmbuaNestRealty #${area.replace(/[^a-zA-Z0-9]/g, "")}`;
}

/**
 * Calls TikTok's Direct Post API (`/v2/post/publish/video/init/`) using
 * PULL_FROM_URL so the server never buffers large video files.
 */
export async function initTiktokDirectVideoUpload(
  input: InitTiktokUploadInput
): Promise<InitTiktokUploadResult> {
  if (!input.accessToken) {
    return {
      ok: false,
      publishId: "",
      status: "failed",
      errorMessage: "Missing TikTok access token.",
    };
  }
  if (!input.videoUrl) {
    return {
      ok: false,
      publishId: "",
      status: "failed",
      errorMessage: "Missing video URL for TikTok cross-post.",
    };
  }

  const caption = buildTiktokListingCaption({
    listingCode: input.listingCode,
    area: input.area,
    unitType: input.unitType,
    monthlyRentKes: input.monthlyRentKes,
    title: input.title,
  });

  try {
    const res = await fetch(
      "https://open.tiktokapis.com/v2/post/publish/video/init/",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
        },
        body: JSON.stringify({
          post_info: {
            title: caption.slice(0, 2200),
            privacy_level: "PUBLIC_TO_EVERYONE",
            disable_duet: false,
            disable_comment: false,
            disable_stitch: false,
          },
          source_info: {
            source: "PULL_FROM_URL",
            video_url: input.videoUrl,
          },
        }),
      }
    );

    const json = (await res.json().catch(() => ({}))) as {
      data?: { publish_id?: string };
      error?: { code?: string; message?: string };
    };

    if (!res.ok || !json.data?.publish_id) {
      return {
        ok: false,
        publishId: "",
        status: "failed",
        errorMessage:
          json.error?.message || `TikTok init failed with HTTP ${res.status}.`,
      };
    }

    return {
      ok: true,
      publishId: json.data.publish_id,
      status: "processing",
    };
  } catch (err) {
    return {
      ok: false,
      publishId: "",
      status: "failed",
      errorMessage:
        err instanceof Error ? err.message : "Network error calling TikTok API.",
    };
  }
}

/**
 * Triggers automated TikTok cross-posting ONLY when a listing transitions to
 * `status === "live"` and the scout has `autoCrossPost` enabled.
 */
export async function maybeCrossPostListingToTiktok(
  listing: PropertyListingRow,
  previousStatus?: string
): Promise<{ triggered: boolean; reason?: string; publishId?: string }> {
  // Hard gate: live-only transition.
  if (listing.moderationStatus !== "live" || previousStatus === "live") {
    return { triggered: false, reason: "Listing did not transition to live." };
  }

  if (!listing.videoUrl) {
    return { triggered: false, reason: "Listing has no direct videoUrl to cross-post." };
  }

  const [account] = await db
    .select()
    .from(scoutTiktokAccounts)
    .where(
      and(
        eq(scoutTiktokAccounts.scoutId, listing.agentId),
        eq(scoutTiktokAccounts.autoCrossPost, true)
      )
    )
    .limit(1);

  if (!account || !account.accessTokenEncrypted) {
    return {
      triggered: false,
      reason: "Scout has not enabled TikTok autoCrossPost.",
    };
  }

  const result = await initTiktokDirectVideoUpload({
    accessToken: account.accessTokenEncrypted,
    videoUrl: listing.videoUrl,
    listingCode: listing.listingCode,
    area: listing.eldoretArea,
    unitType: listing.unitType,
    monthlyRentKes: listing.monthlyRentKes,
    title: listing.title,
  });

  const now = new Date();
  await db.insert(listingTiktokPublishes).values({
    id: `ttp_${crypto.randomUUID()}`,
    listingId: listing.id,
    scoutId: listing.agentId,
    publishId: result.publishId,
    status: result.status,
    errorMessage: result.errorMessage ?? "",
    createdAt: now,
    updatedAt: now,
  });

  return {
    triggered: true,
    publishId: result.publishId || undefined,
    reason: result.errorMessage,
  };
}

export async function fetchTiktokPublishStatus(
  accessToken: string,
  publishId: string
): Promise<{
  status: "processing" | "published" | "failed";
  tiktokVideoId?: string;
  tiktokVideoUrl?: string;
  errorMessage?: string;
}> {
  try {
    const res = await fetch(
      "https://open.tiktokapis.com/v2/post/publish/status/fetch/",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
        },
        body: JSON.stringify({ publish_id: publishId }),
      }
    );

    const json = (await res.json().catch(() => ({}))) as {
      data?: {
        status?: string;
        publicaly_available_post_id?: string[];
        fail_reason?: string;
      };
      error?: { message?: string };
    };

    if (!res.ok) {
      return {
        status: "failed",
        errorMessage:
          json.error?.message || `TikTok status fetch HTTP ${res.status}.`,
      };
    }

    const remoteStatus = (json.data?.status ?? "").toUpperCase();
    if (remoteStatus === "PUBLISH_COMPLETE") {
      const videoId = json.data?.publicaly_available_post_id?.[0] ?? "";
      return {
        status: "published",
        tiktokVideoId: videoId,
        tiktokVideoUrl: videoId ? `https://www.tiktok.com/video/${videoId}` : "",
      };
    }
    if (remoteStatus === "FAILED") {
      return {
        status: "failed",
        errorMessage: json.data?.fail_reason || "TikTok publish failed.",
      };
    }
    return { status: "processing" };
  } catch (err) {
    return {
      status: "processing",
      errorMessage:
        err instanceof Error ? err.message : "Network error checking TikTok status.",
    };
  }
}
