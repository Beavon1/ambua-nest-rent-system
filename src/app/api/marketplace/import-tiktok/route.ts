import type { NextRequest } from "next/server";
import { handleImportTikTok } from "@/lib/marketplace/import-tiktok-server";

export const dynamic = "force-dynamic";

/**
 * POST /api/marketplace/import-tiktok — download a TikTok post's clean MP4 and
 * store it in the marketplace bucket, returning `videoUrl` (native player),
 * `coverUrl` and the caption-parsed listing fields.
 *
 * Nothing is saved here: the Agent Workspace form attaches the returned
 * `videoUrl` like a manual upload and publishing stays
 * `POST /api/marketplace/listings` (Anti-Scam Audit Gate included).
 * `/api/scout/import-tiktok` shares the same handler for scout sessions.
 */
export async function POST(request: NextRequest) {
  return handleImportTikTok(request);
}
