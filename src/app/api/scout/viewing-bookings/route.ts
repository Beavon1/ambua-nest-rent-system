import { NextRequest } from "next/server";
import { withViewingBookingDatabaseReady } from "@/db/bootstrap";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { resolveMarketplaceActor } from "@/lib/marketplace/server";
import { listViewingBookings } from "@/lib/marketplace/viewing-bookings-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/scout/viewing-bookings?scope=active|all — viewing bookings for the
 * signed-in scout's own listings (a platform-admin session sees every
 * booking, matching the marketplace listings ownership rules). Stale holds
 * are expired (and backups promoted) before the list is read.
 */
export async function GET(request: NextRequest) {
  return withViewingBookingDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin", "scout_only"], "view viewing bookings");
    if (denied) return denied;
    const resolved = await resolveMarketplaceActor(actor);
    if (!resolved.agent && !resolved.isPlatformAdmin) {
      return Response.json({ error: "No scout/agent profile is linked to this session.", code: "AGENT_NOT_FOUND" }, { status: 403 });
    }
    const scope = request.nextUrl.searchParams.get("scope") === "all" ? "all" : "active";
    const bookings = await listViewingBookings({
      agentId: resolved.isPlatformAdmin ? undefined : resolved.agent!.id,
      scope,
    });
    return Response.json({ bookings });
  });
}
