/**
 * Listing media planner (pure apart from the injectable TikTok resolver).
 *
 * A walkthrough is EITHER an uploaded R2 video OR a TikTok video — never both,
 * never neither. Both the create and edit routes call this so the rule lives in
 * one place. Input `undefined` means "leave unchanged" (PATCH semantics).
 *
 * A plain TikTok link on its own is a complete walkthrough for every
 * account (manager, admin and scout): the planner resolves it to
 * `tiktokVideoId` + canonical `tiktokVideoUrl` and clears `videoUrl`, so the
 * DB single-media constraint stays valid and the public feed renders
 * TikTok's embed player. No R2 storage or uploaded MP4 is required.
 *
 * The one exception is a **platform-imported TikTok video**
 * (`platformImportedVideo: true`): `/api/(scout|marketplace)/import-tiktok`
 * downloads the post's clean MP4 into the agent's own bucket namespace, so the
 * listing carries BOTH the stored `videoUrl` (which the website player streams
 * natively) AND the canonical TikTok link (attribution + Anti-Scam Audit). The
 * routes only set that flag after re-verifying the object (our bucket, the
 * agent's namespace, exists, MP4 magic bytes), so it can never smuggle in an
 * arbitrary URL. Manual uploads keep the strict one-or-the-other rule.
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

export type ListingMediaErrorCode =
  | "MEDIA_CONFLICT"
  | "MEDIA_REQUIRED"
  | "TIKTOK_LINK_INVALID"
  | "SCOUT_R2_UPLOADS_DISABLED"
  | "VIDEO_FIRST_REQUIRED";

export interface ListingMediaOptions {
  /** scout_only accounts may use TikTok only; no R2 video or upload pivot. */
  tiktokOnly?: boolean;
  /**
   * Legacy video-first flag, kept for caller compatibility. A walkthrough is
   * still required to publish, but a resolved TikTok video satisfies it just
   * like a verified upload — a TikTok link alone is never rejected on R2
   * grounds, for any account type.
   */
  requireUploadedVideo?: boolean;
  /** Allow saving an incomplete draft with no walkthrough at all. */
  allowDraft?: boolean;
  /**
   * `videoUrl` is a walkthrough the platform imported from this listing's own
   * TikTok post into the agent's namespace (verified by the route). Permits
   * that stored MP4 to coexist with the canonical TikTok link, and lets
   * scout_only accounts publish an imported walkthrough.
   */
  platformImportedVideo?: boolean;
}

export const VIDEO_FIRST_REQUIRED_MESSAGE =
  "Video-first: add a walkthrough before publishing — paste a valid TikTok video link or upload a walkthrough video. Save as a draft if the video is not ready yet.";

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
  const importedVideo = options.platformImportedVideo === true && Boolean(r2Input);
  if (options.tiktokOnly && r2Input && !importedVideo) {
    return { ok: false, code: "SCOUT_R2_UPLOADS_DISABLED", error: SCOUT_R2_UPLOADS_DISABLED_MESSAGE };
  }
  if (options.tiktokOnly && current.videoUrl && input.tiktokVideoUrl === undefined && !importedVideo) {
    return { ok: false, code: "SCOUT_R2_UPLOADS_DISABLED", error: SCOUT_R2_UPLOADS_DISABLED_MESSAGE };
  }
  if (r2Input && tiktokInput && !importedVideo) {
    return { ok: false, code: "MEDIA_CONFLICT", error: MEDIA_CONFLICT_MESSAGE };
  }

  let videoUrl = current.videoUrl;
  let tiktokVideoId = current.tiktokVideoId;
  let tiktokVideoUrl = current.tiktokVideoUrl;

  if (input.videoUrl !== undefined) {
    videoUrl = r2Input;
    if (r2Input && !importedVideo) {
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
      // An imported walkthrough keeps its stored MP4; a plain TikTok link
      // still clears any R2 video (one walkthrough per listing).
      if (!importedVideo) videoUrl = "";
    } else {
      tiktokVideoId = null;
      tiktokVideoUrl = null;
    }
  }

  // A resolved TikTok video satisfies the video-first gate on its own (with
  // `videoUrl` empty) for every account — no R2 upload is required. The
  // legacy flag only rejects a publish with no walkthrough at all.
  if (options.requireUploadedVideo && !videoUrl && !tiktokVideoId) {
    return { ok: false, code: "VIDEO_FIRST_REQUIRED", error: VIDEO_FIRST_REQUIRED_MESSAGE };
  }
  if (!videoUrl && !tiktokVideoId) {
    if (options.allowDraft) return { ok: true, patch: { videoUrl, tiktokVideoId, tiktokVideoUrl } };
    return { ok: false, code: "MEDIA_REQUIRED", error: MEDIA_REQUIRED_MESSAGE };
  }
  return { ok: true, patch: { videoUrl, tiktokVideoId, tiktokVideoUrl } };
}
