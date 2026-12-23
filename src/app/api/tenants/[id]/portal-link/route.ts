import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { plots, portalAccessLinks, tenants } from "@/db/schema";
import { appBaseUrl } from "@/lib/app-url";
import { canHavePortalLink, issueAndDeliverTenantLink } from "@/lib/portal-link-delivery";
import {
  assertPlotScope,
  forbiddenResponse,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/tenants/[id]/portal-link — "Resend Link". Sends the tenant's
 * current portal link on WhatsApp (issuing one if they never had one).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "send tenant portal links");
    if (denied) return denied;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot send portal links.");
    }
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const [row] = await db
      .select({ tenant: tenants, plot: plots })
      .from(tenants)
      .innerJoin(plots, eq(plots.id, tenants.plotId))
      .where(and(eq(tenants.id, id), eq(plots.agencyId, actor.agencyId)))
      .limit(1);
    if (!row) {
      return Response.json({ error: "Tenant not found", code: "NOT_FOUND" }, { status: 404 });
    }
    const scopeErr = assertPlotScope(actor, row.plot, "send this tenant's portal link");
    if (scopeErr) return scopeErr;
    if (!canHavePortalLink(row.tenant.status)) {
      return Response.json(
        { error: "Portal links only work for active tenants.", code: "NOT_ACTIVE" },
        { status: 409 }
      );
    }

    const links = await db
      .select({ isActive: portalAccessLinks.isActive })
      .from(portalAccessLinks)
      .where(
        and(
          eq(portalAccessLinks.agencyId, actor.agencyId),
          eq(portalAccessLinks.role, "tenant"),
          eq(portalAccessLinks.tenantId, id)
        )
      );
    if (links.length > 0 && !links.some((link) => link.isActive)) {
      return Response.json(
        {
          error: "This tenant's link was revoked. Use Rotate / Re-issue Portal Link instead.",
          code: "REVOKED",
        },
        { status: 409 }
      );
    }

    const delivery = await issueAndDeliverTenantLink({
      tenant: { ...row.tenant, agencyId: row.plot.agencyId },
      baseUrl: appBaseUrl(request),
      actor,
      force: true,
    });
    return Response.json(
      { ok: delivery.status === "sent", delivery },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
