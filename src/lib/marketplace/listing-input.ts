/** Shared listing payload validation for create + edit routes (server only). */
import { z } from "zod";
import { getR2Config, headR2Object, isOurMediaUrl, keyFromPublicUrl, MAX_UPLOAD_BYTES } from "./r2";

const httpsUrl = z.string().trim().url().max(600).refine((value) => value.startsWith("https://"), "Media links must be https");

export const listingInputSchema = z.object({
  title: z.string().trim().min(4).max(140),
  description: z.string().trim().max(2000).optional().default(""),
  unitType: z.string().trim().max(40),
  eldoretArea: z.string().trim().max(40),
  monthlyRentKes: z.coerce.number().int().min(1000).max(2_000_000),
  depositKes: z.coerce.number().int().min(0).max(5_000_000).optional().default(0),
  /** R2 walkthrough. Either this OR `tiktokVideoUrl` is set (checked in the route). */
  videoUrl: z.union([httpsUrl, z.literal("")]).optional(),
  /** Pasted TikTok video link; parsed + resolved on the server, never trusted as-is. */
  tiktokVideoUrl: z.string().trim().max(600).optional(),
  thumbnailUrl: httpsUrl.optional().or(z.literal("")).default(""),
  photoUrls: z.array(httpsUrl).max(12).optional().default([]),
  amenities: z.array(z.string().trim().min(1).max(40)).max(20).optional().default([]),
  availabilityStatus: z.enum(["available", "reserved", "taken"]).optional().default("available"),
});

export type ListingInput = z.infer<typeof listingInputSchema>;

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
