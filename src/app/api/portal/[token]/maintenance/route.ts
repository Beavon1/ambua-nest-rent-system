import crypto from "crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { maintenanceRequests, tenants } from "@/db/schema";
import { resolvePortalLink } from "@/lib/portal-link-server";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

const ticketSchema = z.object({
  title: z.string().trim().min(3, "Describe the issue").max(150),
  description: z.string().trim().max(1500).optional().default(""),
  priority: z.enum(["low", "medium", "high"]).optional().default("medium"),
  tenantId: z.string().trim().max(80).optional().default(""),
});

/**
 * POST /api/portal/[token]/maintenance — raise a maintenance ticket.
 *
 * Available to caretaker links (their plot) and landlord links (their plots).
 * The ticket is stamped with the link that reported it so the agency can see
 * who raised it and can deactivate that link if it is abused.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLink(token);
    if (!resolved.ok) {
      return Response.json(
        { error: resolved.error, code: resolved.code },
        { status: resolved.status, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { link, role, plotIds, permissions } = resolved.value;
    if (!permissions.maintenance) {
      return Response.json(
        { error: "Maintenance tickets are not enabled on this link.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    const plotId = role === "caretaker" ? link.plotId : plotIds[0] ?? "";
    if (!plotId) {
      return Response.json(
        { error: "This link is not attached to a property yet.", code: "NO_PLOT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = ticketSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Check the ticket details.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Optional tenant/unit context — validated against the link's own plots.
    let unitNumber = "";
    let tenantId = "";
    const requestedTenant = parsed.data.tenantId;
    if (requestedTenant) {
      const [tenant] = await db
        .select({ id: tenants.id, plotId: tenants.plotId, unitNumber: tenants.unitNumber })
        .from(tenants)
        .where(and(eq(tenants.id, requestedTenant), eq(tenants.agencyId, link.agencyId)))
        .limit(1);
      if (tenant && plotIds.includes(tenant.plotId)) {
        tenantId = tenant.id;
        unitNumber = tenant.unitNumber;
      }
    }

    const now = new Date();
    const [ticket] = await db
      .insert(maintenanceRequests)
      .values({
        id: `mnt-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: link.agencyId,
        plotId,
        tenantId,
        unitNumber,
        reportedByLinkId: link.id,
        reportedByName: link.recipientName || (role === "landlord" ? "Landlord" : "Caretaker"),
        title: parsed.data.title,
        description: parsed.data.description,
        priority: parsed.data.priority,
        status: "open",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await writeAuditLog({
      agencyId: link.agencyId,
      actorRole: role,
      actorName: link.recipientName || role,
      actorPortal: role,
      actorScope: `portal_link:${link.id}`,
      action: "maintenance.create",
      entityType: "maintenance_request",
      entityId: ticket.id,
      summary: `${role === "landlord" ? "Landlord" : "Caretaker"} raised: ${ticket.title}`,
      after: {
        title: ticket.title,
        priority: ticket.priority,
        plotId,
        unitNumber,
        reportedByLinkId: link.id,
      },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        ticket: {
          id: ticket.id,
          title: ticket.title,
          description: ticket.description,
          priority: ticket.priority,
          status: ticket.status,
          unitNumber: ticket.unitNumber,
          reportedByName: ticket.reportedByName,
          createdAt: ticket.createdAt.toISOString(),
          resolvedAt: "",
        },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  });
}
