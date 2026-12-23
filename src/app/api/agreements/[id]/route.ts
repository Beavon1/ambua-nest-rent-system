import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  agreements,
  houseInspections,
  inspectionPhotos,
  plots,
  systemNotifications,
  tenants,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq, or } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { getTodayISO } from "@/lib/format";
import {
  assertPlotScope,
  assertSameAgency,
  forbiddenResponse,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const updateAgreementSchema = z.object({
  action: z
    .enum([
      "edit",
      "caretaker_approve",
      "agent_stamp",
      "landlord_stamp",
      "tenant_sign_online",
      "tenant_upload_signed",
    ])
    .optional()
    .default("edit"),
  agreementDate: z.string().trim().optional(),
  startDate: z.string().trim().optional(),
  endDate: z.string().trim().optional(),
  monthlyRent: z.coerce.number().min(0).optional(),
  depositAmount: z.coerce.number().min(0).optional(),
  rentDueDay: z.coerce.number().int().min(1).max(31).optional(),
  rentDueTime: z.string().trim().max(30).optional(),
  lockoutPenalty: z.coerce.number().min(0).optional(),
  agreementFee: z.coerce.number().min(0).optional(),
  noticePeriodDays: z.coerce.number().int().min(1).max(365).optional(),
  status: z.enum(["active", "expired", "terminated"]).optional(),
  terms: z.string().trim().max(12000).optional(),
  signedAt: z.string().trim().optional(),
  notes: z.string().trim().max(1000).optional(),
  landlordStampLabel: z.string().trim().max(120).optional(),
  tenantSignatureName: z.string().trim().max(160).optional(),
  tenantSignatureData: z.string().max(4_000_000).optional(),
  signedFileName: z.string().trim().max(260).optional(),
  signedFileUrl: z.string().max(6_000_000).optional(),
});

async function lockLinkedMoveInInspection(
  agreementId: string,
  tenantId: string,
  signerName: string,
  today: string,
  lockedAtIso: string
) {
  const matchedInspections = await db
    .select()
    .from(houseInspections)
    .where(
      or(
        eq(houseInspections.agreementId, agreementId),
        eq(houseInspections.tenantId, tenantId)
      )
    );

  for (const ins of matchedInspections) {
    if (!ins.moveInLocked) {
      await db
        .update(houseInspections)
        .set({
          agreementId: ins.agreementId || agreementId,
          moveInLocked: true,
          moveInLockedAt: lockedAtIso,
          moveInSignedAt: ins.moveInSignedAt || today,
          moveInSignedBy: ins.moveInSignedBy || signerName,
          updatedAt: new Date(),
        })
        .where(eq(houseInspections.id, ins.id));
    }

    await db
      .update(inspectionPhotos)
      .set({
        isLocked: true,
        lockedAt: lockedAtIso,
      })
      .where(
        and(
          eq(inspectionPhotos.inspectionId, ins.id),
          eq(inspectionPhotos.phase, "move_in"),
          eq(inspectionPhotos.isLocked, false)
        )
      );
  }
}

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
    const parsed = updateAgreementSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid agreement update",
        },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(agreements)
        .where(eq(agreements.id, id))
        .limit(1);

      if (!existing) {
        return { error: "Agreement not found", status: 404 as const };
      }

      // STRICT IMMUTABILITY GUARD: Signed & Locked agreements cannot be edited or overwritten
      if (existing.isLocked || existing.workflowStage === "executed") {
        return {
          error:
            "This tenancy agreement is Signed & Locked (Immutable). Terms, dates, figures, and signatures cannot be altered once signed.",
          status: 403 as const,
        };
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
        "act on this tenancy agreement"
      );
      if (scopeErr) return { response: scopeErr };

      // Strict per-action RBAC enforcement
      const requestedAction = parsed.data.action;
      if (requestedAction === "edit" || requestedAction === "agent_stamp") {
        const denied = requireRoles(
          actor,
          ["admin"],
          requestedAction === "agent_stamp"
            ? "apply the official Agent stamp"
            : "edit draft tenancy agreement terms"
        );
        if (denied) return { response: denied };
      } else if (requestedAction === "caretaker_approve") {
        const denied = requireRoles(
          actor,
          ["admin", "caretaker"],
          "approve tenancy agreement as Caretaker"
        );
        if (denied) return { response: denied };
      } else if (requestedAction === "landlord_stamp") {
        const denied = requireRoles(
          actor,
          ["admin", "landlord"],
          "apply the Landlord Approved stamp"
        );
        if (denied) return { response: denied };
      } else if (
        requestedAction === "tenant_sign_online" ||
        requestedAction === "tenant_upload_signed"
      ) {
        const denied = requireRoles(
          actor,
          ["admin", "tenant"],
          "sign tenancy agreement as Tenant"
        );
        if (denied) return { response: denied };
        if (
          actor.role === "tenant" &&
          actor.tenantId &&
          actor.tenantId !== existing.tenantId
        ) {
          return {
            response: forbiddenResponse(
              "Forbidden: Tenants can only sign their own tenancy agreement."
            ),
          };
        }
      }

      const now = new Date();
      const nowIso = now.toISOString();
      const today = getTodayISO();
      let history: Array<Record<string, unknown>> = [];
      try {
        history = JSON.parse(existing.versionHistoryJson || "[]");
        if (!Array.isArray(history)) history = [];
      } catch {
        history = [];
      }

      const action = parsed.data.action;
      // Names come from the login, never from the request body.
      const signedInName = actor.actorName || "Agency Admin";
      const updatePatch: Record<string, unknown> = {
        updatedAt: now,
      };
      let nextVersion = existing.version || 1;
      let notifRole: "agent" | "caretaker" | "landlord" | "tenant" | null =
        null;
      let notifTitle = "";
      let notifMsg = "";
      let shouldLockMoveIn = false;
      let lockSigner = "";

      if (action === "caretaker_approve") {
        const approver =
          (actor.role === "caretaker" && actor.actorName) || plot?.caretakerName || "Assigned Caretaker";
        updatePatch.caretakerApprovedAt = today;
        updatePatch.caretakerApprovedBy = approver;
        updatePatch.caretakerNotes =
          parsed.data.notes || "Unit inspected & approved by caretaker.";
        updatePatch.workflowStage = "pending_agent";
        history.push({
          version: nextVersion,
          updatedAt: nowIso,
          updatedBy: signedInName,
          note: `Caretaker approved tenancy agreement${parsed.data.notes ? `: ${parsed.data.notes}` : "."}`,
          monthlyRent: existing.monthlyRent,
          depositAmount: existing.depositAmount,
          workflowStage: "pending_agent",
        });
        notifRole = "agent";
        notifTitle = `Caretaker Approved Agreement — ${plot?.name ?? ""} (${tenant?.unitNumber ?? ""})`;
        notifMsg = `${approver} approved the tenancy agreement for ${tenant?.fullName ?? "tenant"}. Ready for Agent official stamp.`;
      } else if (action === "agent_stamp") {
        if (existing.requiresCaretakerApproval && !existing.caretakerApprovedAt) {
          return {
            error:
              "Caretaker approval is required first for this plot before the Agent can apply the official stamp.",
            status: 400 as const,
          };
        }
        updatePatch.agentStampedAt = today;
        updatePatch.agentStampedBy = signedInName;
        updatePatch.workflowStage = "pending_landlord";
        history.push({
          version: nextVersion,
          updatedAt: nowIso,
          updatedBy: signedInName,
          note: "Agent applied the official agency stamp.",
          monthlyRent: existing.monthlyRent,
          depositAmount: existing.depositAmount,
          workflowStage: "pending_landlord",
        });
        notifRole = "landlord";
        notifTitle = `Agent Stamped Agreement — ${plot?.name ?? ""} (${tenant?.unitNumber ?? ""})`;
        notifMsg = `Official agency stamp applied for ${tenant?.fullName ?? "tenant"}. Ready for Landlord approved stamp.`;
      } else if (action === "landlord_stamp") {
        if (!existing.agentStampedAt) {
          return {
            error:
              "Agent official stamp must be applied before the Landlord approves and stamps.",
            status: 400 as const,
          };
        }
        const landlord =
          (actor.role === "landlord" && actor.actorName) || plot?.landlordName || "Landlord";
        const label =
          parsed.data.landlordStampLabel || "LANDLORD APPROVED & STAMPED";
        updatePatch.landlordStampedAt = today;
        updatePatch.landlordStampedBy = landlord;
        updatePatch.landlordStampLabel = label;
        updatePatch.workflowStage = "pending_tenant";
        history.push({
          version: nextVersion,
          updatedAt: nowIso,
          updatedBy: signedInName,
          note: `Landlord applied approved stamp (${label}). Ready for Tenant online/offline signing.`,
          monthlyRent: existing.monthlyRent,
          depositAmount: existing.depositAmount,
          workflowStage: "pending_tenant",
        });
        notifRole = "tenant";
        notifTitle = `Agreement Ready for Tenant Signature — Unit ${tenant?.unitNumber ?? ""}`;
        notifMsg = `Both Agent and Landlord (${landlord}) have stamped the tenancy agreement. Tenant may now sign online or upload a signed copy.`;
      } else if (action === "tenant_sign_online") {
        const signer =
          parsed.data.tenantSignatureName || tenant?.fullName || "Tenant";
        updatePatch.tenantSignedAt = today;
        updatePatch.signedAt = today;
        updatePatch.tenantSignMethod = "online";
        updatePatch.tenantSignatureName = signer;
        updatePatch.tenantSignatureData =
          parsed.data.tenantSignatureData || "";
        updatePatch.workflowStage = "executed";
        updatePatch.status = "active";
        updatePatch.isLocked = true;
        updatePatch.lockedAt = nowIso;
        updatePatch.lockedReason = `Signed online by ${signer}`;
        shouldLockMoveIn = true;
        lockSigner = signer;
        history.push({
          version: nextVersion,
          updatedAt: nowIso,
          updatedBy: signer,
          note: "Tenant signed tenancy agreement online. Agreement & Move-In inspection are now Signed & Locked (Immutable).",
          monthlyRent: existing.monthlyRent,
          depositAmount: existing.depositAmount,
          workflowStage: "executed",
        });
        notifRole = "agent";
        notifTitle = `Agreement Signed & Locked — ${plot?.name ?? ""} (${tenant?.unitNumber ?? ""})`;
        notifMsg = `${signer} completed online signing. Agreement & Move-In condition photos are permanently locked (immutable).`;
      } else if (action === "tenant_upload_signed") {
        if (!parsed.data.signedFileUrl) {
          return {
            error: "Please attach a signed agreement file (PDF or image).",
            status: 400 as const,
          };
        }
        const signer =
          parsed.data.tenantSignatureName || tenant?.fullName || "Tenant";
        updatePatch.tenantSignedAt = today;
        updatePatch.signedAt = today;
        updatePatch.tenantSignMethod = "offline_upload";
        updatePatch.tenantSignatureName = signer;
        updatePatch.signedFileName =
          parsed.data.signedFileName || "signed-agreement.pdf";
        updatePatch.signedFileUrl = parsed.data.signedFileUrl;
        updatePatch.workflowStage = "executed";
        updatePatch.status = "active";
        updatePatch.isLocked = true;
        updatePatch.lockedAt = nowIso;
        updatePatch.lockedReason = `Signed copy uploaded by ${signer}`;
        shouldLockMoveIn = true;
        lockSigner = signer;
        history.push({
          version: nextVersion,
          updatedAt: nowIso,
          updatedBy: signer,
          note: `Tenant uploaded offline-signed copy (${updatePatch.signedFileName}). Agreement & Move-In inspection are now Signed & Locked (Immutable).`,
          monthlyRent: existing.monthlyRent,
          depositAmount: existing.depositAmount,
          workflowStage: "executed",
        });
        notifRole = "agent";
        notifTitle = `Signed Agreement Uploaded & Locked — ${plot?.name ?? ""} (${tenant?.unitNumber ?? ""})`;
        notifMsg = `${signer} uploaded signed file "${updatePatch.signedFileName}". Record permanently locked (immutable).`;
      } else {
        // Standard edit (only allowed before signing/locking)
        nextVersion = (existing.version || 1) + 1;
        updatePatch.version = nextVersion;
        if (parsed.data.agreementDate !== undefined)
          updatePatch.agreementDate = parsed.data.agreementDate;
        if (parsed.data.startDate !== undefined)
          updatePatch.startDate = parsed.data.startDate;
        if (parsed.data.endDate !== undefined)
          updatePatch.endDate = parsed.data.endDate;
        if (parsed.data.monthlyRent !== undefined)
          updatePatch.monthlyRent = parsed.data.monthlyRent;
        if (parsed.data.depositAmount !== undefined)
          updatePatch.depositAmount = parsed.data.depositAmount;
        if (parsed.data.rentDueDay !== undefined)
          updatePatch.rentDueDay = parsed.data.rentDueDay;
        if (parsed.data.rentDueTime !== undefined)
          updatePatch.rentDueTime = parsed.data.rentDueTime;
        if (parsed.data.lockoutPenalty !== undefined)
          updatePatch.lockoutPenalty = parsed.data.lockoutPenalty;
        if (parsed.data.agreementFee !== undefined)
          updatePatch.agreementFee = parsed.data.agreementFee;
        if (parsed.data.noticePeriodDays !== undefined)
          updatePatch.noticePeriodDays = parsed.data.noticePeriodDays;
        if (parsed.data.status !== undefined)
          updatePatch.status = parsed.data.status;
        if (parsed.data.terms !== undefined)
          updatePatch.terms = parsed.data.terms;
        if (parsed.data.signedAt !== undefined)
          updatePatch.signedAt = parsed.data.signedAt;

        history.push({
          version: nextVersion,
          updatedAt: nowIso,
          updatedBy: signedInName,
          note: "Updated draft tenancy agreement terms & figures.",
          monthlyRent: parsed.data.monthlyRent ?? existing.monthlyRent,
          depositAmount: parsed.data.depositAmount ?? existing.depositAmount,
          workflowStage: existing.workflowStage,
        });
      }

      updatePatch.versionHistoryJson = JSON.stringify(history);

      const [row] = await db
        .update(agreements)
        .set(updatePatch)
        .where(eq(agreements.id, id))
        .returning();

      if (shouldLockMoveIn) {
        await lockLinkedMoveInInspection(
          existing.id,
          existing.tenantId,
          lockSigner,
          today,
          nowIso
        );
      }

      if (plot && notifRole) {
        await db.insert(systemNotifications).values({
          id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
          agencyId: plot.agencyId,
          recipientRole: notifRole,
          category: "agreement",
          title: notifTitle,
          message: notifMsg,
          relatedId: id,
        });
      }

      return { agreement: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ agreement: result.agreement });
  } catch (error) {
    console.error("[PATCH /api/agreements/[id]] Error:", error);
    const msg =
      error instanceof Error ? error.message : "Failed to update agreement";
    const status = msg.includes("Immutable") ? 403 : 500;
    return Response.json({ error: msg }, { status });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(
      actor,
      ["admin"],
      "delete draft tenancy agreements"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(agreements)
        .where(eq(agreements.id, id))
        .limit(1);

      if (!existing) {
        return { error: "Agreement not found", status: 404 as const };
      }

      const agErr = assertSameAgency(actor, existing.agencyId, "agreement");
      if (agErr) return { response: agErr };

      // STRICT IMMUTABILITY GUARD: Signed & Locked agreements cannot be deleted
      if (existing.isLocked || existing.workflowStage === "executed") {
        return {
          error:
            "Signed & Locked tenancy agreements are immutable and cannot be deleted.",
          status: 403 as const,
        };
      }

      const [deleted] = await db
        .delete(agreements)
        .where(eq(agreements.id, id))
        .returning();
      return { deleted, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ deleted: true, id: result.deleted.id });
  } catch (error) {
    console.error("[DELETE /api/agreements/[id]] Error:", error);
    const msg =
      error instanceof Error ? error.message : "Failed to delete agreement";
    const status = msg.includes("Immutable") ? 403 : 500;
    return Response.json({ error: msg }, { status });
  }
}
