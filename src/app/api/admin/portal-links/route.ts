import { NextRequest } from "next/server";
import crypto from "crypto";
import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { agencies, plots, portalAccessLinks, tenants } from "@/db/schema";
import { forbiddenResponse, resolveActorContext, requireRoles } from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { requireWriteAccess } from "@/lib/tenant-guard";
import {
  defaultPermissions,
  newPortalToken,
  normalizePortalRole,
  parsePermissions,
  parsePlotIds,
  portalLinkUrl,
  portalWhatsAppMessage,
  type PortalRole,
} from "@/lib/portal-links";
import { sanitizePlainLine } from "@/lib/sanitize";
import { writeAuditLog } from "@/lib/audit";
import { appBaseUrl } from "@/lib/app-url";
import { deliverTenantPortalLink } from "@/lib/portal-link-delivery";
import { phoneForStorage } from "@/lib/phone";

export const dynamic = "force-dynamic";

const createSchema = z
  .object({
    role: z.enum(["caretaker", "landlord", "tenant"]),
    recipientName: z.string().trim().min(2, "Enter the recipient's name").max(120).optional(),
    recipientPhone: z.string().trim().max(30).optional().default(""),
    plotId: z.string().trim().max(80).optional().default(""),
    tenantId: z.string().trim().max(80).optional().default(""),
    plotIds: z.array(z.string().trim().max(80)).max(50).optional().default([]),
    /** Tenant links: also deliver the link on WhatsApp. */
    sendWhatsApp: z.boolean().optional().default(false),
    permissions: z
      .object({
        roster: z.boolean().optional(),
        occupancy: z.boolean().optional(),
        water_bills: z.boolean().optional(),
        maintenance: z.boolean().optional(),
        financials: z.boolean().optional(),
        statements: z.boolean().optional(),
        evictions: z.boolean().optional(),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.role === "caretaker") {
      if (!value.plotId) {
        ctx.addIssue({
          code: "custom",
          message: "Choose the property this caretaker looks after.",
          path: ["plotId"],
        });
      }
      if (!value.recipientName || value.recipientName.trim().length < 2) {
        ctx.addIssue({
          code: "custom",
          message: "Enter the recipient's name.",
          path: ["recipientName"],
        });
      }
    }
    if (value.role === "landlord") {
      if (value.plotIds.length === 0) {
        ctx.addIssue({
          code: "custom",
          message: "Choose at least one property for this landlord.",
          path: ["plotIds"],
        });
      }
      if (!value.recipientName || value.recipientName.trim().length < 2) {
        ctx.addIssue({
          code: "custom",
          message: "Enter the recipient's name.",
          path: ["recipientName"],
        });
      }
    }
    if (value.role === "tenant" && !value.tenantId) {
      ctx.addIssue({
        code: "custom",
        message: "Choose the active tenant for this portal link.",
        path: ["tenantId"],
      });
    }
  });

/**
 * GET /api/admin/portal-links — caretaker, landlord, and tenant portal links
 * for the active agency. Field agents are denied access.
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "Only an agency admin can manage portal links.");
    if (denied) return denied;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot view or manage portal links.");
    }

    const roleFilter = request.nextUrl.searchParams.get("role")?.trim().toLowerCase() ?? "";
    const tenantFilter = request.nextUrl.searchParams.get("tenantId")?.trim() ?? "";
    const plotFilter = request.nextUrl.searchParams.get("plotId")?.trim() ?? "";

    const baseUrl = appBaseUrl(request);
    const conditions = [eq(portalAccessLinks.agencyId, actor.agencyId)];
    if (roleFilter === "caretaker" || roleFilter === "landlord" || roleFilter === "tenant") {
      conditions.push(eq(portalAccessLinks.role, roleFilter));
    }
    if (tenantFilter) {
      conditions.push(eq(portalAccessLinks.tenantId, tenantFilter));
    }
    if (plotFilter) {
      conditions.push(eq(portalAccessLinks.plotId, plotFilter));
    }

    const [links, plotRows, tenantRows] = await Promise.all([
      db
        .select()
        .from(portalAccessLinks)
        .where(and(...conditions))
        .orderBy(desc(portalAccessLinks.createdAt))
        .limit(200),
      db
        .select({ id: plots.id, name: plots.name, code: plots.code })
        .from(plots)
        .where(eq(plots.agencyId, actor.agencyId))
        .orderBy(plots.name),
      db
        .select({
          id: tenants.id,
          plotId: tenants.plotId,
          fullName: tenants.fullName,
          unitNumber: tenants.unitNumber,
          phone: tenants.phone,
          status: tenants.status,
        })
        .from(tenants)
        .where(eq(tenants.agencyId, actor.agencyId))
        .orderBy(tenants.fullName),
    ]);

    const plotNameById = new Map(plotRows.map((plot) => [plot.id, plot.name]));
    const tenantById = new Map(tenantRows.map((t) => [t.id, t]));

    return Response.json(
      {
        links: links.map((link) => {
          const role: PortalRole = normalizePortalRole(link.role);
          const linkedPlotIds =
            role === "landlord" ? parsePlotIds(link.plotIdsJson) : [link.plotId].filter(Boolean);
          const isActive = link.isActive && !link.revokedAt;
          const url = isActive && link.token ? portalLinkUrl(baseUrl, role, link.token) : "";
          const boundTenant = link.tenantId ? tenantById.get(link.tenantId) : undefined;
          return {
            id: link.id,
            role,
            recipientName: link.recipientName,
            recipientPhone: link.recipientPhone,
            plotId: link.plotId,
            tenantId: link.tenantId || "",
            unitNumber: boundTenant?.unitNumber ?? "",
            plotIds: linkedPlotIds,
            plotNames: linkedPlotIds
              .map((id) => plotNameById.get(id) ?? "Property")
              .filter(Boolean),
            permissions: parsePermissions(link.permissionsJson, role),
            isActive,
            accessCount: link.accessCount,
            lastAccessedAt: link.lastAccessedAt
              ? link.lastAccessedAt.toISOString()
              : "",
            createdAt: link.createdAt.toISOString(),
            url,
            deliveryStatus: link.deliveryStatus,
            deliveryError: link.deliveryError,
            deliveryAt: link.deliveryAt?.toISOString() ?? "",
          };
        }),
        baseUrl,
        plots: plotRows.sort((a, b) => a.name.localeCompare(b.name)),
        tenants: tenantRows
          .filter((t) => t.status !== "vacated" && t.status !== "vacant")
          .map((t) => ({
            id: t.id,
            plotId: t.plotId,
            plotName: plotNameById.get(t.plotId) ?? "",
            fullName: t.fullName,
            unitNumber: t.unitNumber,
            phone: t.phone,
          })),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

/**
 * POST /api/admin/portal-links — mint a new caretaker, landlord, or tenant link.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const deniedRole = requireRoles(actor, ["admin"], "Only an agency admin can create portal links.");
    if (deniedRole) return deniedRole;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot create portal links.");
    }
    const deniedBilling = await requireWriteAccess(actor);
    if (deniedBilling) return deniedBilling;

    const body = await request.json().catch(() => null);
    const parsed = createSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Check the link details.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const role: PortalRole = parsed.data.role;
    let requestedPlotIds: string[] = [];
    let boundTenantId = "";
    let recipientName = sanitizePlainLine(parsed.data.recipientName ?? "", 120);
    let recipientPhone = phoneForStorage(
      sanitizePlainLine(parsed.data.recipientPhone ?? "", 30)
    );
    let unitNumber = "";

    if (role === "tenant") {
      const [tenantRow] = await db
        .select()
        .from(tenants)
        .where(
          and(eq(tenants.id, parsed.data.tenantId), eq(tenants.agencyId, actor.agencyId))
        )
        .limit(1);
      if (!tenantRow || tenantRow.status === "vacated" || tenantRow.status === "vacant") {
        return Response.json(
          { error: "Selected active tenant was not found in your workspace.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }
      boundTenantId = tenantRow.id;
      requestedPlotIds = [tenantRow.plotId];
      unitNumber = tenantRow.unitNumber;
      recipientName = recipientName || tenantRow.fullName;
      recipientPhone = recipientPhone || phoneForStorage(tenantRow.phone);
    } else if (role === "landlord") {
      requestedPlotIds = parsed.data.plotIds;
    } else {
      requestedPlotIds = [parsed.data.plotId];
    }

    const ownedPlots = requestedPlotIds.length
      ? await db
          .select({ id: plots.id, name: plots.name })
          .from(plots)
          .where(
            and(
              eq(plots.agencyId, actor.agencyId),
              inArray(plots.id, requestedPlotIds)
            )
          )
      : [];

    if (ownedPlots.length !== requestedPlotIds.length) {
      return Response.json(
        {
          error: "One or more of those properties do not belong to your workspace.",
          code: "PLOT_SCOPE",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const basePermissions = defaultPermissions(role);
    const permissions = parsed.data.permissions
      ? Object.fromEntries(
          Object.entries(basePermissions).map(([key, value]) => {
            const override = (parsed.data.permissions as Record<string, boolean | undefined>)[key];
            if (role === "caretaker" && (key === "financials" || key === "statements" || key === "evictions")) {
              return [key, false];
            }
            if (role === "tenant" && key !== "maintenance") {
              return [key, false];
            }
            return [key, typeof override === "boolean" ? override : value];
          })
        )
      : basePermissions;

    const { token, tokenHash } = newPortalToken();
    const now = new Date();
    const plotLabel =
      role === "tenant" && unitNumber
        ? `${ownedPlots[0]?.name ?? "Property"} Unit ${unitNumber}`
        : ownedPlots.map((plot) => plot.name).join(", ");

    const [link] = await db
      .insert(portalAccessLinks)
      .values({
        id: `plk-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: actor.agencyId,
        tokenHash,
        token,
        role,
        recipientName,
        recipientPhone,
        plotId: role === "landlord" ? "" : requestedPlotIds[0] ?? "",
        tenantId: boundTenantId,
        plotIdsJson: JSON.stringify(role === "landlord" ? requestedPlotIds : []),
        permissionsJson: JSON.stringify(permissions),
        isActive: true,
        accessCount: 0,
        createdBy: actor.actorName || actor.role,
        createdAt: now,
      })
      .returning();

    const baseUrl = appBaseUrl(request);
    const url = portalLinkUrl(baseUrl, role, token);
    const [agencyRow] = await db
      .select({ name: agencies.name })
      .from(agencies)
      .where(eq(agencies.id, actor.agencyId))
      .limit(1);
    const whatsappMessage = portalWhatsAppMessage({
      role,
      agencyName: agencyRow?.name || "",
      recipientName,
      plotLabel,
      url,
    });

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "portal_link.create",
      entityType: "portal_access_link",
      entityId: link.id,
      summary: `${role === "landlord" ? "Landlord" : role === "tenant" ? "Tenant" : "Caretaker"} link created for ${recipientName} (${plotLabel})`,
      after: {
        role,
        recipientName,
        recipientPhone,
        tenantId: boundTenantId || undefined,
        plotIds: requestedPlotIds,
        permissions,
      },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    const delivery =
      role === "tenant" && parsed.data.sendWhatsApp
        ? await deliverTenantPortalLink({
            linkId: link.id,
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
          id: link.id,
          role,
          recipientName: link.recipientName,
          recipientPhone: link.recipientPhone,
          plotId: link.plotId,
          tenantId: link.tenantId || "",
          unitNumber,
          plotIds: role === "landlord" ? requestedPlotIds : [link.plotId],
          plotNames: ownedPlots.map((plot) => plot.name),
          permissions,
          isActive: true,
          accessCount: 0,
          lastAccessedAt: "",
          createdAt: link.createdAt.toISOString(),
          url,
          deliveryStatus: delivery?.status ?? "",
          deliveryError: delivery?.error ?? "",
          deliveryAt: delivery ? new Date().toISOString() : "",
        },
        whatsappMessage,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  });
}
