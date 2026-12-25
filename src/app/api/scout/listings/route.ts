import type { NextRequest } from "next/server";
import { GET as marketplaceGET, POST as marketplacePOST } from "@/app/api/marketplace/listings/route";

export const dynamic = "force-dynamic";

// Explicit wrappers keep Next.js route-segment config local and statically
// analyzable while sharing the marketplace's guards and audit pipeline.
export async function GET(request: NextRequest) {
  return marketplaceGET(request);
}

export async function POST(request: NextRequest) {
  return marketplacePOST(request);
}
