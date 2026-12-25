/**
 * Listing media planner (pure apart from the injectable TikTok resolver).
 *
 * A walkthrough is EITHER an uploaded R2 video OR a TikTok video — never both,
 * never neither. Both the create and edit routes call this so the rule lives in
 * one place. Input `undefined` means "leave unchanged" (PATCH semantics).
 */
import { resolveTikTokVideo } from "./tiktok";

export interface CurrentListingMedia {
  videoUrl: string;
  tiktokVideoId: string | null;
  tiktokVideoUrl: string | null;
}

export interface ListingMediaInput {
  /** Validated R2 URL, `""` to clear, or `undefined` to keep. */
  videoUrl?: string;
  /** Raw pasted TikTok link, `""` to clear, or `undefined` to keep. */
  tiktokVideoUrl?: string;
}

export type ListingMediaErrorCode = "MEDIA_CONFLICT" | "MEDIA_REQUIRED" | "TIKTOK_LINK_INVALID" | "SCOUT_R2_UPLOADS_DISABLED";

export interface ListingMediaOptions {
  /** scout_only accounts may use TikTok only; no R2 video or upload pivot. */
  tiktokOnly?: boolean;
}

export type ListingMediaPlan =
  | { ok: true; patch: { videoUrl: string; tiktokVideoId: string | null; tiktokVideoUrl: string | null } }
  | { ok: false; code: ListingMediaErrorCode; error: string };

export const MEDIA_REQUIRED_MESSAGE = "Add a walkthrough: upload a video or paste a TikTok video link.";
export const MEDIA_CONFLICT_MESSAGE = "Use either an uploaded video or a TikTok link for this listing, not both.";
export const SCOUT_R2_UPLOADS_DISABLED_MESSAGE = "Scout-only accounts must use a TikTok video link. R2 uploads are disabled for scout_only accounts.";

export async function planListingMedia(
  current: CurrentListingMedia,
  input: ListingMediaInput,
  fetchImpl: typeof fetch = fetch,
  options: ListingMediaOptions = {}
): Promise<ListingMediaPlan> {
  const r2Input = (input.videoUrl ?? "").trim();
  const tiktokInput = (input.tiktokVideoUrl ?? "").trim();
  if (options.tiktokOnly && r2Input) {
    return { ok: false, code: "SCOUT_R2_UPLOADS_DISABLED", error: SCOUT_R2_UPLOADS_DISABLED_MESSAGE };
  }
  if (options.tiktokOnly && current.videoUrl && input.tiktokVideoUrl === undefined) {
    return { ok: false, code: "SCOUT_R2_UPLOADS_DISABLED", error: SCOUT_R2_UPLOADS_DISABLED_MESSAGE };
  }
  if (r2Input && tiktokInput) return { ok: false, code: "MEDIA_CONFLICT", error: MEDIA_CONFLICT_MESSAGE };

  let videoUrl = current.videoUrl;
  let tiktokVideoId = current.tiktokVideoId;
  let tiktokVideoUrl = current.tiktokVideoUrl;

  if (input.videoUrl !== undefined) {
    videoUrl = r2Input;
    if (r2Input) {
      tiktokVideoId = null;
      tiktokVideoUrl = null;
    }
  }
  if (input.tiktokVideoUrl !== undefined) {
    if (tiktokInput) {
      const resolved = await resolveTikTokVideo(tiktokInput, fetchImpl);
      if (!resolved.ok) return { ok: false, code: "TIKTOK_LINK_INVALID", error: resolved.error };
      tiktokVideoId = resolved.videoId;
      tiktokVideoUrl = resolved.videoUrl;
      videoUrl = "";
    } else {
      tiktokVideoId = null;
      tiktokVideoUrl = null;
    }
  }

  if (!videoUrl && !tiktokVideoId) return { ok: false, code: "MEDIA_REQUIRED", error: MEDIA_REQUIRED_MESSAGE };
  return { ok: true, patch: { videoUrl, tiktokVideoId, tiktokVideoUrl } };
}
