import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { writeAuditLog } from "@/lib/audit";
import { PHOTO_CONDITIONS, appendMoveInPhotos } from "@/lib/move-in-photos";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { validatePhotos } from "@/lib/submission-meta";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { loadUnitInScope } from "@/lib/unit-route-guard";

export const dynamic = "force-dynamic";

const appendSchema = z.object({
  tenantId: z.string().trim().min(1, "Choose the unit.").max(80),
  photos: z.array(z.unknown()).min(1, "Choose at least one photo."),
  areaLabel: z.string().trim().max(80).optional().default(""),
  conditionStatus: z.enum(PHOTO_CONDITIONS).optional().default("good"),
  notes: z.string().trim().max(1000).optional().default(""),
});

/**
 * POST /api/inspections/move-in-photos — add move-in condition photos, before
 * or after the tenancy agreement was signed. The uploader's identity comes from
 * the session, never from the request, because it is shown as the audit badge.
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(
      actor,
      ["admin", "caretaker"],
      "add move-in condition photos after signing"
    );
    if (denied) return denied;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = appendSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message, code: "INVALID_INPUT" },
        { status: 400 }
      );
    }
    const photos = validatePhotos(parsed.data.photos);
    if (!photos.ok) {
      return Response.json({ error: photos.error, code: "PHOTO_LIMIT" }, { status: 400 });
    }
    const scope = await loadUnitInScope(actor, parsed.data.tenantId, "add photos for this unit");
    if ("response" in scope) return scope.response;

    const role = actor.role === "caretaker" ? "caretaker" : "admin";
    const uploadedByName = sanitizePlainLine(
      actor.actorName ||
        (role === "caretaker" ? actor.caretakerName || "Caretaker" : "Agency Admin"),
      160
    );
    const result = await appendMoveInPhotos({
      tenant: scope.unit,
      plot: scope.plot,
      photos: photos.photos,
      areaLabel: sanitizePlainLine(parsed.data.areaLabel, 80) || "General Area",
      conditionStatus: parsed.data.conditionStatus,
      notes: sanitizeMultilineText(parsed.data.notes, 1000),
      uploadedByRole: role,
      uploadedByName,
    });
    await writeAuditLog({
      agencyId: scope.plot.agencyId,
      actor,
      action: result.postSigning
        ? "inspection.photos_added_post_signing"
        : "inspection.photos_added",
      entityType: "house_inspection",
      entityId: result.inspectionId,
      summary: `${uploadedByName} added ${result.photoIds.length} move-in photo(s) for ${scope.plot.name} Unit ${scope.unit.unitNumber}${
        result.postSigning ? " after signing" : ""
      }`,
      after: { photoIds: result.photoIds, agreementId: result.agreementId },
      metadata: { tenantId: scope.unit.id, plotId: scope.plot.id },
    });
    return Response.json({ ok: true, ...result }, { status: 201 });
  });
}
