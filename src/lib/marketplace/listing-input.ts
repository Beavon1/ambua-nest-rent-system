/** Shared listing payload validation for create + edit routes (server only). */
import { z } from "zod";
import { MAX_VIEWING_FEE_KES } from "./listing-copy";
import { MANAGED_BY_VALUES } from "../property-management";
import { ALLOWED_UPLOAD_TYPES, getR2Config, headR2Object, isOurMediaUrl, keyFromPublicUrl, MAX_UPLOAD_BYTES } from "./r2";
import { detectVideoMagic, isOwnedMediaKey } from "./video-first";
import { VISIBILITY_SCOPES } from "./visibility";

const httpsUrl = z.string().trim().url().max(600).refine((value) => value.startsWith("https://"), "Media links must be https");

export const listingInputSchema = z.object({
  title: z.string().trim().min(4).max(140),
  description: z.string().trim().max(2000).optional().default(""),
  unitType: z.string().trim().max(40),
  eldoretArea: z.string().trim().max(40),
  /** Optional location overrides; routes default them from the scout profile. */
  county: z.string().trim().max(80).optional(),
  city: z.string().trim().max(80).optional(),
  /** Per-listing contact overrides, normalized and audited by the server. */
  callPhone: z.string().trim().max(30).optional(),
  whatsappPhone: z.string().trim().max(30).optional(),
  monthlyRentKes: z.coerce.number().int().min(1000).max(2_000_000),
  depositKes: z.coerce.number().int().min(0).max(5_000_000).optional().default(0),
  /**
   * Optional upfront viewing fee in KES. `null` = "Viewing fee charges apply"
   * without a fixed figure. Routes normalise the raw input with
   * `parseViewingFeeKes()` first, so a negative/non-numeric amount answers 422
   * with a field-level message instead of a generic 400.
   */
  viewingFeeKes: z.number().int().min(0).max(MAX_VIEWING_FEE_KES).nullable().optional().default(null),
  /** R2 walkthrough. Either this OR `tiktokVideoUrl` is set (checked in the route). */
  videoUrl: z.union([httpsUrl, z.literal("")]).optional(),
  /** Pasted TikTok video link; parsed + resolved on the server, never trusted as-is. */
  tiktokVideoUrl: z.string().trim().max(600).optional(),
  thumbnailUrl: httpsUrl.optional().or(z.literal("")).default(""),
  photoUrls: z.array(httpsUrl).max(12).optional().default([]),
  amenities: z.array(z.string().trim().min(1).max(40)).max(20).optional().default([]),
  availabilityStatus: z.enum(["available", "reserved", "taken"]).optional().default("available"),
  /** Who manages the property: `AGENT` (default) or `LANDLORD`. */
  managedBy: z.enum(MANAGED_BY_VALUES).optional().default("AGENT"),
  /** Canonical uppercase category; routes fall back to the unit_type mapping. */
  unitCategory: z.string().trim().max(40).optional(),
  /** Alias of `tiktokVideoUrl` (spec `tiktok_url`); resolved + canonicalised server-side. */
  tiktokUrl: z.string().trim().max(600).optional(),
  /** Server-derived on write (`VIDEO` when a walkthrough exists). */
  mediaKind: z.enum(["VIDEO", "IMAGE"]).optional(),
  /** `VERIFIED_SCOUTS` | `PUBLIC` (default) | `PRIVATE`. */
  visibilityScope: z.enum(VISIBILITY_SCOPES).optional(),
  /** Explicit publish intent; `false` saves a draft. */
  publish: z.boolean().optional(),
  /** Save an incomplete draft (may lack a verified uploaded video). */
  draft: z.boolean().optional(),
  /**
   * `true` when `videoUrl` is the MP4 that `/api/(scout|marketplace)/import-tiktok`
   * downloaded from this listing's own TikTok link into the caller's bucket
   * namespace. The routes re-verify the object (our bucket, the caller's
   * `listings/<agentId>/…` key, existence, size, MP4 magic bytes) before the
   * flag unlocks anything, so it only ever permits a walkthrough we stored.
   */
  tiktokImport: z.boolean().optional(),
  /** Declared walkthrough duration in seconds; validated against the 300 s cap. */
  videoDurationSeconds: z.coerce.number().optional(),
});

export type ListingInput = z.infer<typeof listingInputSchema>;

/**
 * PATCH must not reapply CREATE defaults. In particular, an omitted description
 * or photo list means "leave unchanged", not an empty value.
 */
export const listingPatchSchema = listingInputSchema.partial().extend({
  description: listingInputSchema.shape.description.removeDefault().optional(),
  depositKes: listingInputSchema.shape.depositKes.removeDefault().optional(),
  /** Omitted means "keep the stored fee"; an explicit `null` clears it. */
  viewingFeeKes: listingInputSchema.shape.viewingFeeKes.removeDefault().optional(),
  thumbnailUrl: listingInputSchema.shape.thumbnailUrl.removeDefault().optional(),
  photoUrls: listingInputSchema.shape.photoUrls.removeDefault().optional(),
  amenities: listingInputSchema.shape.amenities.removeDefault().optional(),
  availabilityStatus: listingInputSchema.shape.availabilityStatus.removeDefault().optional(),
  /** Omitted means "keep the stored value"; without removeDefault() an edit would reset it to AGENT. */
  managedBy: listingInputSchema.shape.managedBy.removeDefault().optional(),
});

function imageMagicOk(bytes: Uint8Array): boolean {
  // JPEG starts FF D8 FF; WebP is RIFF....WEBP.
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  if (bytes.length >= 12) {
    const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    return riff === "RIFF" && webp === "WEBP";
  }
  return false;
}

/**
 * Media must live in our R2 bucket (no hot-linking) and, when the bucket is
 * reachable, must really exist with a size inside the limits, a content type
 * on the allowlist, magic bytes matching the declared kind, and — when the
 * owning scout is known — an object key inside that scout's namespace.
 * Fail-closed when storage is configured. Returns an error message, or null
 * when the URL is acceptable.
 */
export async function verifyMediaUrl(
  url: string,
  kind: "video" | "image",
  agentId?: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  if (!url) return null;
  const config = getR2Config();
  if (!config.configured) {
    // Storage not provisioned yet (local/dev): accept any https URL.
    return null;
  }
  if (!isOurMediaUrl(url, config)) return `Media must be uploaded through the portal (${config.publicUrl}).`;
  const key = keyFromPublicUrl(url, config);
  if (agentId && !isOwnedMediaKey(key, agentId)) {
    return "That file belongs to another scout account. Upload your own walkthrough through the portal.";
  }
  const head = await headR2Object(config, key, fetchImpl).catch(() => ({ exists: false, contentLength: 0, contentType: "" }));
  if (!head.exists) return "The uploaded file could not be found. Upload it again.";
  if (head.contentLength > MAX_UPLOAD_BYTES[kind]) return `${kind === "video" ? "Video" : "Photo"} is larger than allowed.`;
  const declaredType = (head.contentType ?? "").toLowerCase().split(";")[0].trim();
  const allowedTypes = Object.keys(ALLOWED_UPLOAD_TYPES[kind]);
  if (
    declaredType &&
    !allowedTypes.includes(declaredType) &&
    declaredType !== "application/octet-stream" &&
    declaredType !== "binary/octet-stream"
  ) {
    return `That ${kind} type (${declaredType}) is not allowed. Allowed: ${allowedTypes.join(", ")}.`;
  }
  // Magic-byte sniff of the first bytes via a Range request (fail closed).
  try {
    const response = await fetchImpl(url, {
      headers: { Range: "bytes=0-15" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok && response.status !== 206) {
      return "The uploaded file could not be verified. Upload it again.";
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (kind === "video") {
      if (!detectVideoMagic(bytes)) return "That file does not look like a valid video (MP4, WebM or MOV). Upload the walkthrough again.";
    } else if (!imageMagicOk(bytes)) {
      return "That file does not look like a valid photo (JPG or WebP). Upload it again.";
    }
  } catch {
    return "The uploaded file could not be verified. Upload it again.";
  }
  return null;
}

/**
 * Strict verification for a **platform-imported** walkthrough/cover.
 *
 * Stricter than `verifyMediaUrl` in one important way: storage must be
 * configured. `verifyMediaUrl` deliberately accepts any https URL in local/dev
 * when R2 is unset (so the portal still works before the bucket exists); that
 * leniency must never let a scout-only account claim a random URL as an
 * "imported" video, because the TikTok importer itself cannot run without a
 * configured bucket.
 *
 * Returns an error message, or null when the object is ours, in the caller's
 * namespace, exists, and passes the MIME/size/magic-byte checks.
 */
export async function verifyPlatformImportedMedia(
  url: string,
  kind: "video" | "image",
  agentId: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  const value = (url ?? "").trim();
  if (!value) return null;
  const config = getR2Config();
  if (!config.configured) {
    return "Imported media storage is not configured on this server yet. Paste the TikTok link and upload the video manually.";
  }
  if (!isOurMediaUrl(value, config)) {
    return "Imported media must be stored by Ambua Nest Realty. Tap Auto-fill & import video again, or upload the video manually.";
  }
  const key = keyFromPublicUrl(value, config);
  if (!isOwnedMediaKey(key, agentId)) {
    return "That imported file belongs to another scout account. Import your own TikTok video again.";
  }
  return verifyMediaUrl(value, kind, agentId, fetchImpl);
}
