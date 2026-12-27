import type { NextRequest } from "next/server";
import { handleParseTikTok } from "@/lib/marketplace/parse-tiktok-server";

export const dynamic = "force-dynamic";

/**
 * POST /api/marketplace/parse-tiktok — "Auto-fill from TikTok caption":
 * resolve a TikTok link (`tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com`) and
 * return its video id plus the caption-parsed listing fields (title, unit
 * type, rent, area, landmark) without saving anything and without touching
 * object storage.
 *
 * The New Video Listing form attaches the pasted `tiktokVideoUrl` directly
 * to the listing, so any account can publish with the TikTok walkthrough
 * alone (`videoUrl` stays empty); the public feed renders TikTok's embed
 * player for it. Publishing remains `POST /api/marketplace/listings`
 * (Anti-Scam Audit Gate included). `/api/scout/parse-tiktok` shares the same
 * handler so scout-backed sessions can preview from the Scout Portal too.
 */
export async function POST(request: NextRequest) {
  return handleParseTikTok(request);
}
