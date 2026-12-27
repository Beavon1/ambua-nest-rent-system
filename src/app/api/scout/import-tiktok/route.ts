import type { NextRequest } from "next/server";
import { handleImportTikTok } from "@/lib/marketplace/import-tiktok-server";

export const dynamic = "force-dynamic";

/**
 * POST /api/scout/import-tiktok — the Scout Portal's TikTok import.
 *
 * Same handler as `/api/marketplace/import-tiktok`; it lives under
 * `/api/scout` because the edge keeps scout-only sessions off
 * `/api/marketplace/*` promotion paths. Publishing stays
 * `POST /api/scout/listings` (the marketplace create handler, full audit).
 */
export async function POST(request: NextRequest) {
  return handleImportTikTok(request);
}
