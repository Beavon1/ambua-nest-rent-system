import type { NextRequest } from "next/server";
import { handleParseTikTok } from "@/lib/marketplace/parse-tiktok-server";

export const dynamic = "force-dynamic";

/**
 * POST /api/marketplace/parse-tiktok — caption-only preview: resolve a TikTok
 * link via oEmbed and return the caption-parsed listing fields without saving.
 * The New Video Listing form uses `POST /api/marketplace/import-tiktok`
 * instead, which also extracts the clean MP4 into our bucket so the
 * walkthrough plays in the native website player.
 * Publishing remains `POST /api/marketplace/listings` (Anti-Scam Audit Gate
 * included). `/api/scout/parse-tiktok` shares the same handler so scout-only
 * sessions (which the edge keeps off `/api/marketplace/*` promotion paths)
 * can preview from the Scout Portal too.
 */
export async function POST(request: NextRequest) {
  return handleParseTikTok(request);
}
