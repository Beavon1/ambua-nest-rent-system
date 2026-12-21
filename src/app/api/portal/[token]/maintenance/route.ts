import crypto from "crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { maintenanceRequests, systemNotifications, tenants } from "@/db/schema";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import { writeAuditLog } from "@/lib/audit";
import {
  encodeMeta,
  normalizeRepairCategory,
  normalizeRepairScope,
  repairCategoryLabel,
  validatePhotos,
  type SubmissionMeta,
} from "@/lib/submission-meta";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { dispatchWhatsAppDetached } from "@/lib/whatsapp-dispatch";

export const dynamic = "force-dynamic";

const ticketSchema = z.object({
  // Optional when a quick-tag + photo(s) describe the issue (tenant flow);
  // the server synthesizes a title from the category in that case.
  title: z.string().trim().max(150).optional().default(""),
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
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;

    const { link, role, plotIds, tenantId: boundTenantId, permissions } = resolved.value;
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

    const cleanDescription = sanitizeMultilineText(parsed.data.description, 1500);
    const category = normalizeRepairCategory(parsed.data.category);
    // Photo validation runs BEFORE the title/description rule so a photo-only
    // ticket (broken item pictured, nothing typed) is accepted, while a ticket
    // with neither words nor a picture is rejected.
    const earlyPhotoCheck = validatePhotos(parsed.data.photos);
    if (!earlyPhotoCheck.ok) {
      return Response.json(
        { error: earlyPhotoCheck.error, code: "PHOTO_LIMIT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (cleanDescription.length < 3 && earlyPhotoCheck.photos.length === 0) {
      return Response.json(
        {
          error: "Describe the issue or attach at least one photo of the broken item.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const cleanTitle = (() => {
      const supplied = sanitizePlainLine(parsed.data.title, 150);
      if (supplied.length >= 3) return supplied;
      const label = repairCategoryLabel(category);
      return cleanDescription.length >= 3
        ? `${label} — ${cleanDescription.slice(0, 110)}`
        : `${label} issue`;
    })();

    // Derive tenant/unit strictly from token for tenant links; reject out-of-scope tenantId for others.
    let unitNumber = "";
    let tenantId = "";
    let reporterName =
      link.recipientName ||
      (role === "landlord" ? "Landlord" : role === "tenant" ? "Tenant" : "Caretaker");
    let effectivePlotId = plotId;

    if (role === "tenant") {
      const [tenant] = await db
        .select({
          id: tenants.id,
          plotId: tenants.plotId,
          unitNumber: tenants.unitNumber,
          fullName: tenants.fullName,
        })
        .from(tenants)
        .where(and(eq(tenants.id, boundTenantId), eq(tenants.agencyId, link.agencyId)))
        .limit(1);
      if (!tenant) {
        return Response.json(
          { error: "Active tenancy not found.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }
      tenantId = tenant.id;
      unitNumber = tenant.unitNumber;
      effectivePlotId = tenant.plotId;
      reporterName = tenant.fullName || reporterName;
    } else if (parsed.data.tenantId) {
      const [tenant] = await db
        .select({ id: tenants.id, plotId: tenants.plotId, unitNumber: tenants.unitNumber })
        .from(tenants)
        .where(and(eq(tenants.id, parsed.data.tenantId), eq(tenants.agencyId, link.agencyId)))
        .limit(1);
      if (!tenant) {
        return Response.json(
          { error: "Selected unit was not found.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }
      if (!plotIds.includes(tenant.plotId)) {
        return Response.json(
          { error: "This link cannot raise tickets for another property.", code: "FORBIDDEN" },
          { status: 403, headers: { "Cache-Control": "no-store" } }
        );
      }
      tenantId = tenant.id;
      unitNumber = tenant.unitNumber;
      effectivePlotId = tenant.plotId;
    }

    const photoCheck = earlyPhotoCheck;

    const now = new Date();
    const metaRole =
      role === "landlord" ? "landlord" : role === "tenant" ? "tenant" : "caretaker";
    const startStage =
      role === "landlord"
        ? "admin_reviewed"
        : role === "tenant"
          ? "tenant_submitted"
          : "caretaker_submitted";
    const meta: SubmissionMeta = {
      kind: "repair",
      workflow: startStage,
      scope: role === "tenant" ? "unit" : normalizeRepairScope(parsed.data.scope),
      category,
      photos: photoCheck.photos,
      submittedByToken: link.id,
      submittedByRole: metaRole,
      submittedByName: reporterName,
      submittedAt: now.toISOString(),
      history: [
        {
          stage: startStage,
          at: now.toISOString(),
          by: reporterName,
          role: metaRole,
          note: "Repair reported from portal link",
        },
      ],
    };

    const [ticket] = await db
      .insert(maintenanceRequests)
      .values({
        id: `mnt-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: link.agencyId,
        plotId: effectivePlotId,
        tenantId,
        unitNumber,
        reportedByLinkId: link.id,
        reportedByName: reporterName,
        title: cleanTitle,
        description: encodeMeta(cleanDescription, meta),
        priority: parsed.data.priority,
        status: "open",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const photoCount = photoCheck.photos.length;
    const photoNote =
      photoCount > 0
        ? ` (${photoCount} photo${photoCount === 1 ? "" : "s"} attached)`
        : "";
    await db.insert(systemNotifications).values({
      id: `ntf-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: link.agencyId,
      recipientRole: "admin",
      category: "maintenance",
      title: "Maintenance request raised",
      message: `${reporterName} raised "${ticket.title}"${unitNumber ? ` for Unit ${unitNumber}` : ""} [${repairCategoryLabel(category)}]${photoNote}.`,
      relatedId: ticket.id,
      isRead: false,
      createdAt: now,
    });

    const agencyPhone = (resolved.value.agency.phone || "").trim();
    if (agencyPhone) {
      dispatchWhatsAppDetached({
        agencyId: link.agencyId,
        to: agencyPhone,
        body:
          `*Maintenance request*${photoNote ? ` — ${photoCount} photo${photoCount === 1 ? "" : "s"} attached` : ""}\n` +
          `${ticket.title}\n` +
          `${reporterName}${unitNumber ? ` · Unit ${unitNumber}` : ""} · ${repairCategoryLabel(category)} · ${ticket.priority} priority` +
          `${cleanDescription ? `\n${cleanDescription.slice(0, 300)}` : ""}`,
        idempotencyKey: `maintenance:${ticket.id}`,
        relatedType: "notice",
        urgent: ticket.priority === "high",
      });
    }

    await writeAuditLog({
      agencyId: link.agencyId,
      actorRole: role,
      actorName: reporterName,
      actorPortal: role,
      actorScope: `portal_link:${link.id}`,
      action: "maintenance.create",
      entityType: "maintenance_request",
      entityId: ticket.id,
      summary: `${role === "landlord" ? "Landlord" : role === "tenant" ? "Tenant" : "Caretaker"} raised: ${ticket.title}`,
      after: {
        title: ticket.title,
        priority: ticket.priority,
        plotId: effectivePlotId,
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
