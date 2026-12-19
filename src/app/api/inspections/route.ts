import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  agreements,
  houseInspections,
  inspectionPhotos,
  plots,
  tenants,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { getTodayISO } from "@/lib/format";
import { inArray } from "drizzle-orm";
import {
  assertPlotScope,
  forbiddenResponse,
  isPlotAccessibleByActor,
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const uploadInspectionPhotoSchema = z.object({
  tenantId: z.string().trim().min(1, "Tenant / Unit is required"),
  agreementId: z.string().trim().optional().default(""),
  phase: z.enum(["move_in", "move_out"]).default("move_in"),
  areaLabel: z.string().trim().min(1, "Room / Area label is required").max(120),
  photoUrl: z
    .string()
    .min(20, "A valid photo image is required")
    .max(5_000_000),
  fileName: z.string().trim().max(260).optional().default(""),
  conditionStatus: z
    .enum(["good", "fair", "wear", "damage", "missing"])
    .optional()
    .default("good"),
  notes: z.string().trim().max(1500).optional().default(""),
  uploadedByRole: z
    .enum(["admin", "caretaker", "landlord", "tenant"])
    .optional()
    .default("admin"),
  uploadedByName: z.string().trim().max(160).optional().default(""),
  capturedAt: z.string().trim().optional().default(""),
});

export async function GET(request: NextRequest) {
  try {
    const tenantId = request.nextUrl.searchParams.get("tenantId");
    const agreementId = request.nextUrl.searchParams.get("agreementId");

    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const data = await withDatabaseReady(async () => {
      const agencyPlots = await db
        .select()
        .from(plots)
        .where(eq(plots.agencyId, actor.agencyId));
      const allowedPlotIds = agencyPlots
        .filter((p) => isPlotAccessibleByActor(actor, p))
        .map((p) => p.id);

      if (allowedPlotIds.length === 0) {
        return { inspections: [], photos: [] };
      }

      const filters = [
        eq(houseInspections.agencyId, actor.agencyId),
        inArray(houseInspections.plotId, allowedPlotIds),
      ];
      if (actor.role === "tenant" && actor.tenantId) {
        filters.push(eq(houseInspections.tenantId, actor.tenantId));
      } else if (tenantId) {
        filters.push(eq(houseInspections.tenantId, tenantId));
      }
      if (agreementId) {
        filters.push(eq(houseInspections.agreementId, agreementId));
      }

      const inspections = await db
        .select()
        .from(houseInspections)
        .where(and(...filters))
        .orderBy(desc(houseInspections.updatedAt));

      const insIds = inspections.map((i) => i.id);
      const photos =
        insIds.length > 0
          ? await db
              .select()
              .from(inspectionPhotos)
              .where(inArray(inspectionPhotos.inspectionId, insIds))
              .orderBy(
                asc(inspectionPhotos.areaLabel),
                desc(inspectionPhotos.createdAt)
              )
          : [];

      return { inspections, photos };
    });

    return Response.json(data);
  } catch (error) {
    console.error("[GET /api/inspections] Error:", error);
    return Response.json(
      { error: "Failed to load house inspections" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );
    const denied = requireRoles(
      actor,
      ["admin", "caretaker", "tenant"],
      "upload house inspection photos (Landlords have read-only inspection access)"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = uploadInspectionPhotoSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid inspection photo payload",
        },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, parsed.data.tenantId))
        .limit(1);

      if (!tenant) {
        return { error: "Selected tenant not found", status: 404 as const };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, tenant.plotId))
        .limit(1);

      if (!plot) {
        return { error: "Plot not found", status: 404 as const };
      }

      const scopeErr = assertPlotScope(
        actor,
        plot,
        "upload inspection photos for this plot"
      );
      if (scopeErr) return { response: scopeErr };

      if (
        actor.role === "tenant" &&
        actor.tenantId &&
        actor.tenantId !== tenant.id
      ) {
        return {
          response: forbiddenResponse(
            "Forbidden: Tenants can only upload inspection photos for their own unit."
          ),
        };
      }

      // Find linked agreement if provided or latest for tenant
      let resolvedAgreementId = parsed.data.agreementId;
      let linkedAgreement = null;
      if (resolvedAgreementId) {
        const [ag] = await db
          .select()
          .from(agreements)
          .where(eq(agreements.id, resolvedAgreementId))
          .limit(1);
        linkedAgreement = ag ?? null;
      } else {
        const [ag] = await db
          .select()
          .from(agreements)
          .where(eq(agreements.tenantId, tenant.id))
          .orderBy(desc(agreements.createdAt))
          .limit(1);
        linkedAgreement = ag ?? null;
        if (ag) resolvedAgreementId = ag.id;
      }

      // Find or create parent house_inspections record for this tenant
      let [inspection] = await db
        .select()
        .from(houseInspections)
        .where(eq(houseInspections.tenantId, tenant.id))
        .orderBy(desc(houseInspections.createdAt))
        .limit(1);

      const now = new Date();
      if (!inspection) {
        const [createdIns] = await db
          .insert(houseInspections)
          .values({
            id: `ins-${crypto.randomUUID().slice(0, 12)}`,
            agencyId: plot.agencyId,
            plotId: plot.id,
            tenantId: tenant.id,
            agreementId: resolvedAgreementId,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        inspection = createdIns;
      }

      // STRICT IMMUTABILITY CHECKS:
      if (parsed.data.phase === "move_in") {
        if (inspection.moveInLocked) {
          return {
            error:
              "Before Move-In (Check-In) inspection is Signed & Locked (Immutable). New Move-In photos cannot be added.",
            status: 403 as const,
          };
        }
        if (
          linkedAgreement &&
          (linkedAgreement.isLocked ||
            linkedAgreement.workflowStage === "executed")
        ) {
          return {
            error:
              "The linked Tenancy Agreement is already Signed & Locked (Immutable). Move-In photos cannot be altered after agreement execution.",
            status: 403 as const,
          };
        }
      }

      if (parsed.data.phase === "move_out" && inspection.moveOutLocked) {
        return {
          error:
            "At Move-Out (Check-Out) inspection is Signed & Locked (Immutable). New Move-Out photos cannot be added.",
          status: 403 as const,
        };
      }

      const [photo] = await db
        .insert(inspectionPhotos)
        .values({
          id: `iph-${crypto.randomUUID().slice(0, 12)}`,
          inspectionId: inspection.id,
          agencyId: plot.agencyId,
          plotId: plot.id,
          tenantId: tenant.id,
          agreementId: resolvedAgreementId,
          phase: parsed.data.phase,
          areaLabel: parsed.data.areaLabel,
          photoUrl: parsed.data.photoUrl,
          fileName: parsed.data.fileName,
          conditionStatus: parsed.data.conditionStatus,
          notes: parsed.data.notes,
          uploadedByRole: parsed.data.uploadedByRole,
          uploadedByName:
            parsed.data.uploadedByName ||
            (parsed.data.uploadedByRole === "caretaker"
              ? plot.caretakerName || "Caretaker"
              : parsed.data.uploadedByRole === "tenant"
              ? tenant.fullName
              : "Admin / Agent"),
          isLocked: false,
          capturedAt: parsed.data.capturedAt || getTodayISO(),
          createdAt: now,
        })
        .returning();

      return { inspection, photo, status: 201 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json(
      { inspection: result.inspection, photo: result.photo },
      { status: 201 }
    );
  } catch (error) {
    console.error("[POST /api/inspections] Error:", error);
    return Response.json(
      { error: "Failed to upload inspection photo" },
      { status: 500 }
    );
  }
}
