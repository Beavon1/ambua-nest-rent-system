import type { NextRequest } from "next/server";
import { DELETE as marketplaceDELETE, GET as marketplaceGET, PATCH as marketplacePATCH } from "@/app/api/marketplace/listings/[id]/route";

export const dynamic = "force-dynamic";

type ListingContext = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: ListingContext) {
  return marketplaceGET(request, context);
}

export async function PATCH(request: NextRequest, context: ListingContext) {
  return marketplacePATCH(request, context);
}

export async function DELETE(request: NextRequest, context: ListingContext) {
  return marketplaceDELETE(request, context);
}
