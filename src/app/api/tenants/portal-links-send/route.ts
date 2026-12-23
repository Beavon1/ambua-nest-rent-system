import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { plots } from "@/db/schema";
import { appBaseUrl } from "@/lib/app-url";
import { deliverToUnnotifiedTenants } from "@/lib/portal-link-delivery";
import {
  forbiddenResponse,
  isPlotAccessibleByActor,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/tenants/portal-links-send — one batch of "Send Links to All
 * Unnotified Active Tenants". The console repeats the call, echoing
 * `runStartedAt`, until `remaining` is 0. Delivered tenants are never messaged
 * again.
 */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { runStartedAt?: unknown } | null;
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "send tenant portal links");
    if (denied) return denied;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot send portal links.");
    }
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const now = new Date();
    const requested =
      typeof body?.runStartedAt === "string" ? new Date(body.runStartedAt) : now;
    const runStartedAt =
      Number.isNaN(requested.getTime()) || requested > now ? now : requested;

    const agencyPlots = await db.select().from(plots).where(eq(plots.agencyId, actor.agencyId));
    const summary = await deliverToUnnotifiedTenants({
      agencyId: actor.agencyId,
      plotIds: agencyPlots.filter((p) => isPlotAccessibleByActor(actor, p)).map((p) => p.id),
      baseUrl: appBaseUrl(request),
      actor,
      runStartedAt,
    });
    return Response.json(summary, { headers: { "Cache-Control": "no-store" } });
  });
}
