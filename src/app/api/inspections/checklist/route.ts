import crypto from "crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { houseInspections, inspectionPhotos, plots, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  assertPlotScope,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { writeAuditLog } from "@/lib/audit";
import { formatKES } from "@/lib/format";
import {
  encodeMeta,
  validatePhotos,
  type SubmissionMeta,
} from "@/lib/submission-meta";

export const dynamic = "force-dynamic";

const checklistSchema = z.object({
  tenantId: z.string().trim().min(1, "Choose the unit").max(80),
  phase: z.enum(["move_in", "move_out"]).default("move_out"),
  meters: z
    .object({
      electricity: z.coerce.number().min(0).max(1_000_000).optional(),
      water: z.coerce.number().min(0).max(1_000_000).optional(),
    })
    .optional()
    .default({}),
  keys: z
    .object({
      returned: z.boolean().optional().default(false),
      count: z.coerce.number().int().min(0).max(50).optional().default(0),
      notes: z.string().trim().max(200).optional().default(""),
    })
    .optional()
    .default({ returned: false, count: 0, notes: "" }),
  items: z
    .array(
      z.object({
        area: z.string().trim().max(80),
        condition: z.enum(["good", "fair", "damaged", "missing"]),
        deduction: z.coerce.number().min(0).max(1_000_000).optional().default(0),
        notes: z.string().trim().max(200).optional().default(""),
      })
    )
    .max(30)
    .optional()
    .default([]),
  depositHeld: z.coerce.number().min(0).max(1_000_000).optional().default(0),
  arrears: z.coerce.number().min(0).max(1_000_000).optional().default(0),
  notes: z.string().trim().max(600).optional().default(""),
  photos: z.array(z.unknown()).max(6).optional().default([]),
});

/**
 * POST /api/inspections/checklist — move-in / move-out settlement sheet.
 *
 * Captures meter readings, key return, itemised deductions and arrears, then
 * computes the refundable deposit:
 *
 *   deductions = Σ item deductions
 *   refundable = max(0, depositHeld − deductions − arrears)
 *   shortfall  = max(0, deductions + arrears − depositHeld)
 *
 * The settlement is stored on the unit's `house_inspections` row (notes carry a
 * structured envelope, photos go to `inspection_photos`) and in the audit log.
 * No ledger row is created here — the admin applies the settlement.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(
      actor,
      ["admin", "caretaker", "landlord"],
      "file an inspection checklist"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = checklistSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid checklist payload" },
        { status: 400 }
      );
    }

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(
        and(eq(tenants.id, parsed.data.tenantId), eq(tenants.agencyId, actor.agencyId))
      )
      .limit(1);
    if (!tenant) {
      return Response.json({ error: "Unit not found in this agency." }, { status: 404 });
    }

    const [plot] = await db.select().from(plots).where(eq(plots.id, tenant.plotId)).limit(1);
    if (plot) {
      const scopeErr = assertPlotScope(actor, plot, "file this checklist");
      if (scopeErr) return scopeErr;
    }

    const photoCheck = validatePhotos(parsed.data.photos);
    if (!photoCheck.ok) {
      return Response.json({ error: photoCheck.error, code: "PHOTO_LIMIT" }, { status: 400 });
    }

    const deductions = parsed.data.items.reduce(
      (sum, item) => sum + (Number(item.deduction) || 0),
      0
    );
    const depositHeld = parsed.data.depositHeld || Number(tenant.depositAmount) || 0;
    const arrears = parsed.data.arrears || Number(tenant.arrearsBroughtForward) || 0;
    const refundable = Math.max(0, Math.round((depositHeld - deductions - arrears) * 100) / 100);
    const shortfall = Math.max(0, Math.round((deductions + arrears - depositHeld) * 100) / 100);

    const now = new Date();
    const actorName = actor.actorName || actor.role;
    const meta: SubmissionMeta = {
      kind: "checklist",
      workflow: "caretaker_submitted",
      checklist: {},
      checklistNotes: parsed.data.notes,
      photos: photoCheck.photos,
      meter:
        parsed.data.meters.water !== undefined
          ? {
              reading: parsed.data.meters.water,
              unit: "m3",
              readingDate: now.toISOString().slice(0, 10),
            }
          : undefined,
      submittedByRole:
        actor.role === "caretaker" || actor.role === "landlord" ? actor.role : "admin",
      submittedByName: actorName,
      submittedAt: now.toISOString(),
      deposit: {
        refund: refundable,
        deductions,
        note: `Deposit ${formatKES(depositHeld)} − deductions ${formatKES(deductions)} − arrears ${formatKES(arrears)}`,
      },
      adminNotes: "",
    };

    const humanText = [
      `${parsed.data.phase === "move_in" ? "Move-in" : "Move-out"} settlement — ${tenant.unitNumber} (${tenant.fullName})`,
      parsed.data.meters.electricity !== undefined
        ? `Electricity meter: ${parsed.data.meters.electricity} kWh`
        : "",
      parsed.data.meters.water !== undefined ? `Water meter: ${parsed.data.meters.water} m³` : "",
      `Keys: ${parsed.data.keys.returned ? `returned (${parsed.data.keys.count})` : "not returned"}`,
      parsed.data.items.length > 0
        ? `Items: ${parsed.data.items
            .map((item) => `${item.area} ${item.condition}${item.deduction ? ` -${formatKES(item.deduction)}` : ""}`)
            .join("; ")}`
        : "",
      `Deposit held: ${formatKES(depositHeld)} · Deductions: ${formatKES(deductions)} · Arrears: ${formatKES(arrears)}`,
      `Refundable: ${formatKES(refundable)}${shortfall > 0 ? ` · Tenant owes ${formatKES(shortfall)}` : ""}`,
      parsed.data.notes,
    ]
      .filter(Boolean)
      .join("\n");

    const encoded = encodeMeta(humanText, meta);

    const [existing] = await db
      .select()
      .from(houseInspections)
      .where(
        and(
          eq(houseInspections.agencyId, actor.agencyId),
          eq(houseInspections.tenantId, tenant.id)
        )
      )
      .limit(1);

    const isMoveIn = parsed.data.phase === "move_in";
    const values = {
      [`${isMoveIn ? "moveInNotes" : "moveOutNotes"}`]: encoded,
      damageDeductionEstimate: deductions,
      comparisonSummary: `Deposit ${formatKES(depositHeld)} · deductions ${formatKES(deductions)} · arrears ${formatKES(arrears)} · refundable ${formatKES(refundable)}${shortfall > 0 ? ` · owed ${formatKES(shortfall)}` : ""}`,
      updatedAt: now,
    };

    const inspection = existing
      ? (
          await db
            .update(houseInspections)
            .set(values)
            .where(eq(houseInspections.id, existing.id))
            .returning()
        )[0]
      : (
          await db
            .insert(houseInspections)
            .values({
              id: `insp-${crypto.randomUUID().slice(0, 12)}`,
              agencyId: actor.agencyId,
              plotId: tenant.plotId,
              tenantId: tenant.id,
              agreementId: "",
              moveInNotes: isMoveIn ? encoded : "",
              moveOutNotes: isMoveIn ? "" : encoded,
              moveInSignedAt: isMoveIn ? now.toISOString() : "",
              moveInSignedBy: isMoveIn ? actorName : "",
              moveOutSignedAt: isMoveIn ? "" : now.toISOString(),
              moveOutSignedBy: isMoveIn ? "" : actorName,
              comparisonSummary: values.comparisonSummary,
              damageDeductionEstimate: deductions,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
        )[0];

    if (photoCheck.photos.length > 0) {
      await db.insert(inspectionPhotos).values(
        photoCheck.photos.map((photo, index) => ({
          id: `iph-${crypto.randomUUID().slice(0, 12)}`,
          inspectionId: inspection.id,
          agencyId: actor.agencyId,
          plotId: tenant.plotId,
          tenantId: tenant.id,
          agreementId: "",
          phase: parsed.data.phase,
          areaLabel: parsed.data.items[index]?.area || `Photo ${index + 1}`,
          photoUrl: photo.dataUrl,
          fileName: photo.name ?? "",
          conditionStatus: parsed.data.items[index]?.condition ?? "noted",
          notes: parsed.data.items[index]?.notes ?? "",
          uploadedByRole: actor.role,
          uploadedByName: actorName,
          isLocked: false,
          lockedAt: "",
          capturedAt: now.toISOString(),
          createdAt: now,
        }))
      );
    }

    await writeAuditLog({
      agencyId: actor.agencyId,
      actorRole: actor.role,
      actorName,
      actorPortal: actor.role,
      actorScope: actor.sessionId ? `session:${actor.sessionId}` : "",
      action: "inspection.checklist_settled",
      entityType: "house_inspection",
      entityId: inspection.id,
      summary: `${parsed.data.phase} settlement for ${tenant.unitNumber}: refundable ${formatKES(refundable)}${shortfall > 0 ? `, owed ${formatKES(shortfall)}` : ""}`,
      after: {
        waterMeter: parsed.data.meters.water ?? null,
        electricityMeter: parsed.data.meters.electricity ?? null,
        keys: parsed.data.keys,
        deductions,
        depositHeld,
        arrears,
        refundable,
        shortfall,
      },
      metadata: { items: parsed.data.items.length, photos: photoCheck.photos.length },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        inspectionId: inspection.id,
        phase: parsed.data.phase,
        unitNumber: tenant.unitNumber,
        tenantName: tenant.fullName,
        meters: parsed.data.meters,
        keys: parsed.data.keys,
        deductions,
        depositHeld,
        arrears,
        refundable,
        shortfall,
        summary: values.comparisonSummary,
      },
      { status: 201 }
    );
  });
}
