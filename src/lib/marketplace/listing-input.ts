/** Shared listing payload validation for create + edit routes (server only). */
import { z } from "zod";
import { MAX_VIEWING_FEE_KES } from "./listing-copy";
import { MANAGED_BY_VALUES } from "../property-management";
import { getR2Config, headR2Object, isOurMediaUrl, keyFromPublicUrl, MAX_UPLOAD_BYTES } from "./r2";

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

/**
 * Media must live in our R2 bucket (no hot-linking) and, when the bucket is
 * reachable, must really exist with a size inside the limits.
 * Returns an error message, or null when the URL is acceptable.
 */
export async function verifyMediaUrl(url: string, kind: "video" | "image"): Promise<string | null> {
  if (!url) return null;
  const config = getR2Config();
  if (!config.configured) {
    // Storage not provisioned yet (local/dev): accept any https URL.
    return null;
  }
  if (!isOurMediaUrl(url, config)) return `Media must be uploaded through the portal (${config.publicUrl}).`;
  const key = keyFromPublicUrl(url, config);
  const head = await headR2Object(config, key).catch(() => ({ exists: false, contentLength: 0, contentType: "" }));
  if (!head.exists) return "The uploaded file could not be found. Upload it again.";
  if (head.contentLength > MAX_UPLOAD_BYTES[kind]) return `${kind === "video" ? "Video" : "Photo"} is larger than allowed.`;
  return null;
}
