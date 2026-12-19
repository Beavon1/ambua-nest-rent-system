import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  houseInspections,
  inspectionPhotos,
  plots,
  systemNotifications,
  tenants,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { getTodayISO } from "@/lib/format";
import {
  assertPlotScope,
  forbiddenResponse,
  requireRoles,
  resolveActorContext,
  assertTenantScope,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const patchInspectionSchema = z.object({
  action: z
    .enum(["update_notes", "lock_move_in", "lock_move_out"])
    .default("update_notes"),
  moveInNotes: z.string().trim().max(2000).optional(),
  moveOutNotes: z.string().trim().max(2000).optional(),
  comparisonSummary: z.string().trim().max(3000).optional(),
  damageDeductionEstimate: z.coerce.number().min(0).optional(),
  signerName: z.string().trim().max(160).optional(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );
    const denied = requireRoles(
      actor,
      ["admin", "caretaker", "tenant"],
      "modify or sign off house inspection records (Landlords have read-only access)"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = patchInspectionSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid inspection update" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(houseInspections)
        .where(eq(houseInspections.id, id))
        .limit(1);

      if (!existing) {
        return { error: "House inspection record not found", status: 404 as const };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, existing.plotId))
        .limit(1);
      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, existing.tenantId))
        .limit(1);

      if (!plot) {
        return { error: "Plot not found", status: 404 as const };
      }

      const scopeErr = assertPlotScope(
        actor,
        plot,
        "update house inspection records for this plot"
      );
      if (scopeErr) return { response: scopeErr };

      const tenantErr = assertTenantScope(
        actor,
        existing.tenantId,
        "update another tenant's inspection"
      );
      if (tenantErr) return { response: tenantErr };

      if (
        actor.role === "tenant" &&
        actor.tenantId &&
        actor.tenantId !== existing.tenantId
      ) {
        return {
          response: forbiddenResponse(
            "Forbidden: Tenants can only update their own unit inspection."
          ),
        };
      }

      const now = new Date();
      const nowIso = now.toISOString();
      const today = getTodayISO();

      if (parsed.data.action === "lock_move_in") {
        if (existing.moveInLocked) {
          return {
            error: "Move-In inspection is already Signed & Locked (Immutable).",
            status: 403 as const,
          };
        }
        const signer =
          parsed.data.signerName ||
          tenant?.fullName ||
          plot?.caretakerName ||
          "Agent / Tenant Sign-Off";

        const [updated] = await db
          .update(houseInspections)
          .set({
            moveInNotes:
              parsed.data.moveInNotes !== undefined
                ? parsed.data.moveInNotes
                : existing.moveInNotes,
            moveInSignedAt: today,
            moveInSignedBy: signer,
            moveInLocked: true,
            moveInLockedAt: nowIso,
            updatedAt: now,
          })
          .where(eq(houseInspections.id, id))
          .returning();

        await db
          .update(inspectionPhotos)
          .set({ isLocked: true, lockedAt: nowIso })
          .where(
            and(
              eq(inspectionPhotos.inspectionId, id),
              eq(inspectionPhotos.phase, "move_in"),
              eq(inspectionPhotos.isLocked, false)
            )
          );

        if (plot) {
          await db.insert(systemNotifications).values({
            id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
            agencyId: plot.agencyId,
            recipientRole: "agent",
            category: "inspection",
            title: `Move-In Inspection Signed & Locked — ${plot.name} (${tenant?.unitNumber ?? ""})`,
            message: `Check-In condition record & photos signed off by ${signer} and permanently locked (immutable).`,
            relatedId: id,
          });
        }

        return { inspection: updated, status: 200 as const };
      }

      if (parsed.data.action === "lock_move_out") {
        if (existing.moveOutLocked) {
          return {
            error: "Move-Out inspection is already Signed & Locked (Immutable).",
            status: 403 as const,
          };
        }
        const signer =
          parsed.data.signerName ||
          plot?.caretakerName ||
          "Agent / Caretaker Exit Sign-Off";

        const [updated] = await db
          .update(houseInspections)
          .set({
            moveOutNotes:
              parsed.data.moveOutNotes !== undefined
                ? parsed.data.moveOutNotes
                : existing.moveOutNotes,
            comparisonSummary:
              parsed.data.comparisonSummary !== undefined
                ? parsed.data.comparisonSummary
                : existing.comparisonSummary,
            damageDeductionEstimate:
              parsed.data.damageDeductionEstimate !== undefined
                ? parsed.data.damageDeductionEstimate
                : existing.damageDeductionEstimate,
            moveOutSignedAt: today,
            moveOutSignedBy: signer,
            moveOutLocked: true,
            moveOutLockedAt: nowIso,
            updatedAt: now,
          })
          .where(eq(houseInspections.id, id))
          .returning();

        await db
          .update(inspectionPhotos)
          .set({ isLocked: true, lockedAt: nowIso })
          .where(
            and(
              eq(inspectionPhotos.inspectionId, id),
              eq(inspectionPhotos.phase, "move_out"),
              eq(inspectionPhotos.isLocked, false)
            )
          );

        if (plot) {
          await db.insert(systemNotifications).values([
            {
              id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
              agencyId: plot.agencyId,
              recipientRole: "agent",
              category: "inspection",
              title: `Move-Out Inspection Signed & Locked — ${plot.name} (${tenant?.unitNumber ?? ""})`,
              message: `Check-Out comparison & damage assessment signed off by ${signer} and permanently locked.`,
              relatedId: id,
            },
            {
              id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
              agencyId: plot.agencyId,
              recipientRole: "caretaker",
              category: "inspection",
              title: `Move-Out Inspection Locked — ${plot.name} (${tenant?.unitNumber ?? ""})`,
              message: `Move-Out photos & comparison summary locked by ${signer}. Printable report ready.`,
              relatedId: id,
            },
          ]);
        }

        return { inspection: updated, status: 200 as const };
      }

      // action === "update_notes"
      if (parsed.data.moveInNotes !== undefined && existing.moveInLocked) {
        return {
          error:
            "Move-In notes are Signed & Locked (Immutable) and cannot be edited.",
          status: 403 as const,
        };
      }
      if (
        (parsed.data.moveOutNotes !== undefined ||
          parsed.data.comparisonSummary !== undefined ||
          parsed.data.damageDeductionEstimate !== undefined) &&
        existing.moveOutLocked
      ) {
        return {
          error:
            "Move-Out inspection notes & comparison summary are Signed & Locked (Immutable) and cannot be edited.",
          status: 403 as const,
        };
      }

      const patch: Record<string, unknown> = { updatedAt: now };
      if (parsed.data.moveInNotes !== undefined)
        patch.moveInNotes = parsed.data.moveInNotes;
      if (parsed.data.moveOutNotes !== undefined)
        patch.moveOutNotes = parsed.data.moveOutNotes;
      if (parsed.data.comparisonSummary !== undefined)
        patch.comparisonSummary = parsed.data.comparisonSummary;
      if (parsed.data.damageDeductionEstimate !== undefined)
        patch.damageDeductionEstimate = parsed.data.damageDeductionEstimate;

      const [updated] = await db
        .update(houseInspections)
        .set(patch)
        .where(eq(houseInspections.id, id))
        .returning();

      return { inspection: updated, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ inspection: result.inspection });
  } catch (error) {
    console.error("[PATCH /api/inspections/[id]] Error:", error);
    const msg =
      error instanceof Error ? error.message : "Failed to update inspection";
    const status = msg.includes("Immutable") ? 403 : 500;
    return Response.json({ error: msg }, { status });
  }
}
