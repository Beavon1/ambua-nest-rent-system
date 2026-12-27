import { NextRequest } from "next/server";
import { withViewingBookingDatabaseReady } from "@/db/bootstrap";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { internalError } from "@/lib/marketplace/admin-errors";
import { listViewingBookings } from "@/lib/marketplace/viewing-bookings-server";

export const dynamic = "force-dynamic";

/** GET /api/marketplace/admin/viewing-bookings?scope=active|all — every viewing booking (platform admin only). */
export async function GET(request: NextRequest) {
  try {
    return await withViewingBookingDatabaseReady(async () => {
      const { denied } = await requireMarketplaceAdmin(request);
      if (denied) return denied;
      const scope = request.nextUrl.searchParams.get("scope") === "all" ? "all" : "active";
      const bookings = await listViewingBookings({ scope });
      return Response.json({ bookings });
    });
  } catch (error) {
    return internalError(error);
  }
}
