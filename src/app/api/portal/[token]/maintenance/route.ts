import crypto from "crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { maintenanceRequests, tenants } from "@/db/schema";
import { resolvePortalLink } from "@/lib/portal-link-server";
import { writeAuditLog } from "@/lib/audit";
import {
  encodeMeta,
  normalizeRepairCategory,
  normalizeRepairScope,
  validatePhotos,
  type SubmissionMeta,
} from "@/lib/submission-meta";

export const dynamic = "force-dynamic";

const ticketSchema = z.object({
  title: z.string().trim().min(3, "Describe the issue").max(150),
  description: z.string().trim().max(1500).optional().default(""),
  priority: z.enum(["low", "medium", "high"]).optional().default("medium"),
  tenantId: z.string().trim().max(80).optional().default(""),
  scope: z.string().trim().max(20).optional().default("unit"),
  category: z.string().trim().max(30).optional().default("other"),
  photos: z.array(z.unknown()).max(6).optional().default([]),
});

/**
 * POST /api/portal/[token]/maintenance — raise a maintenance ticket.
 *
 * Available to caretaker links (their plot) and landlord links (their plots).
 * The ticket is stamped with the link that reported it so the agency can see
 * who raised it and can deactivate that link if it is abused.
 *
 * Caretaker tickets also carry scope (unit | compound), a repair category and
 * up to three compressed photos. Those travel in the ticket description as a
 * metadata envelope (`submission-meta.ts`) so the schema stays untouched, and
 * the workflow badge starts at `caretaker_submitted` for the admin → landlord
 * approval chain.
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

    const photoCheck = validatePhotos(parsed.data.photos);
    if (!photoCheck.ok) {
      return Response.json(
        { error: photoCheck.error, code: "PHOTO_LIMIT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const now = new Date();
    const reporterName =
      link.recipientName || (role === "landlord" ? "Landlord" : "Caretaker");
    const meta: SubmissionMeta = {
      kind: "repair",
      // A landlord reporting on their own property is already past the
      // caretaker step; a caretaker report starts the chain.
      workflow: role === "landlord" ? "admin_reviewed" : "caretaker_submitted",
      scope: normalizeRepairScope(parsed.data.scope),
      category: normalizeRepairCategory(parsed.data.category),
      photos: photoCheck.photos,
      submittedByToken: link.id,
      submittedByRole: role,
      submittedByName: reporterName,
      submittedAt: now.toISOString(),
      history: [
        {
          stage: role === "landlord" ? "admin_reviewed" : "caretaker_submitted",
          at: now.toISOString(),
          by: reporterName,
          role,
          note: "Repair reported from portal link",
        },
      ],
    };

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
        description: encodeMeta(parsed.data.description, meta),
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
        scope: meta.scope,
        category: meta.category,
        photos: meta.photos?.length ?? 0,
        workflow: meta.workflow,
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
          scope: meta.scope,
          category: meta.category,
          photos: meta.photos?.length ?? 0,
          workflow: meta.workflow,
          createdAt: ticket.createdAt.toISOString(),
          resolvedAt: "",
        },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  });
}
