import type { NextRequest } from "next/server";
import { handleParseTikTok } from "@/lib/marketplace/parse-tiktok-server";

export const dynamic = "force-dynamic";

/**
 * POST /api/marketplace/parse-tiktok — preview-only: resolve a TikTok link
 * via oEmbed and return the caption-parsed listing fields without saving.
 * Publishing remains `POST /api/marketplace/listings` (Anti-Scam Audit Gate
 * included). `/api/scout/parse-tiktok` shares the same handler so scout-only
 * sessions (which the edge keeps off `/api/marketplace/*` promotion paths)
 * can preview from the Scout Portal too.
 */
export async function POST(request: NextRequest) {
  return handleParseTikTok(request);
}
