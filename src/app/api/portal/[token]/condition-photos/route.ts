import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { plots, tenants } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import {
  PHOTO_CONDITIONS,
  acknowledgeMoveInPhotos,
  appendMoveInPhotos,
  listConditionUnits,
  loadConditionPhotos,
} from "@/lib/move-in-photos";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { validatePhotos } from "@/lib/submission-meta";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function fail(status: number, code: string, error: string): Response {
  return Response.json({ error, code }, { status, headers: NO_STORE });
}

/**
 * GET /api/portal/[token]/condition-photos — units with move-in photos in this
 * link's scope; `?tenantId=` returns that unit's photos. A tenant link only ever
 * sees its own unit.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;
    const { link, role, plotIds, tenantId } = resolved.value;
    if (role === "tenant" && !tenantId) return fail(403, "FORBIDDEN", "This link has no unit.");

    const units = await listConditionUnits({
      agencyId: link.agencyId,
      plotIds,
      tenantId: role === "tenant" ? tenantId : undefined,
    });
    const wanted = new URL(request.url).searchParams.get("tenantId")?.trim() ?? "";
    if (!wanted) return Response.json({ units }, { headers: NO_STORE });
    // `units` is already limited to this link's scope.
    if (!units.some((unit) => unit.tenantId === wanted)) {
      return fail(404, "NOT_FOUND", "No photos were found for that unit.");
    }
    return Response.json(
      { photos: await loadConditionPhotos(link.agencyId, wanted) },
      { headers: NO_STORE }
    );
  });
}

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("acknowledge") }),
  z.object({
    action: z.literal("append"),
    tenantId: z.string().trim().min(1, "Choose the unit.").max(80),
    photos: z.array(z.unknown()).min(1, "Choose at least one photo."),
    areaLabel: z.string().trim().max(80).optional().default(""),
    conditionStatus: z.enum(PHOTO_CONDITIONS).optional().default("good"),
    notes: z.string().trim().max(600).optional().default(""),
  }),
]);

/**
 * POST /api/portal/[token]/condition-photos — a tenant acknowledges their
 * photos; a caretaker appends photos (also after the agreement was signed).
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;
    const { link, role, plotIds, tenantId } = resolved.value;

    const parsed = postSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return fail(400, "INVALID_INPUT", parsed.error.issues[0]?.message ?? "Check the details.");
    }
    const audit = {
      agencyId: link.agencyId,
      actorRole: role,
      actorName: link.recipientName || role,
      actorPortal: role,
      actorScope: `portal_link:${link.id}`,
      entityType: "house_inspection",
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    };

    if (parsed.data.action === "acknowledge") {
      if (role !== "tenant" || !tenantId) {
        return fail(403, "FORBIDDEN", "Only the tenant can acknowledge these photos.");
      }
      const [tenant] = await db
        .select({ fullName: tenants.fullName, unitNumber: tenants.unitNumber })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      const done = await acknowledgeMoveInPhotos({
        agencyId: link.agencyId,
        tenantId,
        name: tenant?.fullName || link.recipientName,
      });
      if (done) {
        await writeAuditLog({
          ...audit,
          action: "inspection.photos_acknowledged",
          entityId: done.inspectionId,
          summary: `${tenant?.fullName ?? "Tenant"} acknowledged the move-in photos for Unit ${tenant?.unitNumber ?? ""}`,
        });
      }
      return Response.json({ ok: true }, { headers: NO_STORE });
    }

    if (role !== "caretaker") {
      return fail(403, "FORBIDDEN", "Only caretaker links can add condition photos.");
    }
    const [row] = await db
      .select({ tenant: tenants, plot: plots })
      .from(tenants)
      .innerJoin(plots, eq(plots.id, tenants.plotId))
      .where(and(eq(tenants.id, parsed.data.tenantId), eq(plots.agencyId, link.agencyId)))
      .limit(1);
    if (!row || !plotIds.includes(row.plot.id)) {
      return fail(404, "NOT_FOUND", "That unit was not found on this property.");
    }
    const photos = validatePhotos(parsed.data.photos);
    if (!photos.ok) return fail(400, "PHOTO_LIMIT", photos.error);

    const uploadedByName = link.recipientName || "Caretaker";
    const result = await appendMoveInPhotos({
      tenant: row.tenant,
      plot: row.plot,
      photos: photos.photos,
      areaLabel: sanitizePlainLine(parsed.data.areaLabel, 80) || "General Area",
      conditionStatus: parsed.data.conditionStatus,
      notes: sanitizeMultilineText(parsed.data.notes, 600),
      uploadedByRole: "caretaker",
      uploadedByName,
    });
    await writeAuditLog({
      ...audit,
      action: result.postSigning
        ? "inspection.photos_added_post_signing"
        : "inspection.photos_added",
      entityId: result.inspectionId,
      summary: `${uploadedByName} added ${result.photoIds.length} move-in photo(s) for ${row.plot.name} Unit ${row.tenant.unitNumber}${
        result.postSigning ? " after signing" : ""
      }`,
      after: { photoIds: result.photoIds, agreementId: result.agreementId },
    });
    return Response.json(
      { ok: true, postSigning: result.postSigning, added: result.photoIds.length },
      { status: 201, headers: NO_STORE }
    );
  });
}
