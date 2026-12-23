import crypto from "crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { houseInspections, inspectionPhotos, tenants } from "@/db/schema";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import { writeAuditLog } from "@/lib/audit";
import {
  CHECKLIST_ITEMS,
  advanceWorkflow,
  encodeMeta,
  toAmount,
  validatePhotos,
  type ChecklistState,
  type SubmissionMeta,
} from "@/lib/submission-meta";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const checklistValue = z.enum(["pass", "attention", "fail"]);

const inspectionSchema = z.object({
  tenantId: z.string().trim().min(1, "Choose the unit").max(80),
  phase: z.enum(["move_in", "move_out"]),
  checklist: z
    .object({
      keys: checklistValue.optional(),
      locks: checklistValue.optional(),
      switches: checklistValue.optional(),
      paint: checklistValue.optional(),
      cleanliness: checklistValue.optional(),
    })
    .default({}),
  notes: z.string().trim().max(600).optional().default(""),
  photos: z.array(z.unknown()).max(6).optional().default([]),
  keyHandoff: z
    .object({
      direction: z.enum(["handed_over", "returned"]),
      toName: z.string().trim().max(80).optional().default(""),
      at: z.string().trim().max(40).optional().default(""),
      note: z.string().trim().max(200).optional().default(""),
    })
    .optional(),
  meterReading: z.number().min(0).max(1_000_000).optional(),
  meterKind: z.enum(["m3", "kwh"]).optional(),
});

/**
 * POST /api/portal/[token]/inspection — move-in / move-out condition checklist,
 * key handoff timestamps and optional compressed condition photos.
 *
 * Reuses `house_inspections` (notes column carries the workflow envelope) and
 * `inspection_photos` for images. Occupancy status is NOT changed here — the
 * admin confirms the checklist, exactly like the existing inspection flow.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;

    const { link, role, plotIds } = resolved.value;
    if (role !== "caretaker") {
      return Response.json(
        { error: "Only caretaker links can file condition checklists.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = inspectionSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Check the checklist details.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, parsed.data.tenantId), eq(tenants.agencyId, link.agencyId)))
      .limit(1);

    if (!tenant) {
      return Response.json(
        { error: "That unit was not found in this workspace.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!plotIds.includes(tenant.plotId)) {
      return Response.json(
        { error: "This link can only file checklists for its own property.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const photos = validatePhotos(parsed.data.photos);
    if (!photos.ok) {
      return Response.json(
        { error: photos.error, code: "PHOTO_LIMIT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const now = new Date();
    const actorName = link.recipientName || "Caretaker";
    const answered = CHECKLIST_ITEMS.reduce(
      (count, item) => (parsed.data.checklist[item.key] ? count + 1 : count),
      0
    );
    if (answered === 0) {
      return Response.json(
        {
          error: "Tick at least one item (keys, locks, switches, paint or cleanliness).",
          code: "EMPTY_CHECKLIST",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const checklist = parsed.data.checklist as Partial<Record<string, ChecklistState>>;
    const meta: SubmissionMeta = advanceWorkflow(
      {
        kind: "checklist",
        workflow: "caretaker_submitted",
        checklist: checklist as SubmissionMeta["checklist"],
        checklistNotes: parsed.data.notes,
        photos: photos.photos,
        keyHandoff: parsed.data.keyHandoff
          ? {
              direction: parsed.data.keyHandoff.direction,
              toName: parsed.data.keyHandoff.toName,
              at: parsed.data.keyHandoff.at || now.toISOString(),
              note: parsed.data.keyHandoff.note,
            }
          : undefined,
        meter:
          parsed.data.meterReading !== undefined
            ? {
                reading: toAmount(parsed.data.meterReading),
                unit: parsed.data.meterKind ?? "m3",
                readingDate: now.toISOString().slice(0, 10),
              }
            : undefined,
        submittedByToken: link.id,
        submittedByRole: "caretaker",
        submittedByName: actorName,
        submittedAt: now.toISOString(),
      },
      "caretaker_submitted",
      { by: actorName, role: "caretaker", note: `${parsed.data.phase} checklist` },
      now
    );

    const summaryParts = CHECKLIST_ITEMS.filter((item) => parsed.data.checklist[item.key]).map(
      (item) => `${item.label}: ${parsed.data.checklist[item.key]}`
    );
    const cleanNotes = sanitizeMultilineText(parsed.data.notes, 600);
    const humanText = `${parsed.data.phase === "move_in" ? "Move-in" : "Move-out"} condition checklist for Unit ${tenant.unitNumber} — ${summaryParts.join("; ")}${
      cleanNotes ? `. Notes: ${sanitizePlainLine(cleanNotes, 600)}` : ""
    }`;
    const encoded = encodeMeta(humanText, meta);

    const [existing] = await db
      .select()
      .from(houseInspections)
      .where(
        and(
          eq(houseInspections.agencyId, link.agencyId),
          eq(houseInspections.tenantId, tenant.id)
        )
      )
      .limit(1);

    const isMoveIn = parsed.data.phase === "move_in";
    if (existing && (isMoveIn ? existing.moveInLocked : existing.moveOutLocked)) {
      return Response.json(
        {
          error: isMoveIn
            ? "The move-in inspection is signed and locked. Add photos instead."
            : "The move-out inspection is signed and locked.",
          code: "INSPECTION_LOCKED",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }
    const values = isMoveIn
      ? { moveInNotes: encoded, moveInSignedAt: now.toISOString(), moveInSignedBy: actorName, updatedAt: now }
      : { moveOutNotes: encoded, moveOutSignedAt: now.toISOString(), moveOutSignedBy: actorName, updatedAt: now };

    const inspection = existing
      ? (
          await db
            .update(houseInspections)
            .set(values)
            .where(
              and(eq(houseInspections.id, existing.id), eq(houseInspections.agencyId, link.agencyId))
            )
            .returning()
        )[0]
      : (
          await db
            .insert(houseInspections)
            .values({
              id: `insp-${crypto.randomUUID().slice(0, 12)}`,
              agencyId: link.agencyId,
              plotId: tenant.plotId,
              tenantId: tenant.id,
              agreementId: "",
              moveInNotes: isMoveIn ? encoded : "",
              moveOutNotes: isMoveIn ? "" : encoded,
              moveInSignedAt: isMoveIn ? now.toISOString() : "",
              moveInSignedBy: isMoveIn ? actorName : "",
              moveOutSignedAt: isMoveIn ? "" : now.toISOString(),
              moveOutSignedBy: isMoveIn ? "" : actorName,
              comparisonSummary: "",
              damageDeductionEstimate: 0,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
        )[0];

    // Photos live in `inspection_photos`, keyed to the inspection row.
    if (photos.photos.length > 0) {
      await db.insert(inspectionPhotos).values(
        photos.photos.map((photo, index) => ({
          id: `iph-${crypto.randomUUID().slice(0, 12)}`,
          inspectionId: inspection.id,
          agencyId: link.agencyId,
          plotId: tenant.plotId,
          tenantId: tenant.id,
          agreementId: "",
          phase: parsed.data.phase,
          areaLabel: `Caretaker photo ${index + 1}`,
          photoUrl: photo.dataUrl,
          fileName: photo.name ?? "",
          conditionStatus: "noted",
          notes: parsed.data.notes,
          uploadedByRole: "caretaker",
          uploadedByName: actorName,
          isLocked: false,
          lockedAt: "",
          capturedAt: now.toISOString(),
          createdAt: now,
        }))
      );
    }

    await writeAuditLog({
      agencyId: link.agencyId,
      actorRole: "caretaker",
      actorName,
      actorPortal: "caretaker",
      actorScope: `portal_link:${link.id}`,
      action: "inspection.checklist_submitted",
      entityType: "house_inspection",
      entityId: inspection.id,
      summary: `${parsed.data.phase === "move_in" ? "Move-in" : "Move-out"} checklist for ${tenant.unitNumber} (${answered} items, ${photos.photos.length} photos)`,
      after: {
        tenantId: tenant.id,
        unitNumber: tenant.unitNumber,
        phase: parsed.data.phase,
        checklist,
        photos: photos.photos.length,
        workflow: meta.workflow,
        keyHandoff: meta.keyHandoff ?? null,
      },
      metadata: { source: "portal_link", portalLinkId: link.id },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        submission: {
          id: inspection.id,
          kind: "checklist",
          unitNumber: tenant.unitNumber,
          phase: parsed.data.phase,
          photos: photos.photos.length,
          workflow: meta.workflow,
        },
        message: `${
          parsed.data.phase === "move_in" ? "Move-in" : "Move-out"
        } checklist saved for ${tenant.unitNumber}.`,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  });
}
