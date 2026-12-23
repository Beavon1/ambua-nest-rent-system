import { NextRequest } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { agencies, plots, portalAccessLinks, tenants } from "@/db/schema";
import { forbiddenResponse, resolveActorContext, requireRoles } from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { requireWriteAccess } from "@/lib/tenant-guard";
import {
  newPortalToken,
  normalizePortalRole,
  parsePermissions,
  parsePlotIds,
  portalLinkUrl,
  portalWhatsAppMessage,
  type PortalRole,
} from "@/lib/portal-links";
import { writeAuditLog } from "@/lib/audit";
import { appBaseUrl } from "@/lib/app-url";
import { deliverTenantPortalLink } from "@/lib/portal-link-delivery";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/portal-links/[id]/rotate — invalidates the old portal token
 * immediately and issues a fresh 32-byte base64url token on the same link row.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const deniedRole = requireRoles(
      actor,
      ["admin"],
      "Only an agency admin can rotate portal links."
    );
    if (deniedRole) return deniedRole;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot rotate portal links.");
    }
    const deniedBilling = await requireWriteAccess(actor);
    if (deniedBilling) return deniedBilling;

    const { id } = await params;
    const body = (await request.json().catch(() => null)) as { sendWhatsApp?: unknown } | null;
    const sendWhatsApp = body?.sendWhatsApp === true;

    const [existing] = await db
      .select()
      .from(portalAccessLinks)
      .where(
        and(
          eq(portalAccessLinks.id, id),
          eq(portalAccessLinks.agencyId, actor.agencyId)
        )
      )
      .limit(1);

    if (!existing) {
      return Response.json(
        { error: "Portal link not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const role: PortalRole = normalizePortalRole(existing.role);
    const linkedPlotIds =
      role === "landlord" ? parsePlotIds(existing.plotIdsJson) : [existing.plotId].filter(Boolean);

    const { token, tokenHash } = newPortalToken();

    const [updated] = await db
      .update(portalAccessLinks)
      .set({
        token,
        tokenHash,
        isActive: true,
        revokedAt: "",
        accessCount: 0,
        lastAccessedAt: null,
        // The new token has not been delivered to anyone yet.
        deliveryStatus: "",
        deliveryError: "",
        deliveryPhone: "",
        deliveryChannel: "",
        deliveryMessageId: "",
        deliveryAt: null,
      })
      .where(
        and(
          eq(portalAccessLinks.id, id),
          eq(portalAccessLinks.agencyId, actor.agencyId)
        )
      )
      .returning();

    const [agencyRow, plotRows, tenantRow] = await Promise.all([
      db
        .select({ name: agencies.name })
        .from(agencies)
        .where(eq(agencies.id, actor.agencyId))
        .limit(1),
      linkedPlotIds.length
        ? db
            .select({ id: plots.id, name: plots.name })
            .from(plots)
            .where(
              and(eq(plots.agencyId, actor.agencyId), inArray(plots.id, linkedPlotIds))
            )
        : Promise.resolve([]),
      existing.tenantId
        ? db
            .select({ unitNumber: tenants.unitNumber })
            .from(tenants)
            .where(
              and(eq(tenants.id, existing.tenantId), eq(tenants.agencyId, actor.agencyId))
            )
            .limit(1)
        : Promise.resolve([]),
    ]);

    const unitNumber = tenantRow[0]?.unitNumber ?? "";
    const plotNames = plotRows.map((p) => p.name);
    const plotLabel =
      role === "tenant" && unitNumber
        ? `${plotNames[0] ?? "Property"} Unit ${unitNumber}`
        : plotNames.join(", ") || "your property";

    const baseUrl = appBaseUrl(request);
    const url = portalLinkUrl(baseUrl, role, token);
    const whatsappMessage = portalWhatsAppMessage({
      role,
      agencyName: agencyRow[0]?.name || "",
      recipientName: updated.recipientName,
      plotLabel,
      url,
    });

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "portal_link.rotate",
      entityType: "portal_access_link",
      entityId: id,
      summary: `Portal link rotated for ${existing.recipientName} (${role}) — previous token invalidated`,
      before: { isActive: existing.isActive, accessCount: existing.accessCount },
      after: { isActive: true, accessCount: 0, rotated: true },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    const delivery =
      role === "tenant" && sendWhatsApp
        ? await deliverTenantPortalLink({
            linkId: id,
            agencyId: actor.agencyId,
            baseUrl,
            actor,
          })
        : null;

    return Response.json(
      {
        ok: true,
        delivery,
        link: {
          id: updated.id,
          role,
          recipientName: updated.recipientName,
          recipientPhone: updated.recipientPhone,
          plotId: updated.plotId,
          tenantId: updated.tenantId || "",
          unitNumber,
          plotIds: linkedPlotIds,
          plotNames,
          permissions: parsePermissions(updated.permissionsJson, role),
          isActive: true,
          accessCount: 0,
          lastAccessedAt: "",
          createdAt: updated.createdAt.toISOString(),
          url,
          deliveryStatus: delivery?.status ?? "",
          deliveryError: delivery?.error ?? "",
          deliveryAt: delivery ? new Date().toISOString() : "",
        },
        whatsappMessage,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
