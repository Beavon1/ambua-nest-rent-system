/**
 * Video-first publish gate + upload integrity helpers (growth spec §2).
 *
 * Publishing (or linking TikTok to a listing that will go live) requires a
 * *verified uploaded* walkthrough video: an R2 object URL that passed the
 * server-side existence/size/content-type/magic-byte checks and whose object
 * key is owned by the publishing scout (`listings/<agentId>/…`). A TikTok
 * link alone never satisfies the gate for R2-capable (manager/admin)
 * accounts — it may be saved on an incomplete draft and linked once the
 * uploaded video exists. `scout_only` accounts keep their existing
 * TikTok-only pathway because R2 uploads are disabled for them server-side
 * (`SCOUT_R2_UPLOADS_DISABLED` in `listing-media.ts`); routes therefore pass
 * `requireUploadedVideo` only for non-scout accounts.
 */

/** Longest accepted declared walkthrough duration (phones shoot ~60–90 s). */
export const MAX_WALKTHROUGH_SECONDS = 300;

export const VIDEO_FIRST_REQUIRED_MESSAGE =
  "Video-first: upload and verify a walkthrough video first, then publish or link TikTok. You can save this as a draft and finish the video later.";

export interface VideoFirstGateInput {
  /** Save as an incomplete draft instead of publishing. */
  draft?: boolean;
  /** Explicit publish intent. `false` behaves like a draft. */
  publish?: boolean;
  videoUrl?: string | null;
  tiktokVideoUrl?: string | null;
  tiktokVideoId?: string | null;
  /**
   * Server-side verification result for the uploaded object (exists, size
   * and content-type inside limits, magic bytes match, key owned by the
   * scout). Must be explicitly `true` — unknown/unverified uploads block.
   */
  uploadedVideoVerified?: boolean;
}

export type VideoFirstGateDecision =
  | { allowed: true; mode: "publish" }
  | { allowed: true; mode: "draft" }
  | { allowed: false; code: "VIDEO_FIRST_REQUIRED"; error: string };

/** Pure publish gate. Drafts always pass; publishing needs a verified upload. */
export function evaluateVideoFirstGate(input: VideoFirstGateInput): VideoFirstGateDecision {
  if (input.draft || input.publish === false) return { allowed: true, mode: "draft" };
  const hasUpload = Boolean((input.videoUrl ?? "").trim());
  const hasTikTok = Boolean(input.tiktokVideoId || (input.tiktokVideoUrl ?? "").trim());
  if (hasUpload && input.uploadedVideoVerified === true) return { allowed: true, mode: "publish" };
  if (hasUpload && hasTikTok) {
    return {
      allowed: false,
      code: "VIDEO_FIRST_REQUIRED",
      error: "Use either the verified uploaded video or the TikTok link for this listing, not both.",
    };
  }
  if (hasUpload) {
    return {
      allowed: false,
      code: "VIDEO_FIRST_REQUIRED",
      error:
        "That uploaded video could not be verified (ownership, size or file-type check failed). Upload it again through the portal, then publish.",
    };
  }
  if (hasTikTok) {
    return {
      allowed: false,
      code: "VIDEO_FIRST_REQUIRED",
      error:
        "TikTok can only be linked after a verified uploaded walkthrough video exists. Upload the video first, or save this as a draft.",
    };
  }
  return { allowed: false, code: "VIDEO_FIRST_REQUIRED", error: VIDEO_FIRST_REQUIRED_MESSAGE };
}

/** Declared-duration guard for presigned uploads (server cannot probe R2 bytes). */
export function validateVideoDurationSeconds(
  durationSeconds: unknown
): { ok: true; durationSeconds: number | null } | { ok: false; error: string } {
  if (durationSeconds == null || durationSeconds === "") return { ok: true, durationSeconds: null };
  const value = Number(durationSeconds);
  if (!Number.isFinite(value) || value <= 0) {
    return { ok: false, error: "Video duration must be a positive number of seconds." };
  }
  if (value > MAX_WALKTHROUGH_SECONDS) {
    return {
      ok: false,
      error: `Walkthrough videos are limited to ${MAX_WALKTHROUGH_SECONDS} seconds. Please trim the video and upload again.`,
    };
  }
  return { ok: true, durationSeconds: Math.round(value) };
}

export type DetectedVideoKind = "mp4" | "mov" | "webm";

/**
 * Magic-byte sniffing for the first bytes of an uploaded file. MP4/MOV carry
 * an `ftyp` box at offset 4 (brand `qt  ` = QuickTime/MOV); WebM starts with
 * the EBML header `1A 45 DF A3`. Returns null for anything else (renamed
 * executables, HTML, archives…).
 */
export function detectVideoMagic(bytes: Uint8Array | null | undefined): DetectedVideoKind | null {
  if (!bytes || bytes.length < 8) return null;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "webm";
  const boxType = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  if (boxType === "ftyp" || boxType === "styp") {
    const brand = bytes.length >= 12 ? String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) : "";
    return brand === "qt  " ? "mov" : "mp4";
  }
  return null;
}

/** True when an R2 object key belongs to the given scout's upload namespace. */
export function isOwnedMediaKey(key: string, agentId: string | null | undefined): boolean {
  const safeAgent = (agentId ?? "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeAgent || !key) return false;
  return key.startsWith(`listings/${safeAgent}/`);
}

/** Stored `media_kind`: VIDEO when any walkthrough video exists, else IMAGE. */
export function deriveMediaKind(input: {
  videoUrl?: string | null;
  tiktokVideoId?: string | null;
  tiktokVideoUrl?: string | null;
}): "VIDEO" | "IMAGE" {
  return Boolean(input.videoUrl?.trim() || input.tiktokVideoId || input.tiktokVideoUrl?.trim())
    ? "VIDEO"
    : "IMAGE";
}
