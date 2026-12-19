import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext } from "@/lib/rbac";
import { getSubscriptionSnapshot, requireReadAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

/**
 * GET /api/subscription — the signed-in workspace's plan/trial state.
 *
 * Powers the trial banner and the renewal card. Reads are always allowed for a
 * lapsed trial (the customer must be able to see and export their data), and
 * refused for a suspended workspace.
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    if (!actor.authenticated || !actor.agencyId) {
      return Response.json(
        { error: "Authentication required.", code: "UNAUTHENTICATED" },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    const denied = await requireReadAccess(actor);
    if (denied) return denied;

    const snapshot = await getSubscriptionSnapshot(actor.agencyId);
    if (!snapshot) {
      return Response.json(
        { error: "Workspace not found.", code: "NO_WORKSPACE" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    return Response.json(
      { subscription: snapshot },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
