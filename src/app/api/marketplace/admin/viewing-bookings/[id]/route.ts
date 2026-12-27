import { NextRequest } from "next/server";
import { z } from "zod";
import { withViewingBookingDatabaseReady } from "@/db/bootstrap";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { internalError } from "@/lib/marketplace/admin-errors";
import { writeAuditLog } from "@/lib/audit";
import { normalizeViewingBookingPortalStatus } from "@/lib/marketplace/viewing-bookings";
import {
  getViewingBookingById,
  setViewingBookingStatus,
} from "@/lib/marketplace/viewing-bookings-server";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  status: z.string().trim().max(40).optional(),
  action: z.string().trim().max(40).optional(),
});

/**
 * PATCH /api/marketplace/admin/viewing-bookings/[id] — platform-admin copy of
 * the scout status controls (Confirmed / Viewed / Cancelled - Reset Listing).
 * Cancelling resets the listing flag and promotes the next backup inquiry.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    return await withViewingBookingDatabaseReady(async () => {
      const body = await request.json().catch(() => null);
      const { actor, denied } = await requireMarketplaceAdmin(request, body);
      if (denied) return denied;

      const { id } = await context.params;
      const booking = await getViewingBookingById(id);
      if (!booking) return Response.json({ error: "Viewing booking not found.", code: "NOT_FOUND" }, { status: 404 });

      const parsed = patchSchema.safeParse(body);
      if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
      const status = normalizeViewingBookingPortalStatus(parsed.data.status ?? parsed.data.action);
      if (!status) {
        return Response.json({ error: "Choose a status: confirmed, viewed or cancelled (reset listing).", code: "STATUS_INVALID" }, { status: 400 });
      }

      const updated = await setViewingBookingStatus(id, status);
      if (!updated) return Response.json({ error: "Viewing booking not found.", code: "NOT_FOUND" }, { status: 404 });
      try {
        await writeAuditLog({
          agencyId: actor.agencyId,
          actor,
          action: `viewing_booking.${status}`,
          entityType: "viewing_booking",
          entityId: id,
          summary: `${booking.listingCode} booking ${status} (admin)`,
          before: { status: booking.status },
          after: { status, listingCode: booking.listingCode, isBackup: booking.isBackup },
          ip: request.headers.get("x-forwarded-for") ?? "",
          userAgent: request.headers.get("user-agent") ?? "",
        });
      } catch (auditError) {
        console.error("viewing_booking admin audit failed", auditError);
      }
      return Response.json({ booking: updated });
    });
  } catch (error) {
    return internalError(error);
  }
}
