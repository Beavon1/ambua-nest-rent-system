import { NextRequest } from "next/server";
import { z } from "zod";
import { withViewingBookingDatabaseReady } from "@/db/bootstrap";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { resolveMarketplaceActor } from "@/lib/marketplace/server";
import { normalizeViewingBookingPortalStatus } from "@/lib/marketplace/viewing-bookings";
import {
  getViewingBookingById,
  setViewingBookingStatus,
} from "@/lib/marketplace/viewing-bookings-server";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  status: z.string().trim().max(40).optional(),
  action: z.string().trim().max(40).optional(),
});

/**
 * PATCH /api/scout/viewing-bookings/[id] — one-tap portal controls:
 * `confirmed` (scout confirmed with the client), `viewed` (viewing done,
 * flag clears) and `cancelled` / `reset` ("Cancelled - Reset Listing": flag
 * clears immediately and the next backup inquiry is promoted). Only the
 * booking's assigned scout/agent — or the platform admin — may act.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withViewingBookingDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["admin", "scout_only"], "update viewing bookings");
    if (denied) return denied;

    const { id } = await context.params;
    const booking = await getViewingBookingById(id);
    if (!booking) return Response.json({ error: "Viewing booking not found.", code: "NOT_FOUND" }, { status: 404 });

    const resolved = await resolveMarketplaceActor(actor);
    if (!resolved.isPlatformAdmin && (!resolved.agent || resolved.agent.id !== booking.agentId)) {
      return Response.json({ error: "Forbidden: you can only manage bookings on your own listings.", code: "FORBIDDEN" }, { status: 403 });
    }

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
        summary: `${booking.listingCode} booking ${status}${status === "cancelled" ? " — listing reset for backup inquiries" : ""}`,
        before: { status: booking.status },
        after: { status, listingCode: booking.listingCode, isBackup: booking.isBackup },
        ip: request.headers.get("x-forwarded-for") ?? "",
        userAgent: request.headers.get("user-agent") ?? "",
      });
    } catch (auditError) {
      console.error("viewing_booking status audit failed", auditError);
    }
    return Response.json({ booking: updated });
  });
}
