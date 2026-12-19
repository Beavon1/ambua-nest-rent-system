import { NextRequest } from "next/server";
import crypto from "crypto";
import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { agencies, plots, portalAccessLinks } from "@/db/schema";
import { resolveActorContext, requireRoles } from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import {
  defaultPermissions,
  newPortalToken,
  parsePermissions,
  parsePlotIds,
  portalLinkUrl,
  portalWhatsAppMessage,
  type PortalRole,
} from "@/lib/portal-links";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

function appBaseUrl(request: NextRequest): string {
  const configured = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  const proto = request.headers.get("x-forwarded-proto") ?? "https";
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
  return host ? `${proto}://${host}` : "";
}

const createSchema = z
  .object({
    role: z.enum(["caretaker", "landlord"]),
    recipientName: z.string().trim().min(2, "Enter the recipient's name").max(120),
    recipientPhone: z.string().trim().max(30).optional().default(""),
    plotId: z.string().trim().max(80).optional().default(""),
    plotIds: z.array(z.string().trim().max(80)).max(50).optional().default([]),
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
    if (value.role === "caretaker" && !value.plotId) {
      ctx.addIssue({
        code: "custom",
        message: "Choose the property this caretaker looks after.",
        path: ["plotId"],
      });
    }
    if (value.role === "landlord" && value.plotIds.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "Choose at least one property for this landlord.",
        path: ["plotIds"],
      });
    }
  });

/**
 * GET /api/admin/portal-links — every caretaker/landlord link for the agency.
 *
 * Returns the stored plaintext token so an admin can re-copy an existing link
 * (the alternative — show-once — makes the "Copy" button useless after a page
 * reload). Links are read-mostly, plot-scoped and revocable.
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "Only an agency admin can manage portal links.");
    if (denied) return denied;

    const baseUrl = appBaseUrl(request);
    const links = await db
      .select()
      .from(portalAccessLinks)
      .where(eq(portalAccessLinks.agencyId, actor.agencyId))
      .orderBy(desc(portalAccessLinks.createdAt))
      .limit(200);

    // Every plot of the active agency, not just the ones that already have a
    // link: the "generate link" form needs the full pick-list, so a workspace
    // with zero links must still get its plots back (otherwise both the
    // caretaker <select> and the landlord checkboxes render empty).
    const plotRows = await db
      .select({ id: plots.id, name: plots.name, code: plots.code })
      .from(plots)
      .where(eq(plots.agencyId, actor.agencyId))
      .orderBy(plots.name);

    const plotNameById = new Map(plotRows.map((plot) => [plot.id, plot.name]));

    return Response.json(
      {
        links: links.map((link) => {
          const role: PortalRole = link.role === "landlord" ? "landlord" : "caretaker";
          const linkedPlotIds =
            role === "landlord" ? parsePlotIds(link.plotIdsJson) : [link.plotId];
          const url = link.token ? portalLinkUrl(baseUrl, role, link.token) : "";
          return {
            id: link.id,
            role,
            recipientName: link.recipientName,
            recipientPhone: link.recipientPhone,
            plotId: link.plotId,
            plotIds: linkedPlotIds,
            plotNames: linkedPlotIds
              .map((id) => plotNameById.get(id) ?? "Property")
              .filter(Boolean),
            permissions: parsePermissions(link.permissionsJson, role),
            isActive: link.isActive && !link.revokedAt,
            accessCount: link.accessCount,
            lastAccessedAt: link.lastAccessedAt
              ? link.lastAccessedAt.toISOString()
              : "",
            createdAt: link.createdAt.toISOString(),
            url,
          };
        }),
        baseUrl,
        plots: plotRows.sort((a, b) => a.name.localeCompare(b.name)),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

/**
 * POST /api/admin/portal-links — mint a new caretaker or landlord link.
 *
 * Caretaker links are always pinned to exactly one plot; landlord links carry a
 * list. Permissions default per role (a caretaker can never see rent money).
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const deniedRole = requireRoles(actor, ["admin"], "Only an agency admin can create portal links.");
    if (deniedRole) return deniedRole;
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
    const requestedPlotIds =
      role === "landlord" ? parsed.data.plotIds : [parsed.data.plotId];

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
            // A caretaker can never be granted the money views.
            if (role === "caretaker" && (key === "financials" || key === "statements" || key === "evictions")) {
              return [key, false];
            }
            return [key, typeof override === "boolean" ? override : value];
          })
        )
      : basePermissions;

    const { token, tokenHash } = newPortalToken();
    const now = new Date();
    const plotLabel = ownedPlots.map((plot) => plot.name).join(", ");

    const [link] = await db
      .insert(portalAccessLinks)
      .values({
        id: `plk-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: actor.agencyId,
        tokenHash,
        token,
        role,
        recipientName: parsed.data.recipientName,
        recipientPhone: parsed.data.recipientPhone,
        plotId: role === "caretaker" ? requestedPlotIds[0] : "",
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
      recipientName: parsed.data.recipientName,
      plotLabel,
      url,
    });

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "portal_link.create",
      entityType: "portal_access_link",
      entityId: link.id,
      summary: `${role === "landlord" ? "Landlord" : "Caretaker"} link created for ${parsed.data.recipientName} (${plotLabel})`,
      after: {
        role,
        recipientName: parsed.data.recipientName,
        recipientPhone: parsed.data.recipientPhone,
        plotIds: requestedPlotIds,
        permissions,
      },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        link: {
          id: link.id,
          role,
          recipientName: link.recipientName,
          recipientPhone: link.recipientPhone,
          plotId: link.plotId,
          plotIds: role === "landlord" ? requestedPlotIds : [link.plotId],
          plotNames: ownedPlots.map((plot) => plot.name),
          permissions,
          isActive: true,
          accessCount: 0,
          lastAccessedAt: "",
          createdAt: link.createdAt.toISOString(),
          url,
        },
        whatsappMessage,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  });
}
