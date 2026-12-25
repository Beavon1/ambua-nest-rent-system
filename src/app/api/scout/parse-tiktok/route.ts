import type { NextRequest } from "next/server";
import { handleParseTikTok } from "@/lib/marketplace/parse-tiktok-server";

export const dynamic = "force-dynamic";

/**
 * POST /api/scout/parse-tiktok — preview-only: resolve a TikTok link via
 * oEmbed and return the caption-parsed listing fields without saving.
 * Publishing remains `POST /api/scout/listings` (the marketplace create
 * handler, with the full Anti-Scam Audit Gate).
 */
export async function POST(request: NextRequest) {
  return handleParseTikTok(request);
}
