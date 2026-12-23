/**
 * Move-in and move-out condition photos, including move-in photos added after
 * signing.
 *
 * A signed agreement, its signature and the photos locked with it are never
 * touched: late photos are *appended* as new rows, stamped with who added them
 * and when, and locked immediately so they cannot be quietly swapped later.
 */
import crypto from "crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { agreements, houseInspections, inspectionPhotos, plots, tenants } from "@/db/schema";
import { getTodayISO } from "./format";
import type { SubmissionPhoto } from "./submission-meta";

export const PHOTO_CONDITIONS = ["good", "fair", "wear", "damage", "missing"] as const;
export type PhotoCondition = (typeof PHOTO_CONDITIONS)[number];

export class MoveOutLockedError extends Error {
  constructor() {
    super("The move-out inspection is signed and locked. No more photos can be added.");
  }
}

export interface AppendedPhotos {
  inspectionId: string;
  photoIds: string[];
  postSigning: boolean;
  agreementId: string;
}

export async function appendMoveInPhotos(input: {
  tenant: typeof tenants.$inferSelect;
  plot: typeof plots.$inferSelect;
  photos: SubmissionPhoto[];
  areaLabel: string;
  conditionStatus: PhotoCondition;
  notes: string;
  uploadedByRole: "admin" | "caretaker";
  uploadedByName: string;
  /** Defaults to `move_in`. */
  phase?: "move_in" | "move_out";
  /** Set by offline uploads: sending the same photos again adds nothing. */
  clientRef?: string;
}): Promise<AppendedPhotos> {
  const { tenant, plot, phase = "move_in" } = input;
  return db.transaction(async (tx) => {
    // Serialises with a second upload, so one inspection record is created.
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenant.id)).for("update");

    const [agreement] = await tx
      .select()
      .from(agreements)
      .where(eq(agreements.tenantId, tenant.id))
      .orderBy(desc(agreements.isLocked), desc(agreements.createdAt))
      .limit(1);
    let [inspection] = await tx
      .select()
      .from(houseInspections)
      .where(eq(houseInspections.tenantId, tenant.id))
      .orderBy(desc(houseInspections.createdAt))
      .limit(1);

    const now = new Date();
    if (!inspection) {
      [inspection] = await tx
        .insert(houseInspections)
        .values({
          id: `ins-${crypto.randomUUID().slice(0, 12)}`,
          agencyId: plot.agencyId,
          plotId: plot.id,
          tenantId: tenant.id,
          agreementId: agreement?.id ?? "",
          createdAt: now,
          updatedAt: now,
        })
        .returning();
    } else {
      await tx
        .update(houseInspections)
        .set({ updatedAt: now })
        .where(eq(houseInspections.id, inspection.id));
    }

    if (phase === "move_out" && inspection.moveOutLocked) throw new MoveOutLockedError();
    const postSigning =
      phase === "move_in" &&
      Boolean(
        inspection.moveInLocked ||
          agreement?.isLocked ||
          agreement?.workflowStage === "executed" ||
          agreement?.signedAt
      );
    const rows = input.photos.map((photo, index) => ({
      id: `iph-${
        input.clientRef
          ? crypto
              .createHash("sha256")
              .update(`${tenant.id}|${input.clientRef}|${index}`)
              .digest("hex")
              .slice(0, 24)
          : crypto.randomUUID().slice(0, 12)
      }`,
      inspectionId: inspection.id,
      agencyId: plot.agencyId,
      plotId: plot.id,
      tenantId: tenant.id,
      agreementId: agreement?.id ?? inspection.agreementId,
      phase,
      areaLabel: input.areaLabel,
      photoUrl: photo.dataUrl,
      fileName: photo.name ?? "",
      conditionStatus: input.conditionStatus,
      notes: input.notes,
      uploadedByRole: input.uploadedByRole,
      uploadedByName: input.uploadedByName,
      isLocked: postSigning,
      lockedAt: postSigning ? now.toISOString() : "",
      addedPostSigning: postSigning,
      capturedAt: getTodayISO(),
      createdAt: now,
    }));
    await tx.insert(inspectionPhotos).values(rows).onConflictDoNothing();
    return {
      inspectionId: inspection.id,
      photoIds: rows.map((row) => row.id),
      postSigning,
      agreementId: agreement?.id ?? "",
    };
  });
}

export interface PortalConditionPhoto {
  id: string;
  areaLabel: string;
  photoUrl: string;
  conditionStatus: string;
  notes: string;
  uploadedByName: string;
  addedPostSigning: boolean;
  createdAt: string;
}

export interface PortalConditionUnit {
  tenantId: string;
  unitNumber: string;
  tenantName: string;
  photoCount: number;
  ackRequestedAt: string;
  ackAt: string;
  ackName: string;
}

/** Units with move-in photos. Counts only — images are loaded per unit. */
export async function listConditionUnits(input: {
  agencyId: string;
  plotIds: string[];
  tenantId?: string;
}): Promise<PortalConditionUnit[]> {
  if (input.plotIds.length === 0 && !input.tenantId) return [];
  const rows = await db
    .select({
      photoId: inspectionPhotos.id,
      tenantId: tenants.id,
      unitNumber: tenants.unitNumber,
      tenantName: tenants.fullName,
      ackRequestedAt: houseInspections.tenantAckRequestedAt,
      ackAt: houseInspections.tenantAckAt,
      ackName: houseInspections.tenantAckName,
    })
    .from(inspectionPhotos)
    .innerJoin(houseInspections, eq(houseInspections.id, inspectionPhotos.inspectionId))
    .innerJoin(tenants, eq(tenants.id, inspectionPhotos.tenantId))
    .where(
      and(
        eq(inspectionPhotos.agencyId, input.agencyId),
        eq(inspectionPhotos.phase, "move_in"),
        input.tenantId
          ? eq(inspectionPhotos.tenantId, input.tenantId)
          : inArray(inspectionPhotos.plotId, input.plotIds)
      )
    )
    .orderBy(asc(tenants.unitNumber));
  const units = new Map<string, PortalConditionUnit>();
  for (const { photoId: _photoId, ...row } of rows) {
    void _photoId;
    const unit = units.get(row.tenantId);
    if (unit) unit.photoCount += 1;
    else units.set(row.tenantId, { ...row, photoCount: 1 });
  }
  return [...units.values()];
}

export async function loadConditionPhotos(
  agencyId: string,
  tenantId: string
): Promise<PortalConditionPhoto[]> {
  const rows = await db
    .select()
    .from(inspectionPhotos)
    .where(
      and(
        eq(inspectionPhotos.agencyId, agencyId),
        eq(inspectionPhotos.tenantId, tenantId),
        eq(inspectionPhotos.phase, "move_in")
      )
    )
    .orderBy(desc(inspectionPhotos.createdAt))
    .limit(40);
  return rows.map((row) => ({
    id: row.id,
    areaLabel: row.areaLabel,
    photoUrl: row.photoUrl,
    conditionStatus: row.conditionStatus,
    notes: row.notes,
    uploadedByName: row.uploadedByName,
    addedPostSigning: row.addedPostSigning,
    createdAt: row.createdAt.toISOString(),
  }));
}

/** Records the tenant's acknowledgment on the inspection they were asked about. */
export async function acknowledgeMoveInPhotos(input: {
  agencyId: string;
  tenantId: string;
  name: string;
}): Promise<{ inspectionId: string } | null> {
  const [requested] = await db
    .select({ id: houseInspections.id })
    .from(houseInspections)
    .where(
      and(
        eq(houseInspections.agencyId, input.agencyId),
        eq(houseInspections.tenantId, input.tenantId),
        eq(houseInspections.tenantAckAt, "")
      )
    )
    .orderBy(desc(houseInspections.tenantAckRequestedAt))
    .limit(1);
  if (!requested) return null;
  await db
    .update(houseInspections)
    .set({ tenantAckAt: new Date().toISOString(), tenantAckName: input.name })
    .where(and(eq(houseInspections.id, requested.id), eq(houseInspections.tenantAckAt, "")));
  return { inspectionId: requested.id };
}
