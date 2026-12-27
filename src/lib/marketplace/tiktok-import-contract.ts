/**
 * Shared contract for the TikTok → native MP4 import flow.
 *
 * Client-safe (types + copy only): the New Video Listing form in the Agent
 * Workspace and the Post Unit form in the Scout Portal import both this module
 * and the pure caption parser, so the endpoints, progress copy and response
 * shape can never drift between the two forms and the server handlers.
 *
 * Flow:
 *   1. The user pastes any TikTok link (`tiktok.com`, `vm.tiktok.com`,
 *      `vt.tiktok.com`) and taps "Auto-fill & import video".
 *   2. `POST /api/marketplace/import-tiktok` (agents) or
 *      `POST /api/scout/import-tiktok` (scouts) resolves the video, downloads
 *      the clean watermark-free MP4 + cover, stores both in the same R2 bucket
 *      as `POST /api/marketplace/uploads/presign`, and parses the caption.
 *   3. The form attaches the returned `videoUrl` exactly like a manual upload,
 *      so the public feed plays the native MP4 (no TikTok iframe chrome) and
 *      "Publish listing" satisfies the video-first gate immediately.
 *
 * Guardrails baked into the contract: the viewing fee is never auto-filled
 * from TikTok (`viewingFeeKes` is always `null` here), and no payment details
 * (till numbers, personal names) ride along in any field.
 */
import type { ParsedTikTokCaption } from "./caption-parser";
import type { UnitType } from "./constants";

/** Import endpoints, one per portal (scouts are edge-scoped to `/api/scout/*`). */
export const TIKTOK_IMPORT_ENDPOINTS = {
  marketplace: "/api/marketplace/import-tiktok",
  scout: "/api/scout/import-tiktok",
} as const;

/** Button label next to the TikTok URL field in both listing forms. */
export const TIKTOK_IMPORT_BUTTON = "Auto-fill & import video";

/** Progress state shown while the MP4 is extracted and stored. */
export const TIKTOK_IMPORT_PROGRESS = "Extracting and importing video...";

/** Shown once the MP4 is stored and attached to the listing form. */
export const TIKTOK_IMPORT_SUCCESS =
  "Walkthrough video imported — it will play in the website player (no TikTok iframe).";

/** Honest fallback when TikTok will not hand over the MP4. */
export const TIKTOK_IMPORT_FALLBACK_HINT =
  "If TikTok will not share this video, switch to Upload video and attach the MP4 from your phone gallery.";

/** Guardrail copy: fees are the scout's decision, never the caption's. */
export const TIKTOK_IMPORT_FEE_NOTE =
  "The viewing fee is never auto-filled from TikTok. Enter one yourself if you want it shown on the public card.";

/** One pre-fillable listing field set, mirrored flat for the forms. */
export interface TikTokImportFields {
  title: string;
  unitType: UnitType | null;
  monthlyRentKes: number | null;
  depositKes: number | null;
  /** Always `null` for an import — viewing fees are never auto-populated. */
  viewingFeeKes: null;
  estate: string;
  eldoretArea: ParsedTikTokCaption["eldoretArea"];
  landmark: string;
}

/** Successful import response (`ok: true`). */
export interface TikTokImportResponse {
  ok: true;
  /** Canonical TikTok post the MP4 came from (kept for provenance + audit). */
  tiktokVideoUrl: string;
  tiktokVideoId: string;
  handle: string;
  authorHandle: string;
  authorName: string;
  caption: string;
  /** Public URL of the stored, watermark-free MP4 in our object storage. */
  videoUrl: string;
  /** Object key (`listings/<agentId>/<yyyy>/<mm>/video-<random>.mp4`). */
  videoKey: string;
  videoBytes: number;
  durationSeconds: number | null;
  /** Public URL of the stored cover thumbnail (`""` when it could not be kept). */
  coverUrl: string;
  coverKey: string;
  parsed: ParsedTikTokCaption;
  fields: TikTokImportFields;
  title: string;
  unitType: UnitType | null;
  monthlyRentKes: number | null;
  depositKes: number | null;
  viewingFeeKes: null;
  estate: string;
  eldoretArea: ParsedTikTokCaption["eldoretArea"];
  landmark: string;
  missingFields: string[];
  /** Non-fatal notes (cover skipped, caption fallbacks, …). */
  warnings: string[];
  /** Ready-to-show sentence for the form's progress/status line. */
  message: string;
}

/** Media the form attaches to the listing once the import succeeds. */
export interface ImportedTikTokMedia {
  videoUrl: string;
  videoKey: string;
  coverUrl: string;
  coverKey: string;
  durationSeconds: number | null;
}
