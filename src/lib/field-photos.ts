/** Saves unit photos taken in the field, online or synced later. */
import { z } from "zod";
import type { plots, tenants } from "@/db/schema";
import { writeAuditLog } from "./audit";
import { MoveOutLockedError, PHOTO_CONDITIONS, appendMoveInPhotos } from "./move-in-photos";
import type { ActorContext } from "./rbac";
import { sanitizeMultilineText, sanitizePlainLine } from "./sanitize";
import { validatePhotos } from "./submission-meta";

export const fieldPhotoSchema = z.object({
  tenantId: z.string().trim().min(1, "Choose the unit").max(80),
  phase: z.enum(["move_in", "move_out"]),
  areaLabel: z.string().trim().max(80).optional().default(""),
  conditionStatus: z.enum(PHOTO_CONDITIONS).optional().default("good"),
  notes: z.string().trim().max(1000).optional().default(""),
  photos: z.array(z.unknown()).min(1, "Take at least one photo"),
  clientRef: z.string().trim().max(80).optional(),
});

export async function saveFieldPhotos(input: {
  data: z.infer<typeof fieldPhotoSchema>;
  tenant: typeof tenants.$inferSelect;
  plot: typeof plots.$inferSelect;
  actor: ActorContext | null;
  actorRole: "admin" | "caretaker";
  actorName: string;
}): Promise<Response> {
  const { data, tenant, plot } = input;
  const reply = (body: object, status: number) =>
    Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  const photos = validatePhotos(data.photos);
  if (!photos.ok) return reply({ error: photos.error }, 400);
  const uploadedByName = sanitizePlainLine(input.actorName, 160) || "Caretaker";
  try {
    const result = await appendMoveInPhotos({
      tenant,
      plot,
      photos: photos.photos,
      phase: data.phase,
      clientRef: data.clientRef,
      areaLabel: sanitizePlainLine(data.areaLabel, 80) || "General Area",
      conditionStatus: data.conditionStatus,
      notes: sanitizeMultilineText(data.notes, 1000),
      uploadedByRole: input.actorRole,
      uploadedByName,
    });
    await writeAuditLog({
      agencyId: plot.agencyId,
      actor: input.actor,
      actorRole: input.actorRole,
      actorName: uploadedByName,
      action: result.postSigning
        ? "inspection.photos_added_post_signing"
        : "inspection.photos_added",
      entityType: "house_inspection",
      entityId: result.inspectionId,
      summary: `${uploadedByName} added ${result.photoIds.length} ${
        data.phase === "move_out" ? "move-out" : "move-in"
      } photo(s) for ${plot.name} Unit ${tenant.unitNumber}${result.postSigning ? " after signing" : ""}`,
      after: { photoIds: result.photoIds, agreementId: result.agreementId },
      metadata: { tenantId: tenant.id, plotId: plot.id },
    });
    return reply({ ok: true, ...result }, 201);
  } catch (error) {
    if (error instanceof MoveOutLockedError) return reply({ error: error.message }, 409);
    throw error;
  }
}
