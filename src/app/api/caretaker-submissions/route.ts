import crypto from "crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import {
  houseInspections,
  maintenanceRequests,
  plots,
  systemNotifications,
  tenants,
  vacateNotices,
} from "@/db/schema";
import { forbiddenResponse, resolveActorContext, requireRoles, requireActorScope } from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { sanitizeMultilineText } from "@/lib/sanitize";
import { writeAuditLog } from "@/lib/audit";
import { collectPlotSubmissions, photosOf } from "@/lib/portal-submissions-server";
import {
  advanceWorkflow,
  decodeMeta,
  encodeMeta,
  toAmount,
  type SubmissionMeta,
} from "@/lib/submission-meta";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

/**
 * GET /api/caretaker-submissions — admin review feed for every structured
 * caretaker submission across the active agency's plots.
 *
 * Admin-only: contains caretaker-submitted M-Pesa pastes (pending the normal
 * reconciliation flow) and landlord approval state.
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(
      actor,
      ["admin"],
      "Only an agency admin can review caretaker submissions."
    );
    if (denied) return denied;

    const scopeDenied = requireActorScope(actor);
    if (scopeDenied) return scopeDenied;

    const plotRows = await db
      .select({ id: plots.id, name: plots.name, code: plots.code })
      .from(plots)
      .where(eq(plots.agencyId, actor.agencyId));

    const plotNameById = new Map(plotRows.map((plot) => [plot.id, plot.name]));

    const entries = await collectPlotSubmissions(
      actor.agencyId,
      plotRows.map((plot) => plot.id),
      120
    );

    return Response.json(
      {
        submissions: entries.map((entry) => ({
          ...entry,
          photos: photosOf(entry),
          plotName: plotNameById.get(entry.plotId) ?? "",
        })),
        counts: {
          total: entries.length,
          awaitingAdmin: entries.filter(
            (entry) => entry.workflow === "caretaker_submitted"
          ).length,
          awaitingLandlord: entries.filter(
            (entry) => entry.workflow === "pending_landlord_approval"
          ).length,
          decided: entries.filter((entry) =>
            ["approved", "rejected", "queried", "on_hold"].includes(entry.workflow)
          ).length,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

const actionSchema = z.object({
  source: z.enum(["maintenance", "inspection", "vacate"]),
  id: z.string().trim().min(1).max(80),
  action: z.enum([
    "approve",
    "reject",
    "send_to_landlord",
    "set_deposit",
    "apply_turnover",
  ]),
  note: z.string().trim().max(600).optional().default(""),
  estimate: z.number().min(0).max(5_000_000).optional().default(0),
  refund: z.number().min(0).max(5_000_000).optional().default(0),
  deductions: z.number().min(0).max(5_000_000).optional().default(0),
});

/**
 * POST /api/caretaker-submissions — admin decision on a caretaker submission.
 *
 * `send_to_landlord` moves the row to `pending_landlord_approval`; `approve`
 * and `reject` close it; `set_deposit` records the move-out settlement figures
 * and releases it to the landlord; `apply_turnover` marks the unit vacant
 * (occupancy only — never rent, payments or commission).
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(
      actor,
      ["admin"],
      "Only an agency admin can review caretaker submissions."
    );
    if (denied) return denied;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot approve or apply caretaker submissions.");
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const body = await request.json().catch(() => null);
    const parsed = actionSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Check the review details.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const actorName = actor.actorName || "Admin";
    const now = new Date();
    const { action } = parsed.data;
    const note = sanitizeMultilineText(parsed.data.note, 600);

    const stage =
      action === "send_to_landlord" || action === "set_deposit"
        ? ("pending_landlord_approval" as const)
        : action === "approve"
          ? ("approved" as const)
          : action === "reject"
            ? ("rejected" as const)
            : ("admin_reviewed" as const);

    /** Shared: stamp the envelope, bump the workflow, return the encoded text. */
    const reviewed = (meta: SubmissionMeta, text: string) => {
      const withNotes: SubmissionMeta = {
        ...meta,
        adminNotes: note || meta.adminNotes,
        estimate: parsed.data.estimate || meta.estimate,
      };
      return encodeMeta(
        text,
        advanceWorkflow(
          withNotes,
          stage,
          { by: actorName, role: "admin", note },
          now
        )
      );
    };

    let summary = "";

    if (parsed.data.source === "maintenance") {
      const [ticket] = await db
        .select()
        .from(maintenanceRequests)
        .where(
          and(
            eq(maintenanceRequests.id, parsed.data.id),
            eq(maintenanceRequests.agencyId, actor.agencyId)
          )
        )
        .limit(1);
      if (!ticket) {
        return Response.json(
          { error: "That repair was not found.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }
      const { text, meta } = decodeMeta(ticket.description);
      const baseMeta: SubmissionMeta = meta ?? {
        kind: "repair",
        workflow: "caretaker_submitted",
        submittedByName: ticket.reportedByName,
        submittedAt: ticket.createdAt.toISOString(),
        submittedByRole: "caretaker",
      };
      // The admin's own repair status still drives the operational board.
      const nextStatus =
        action === "approve" ? "in_progress" : action === "reject" ? "open" : ticket.status;

      await db
        .update(maintenanceRequests)
        .set({ description: reviewed(baseMeta, text), status: nextStatus, updatedAt: now })
        .where(
          and(
            eq(maintenanceRequests.id, ticket.id),
            eq(maintenanceRequests.agencyId, actor.agencyId)
          )
        );
      summary = `Admin ${action} repair "${ticket.title}"`;
    }

    if (parsed.data.source === "inspection") {
      const [inspection] = await db
        .select()
        .from(houseInspections)
        .where(
          and(
            eq(houseInspections.id, parsed.data.id),
            eq(houseInspections.agencyId, actor.agencyId)
          )
        )
        .limit(1);
      if (!inspection) {
        return Response.json(
          { error: "That checklist was not found.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }
      const moveOut = decodeMeta(inspection.moveOutNotes);
      const moveIn = decodeMeta(inspection.moveInNotes);
      const target =
        moveOut.meta && moveOut.meta.kind !== "checklist"
          ? { column: "moveOutNotes" as const, ...moveOut }
          : moveOut.meta
            ? { column: "moveOutNotes" as const, ...moveOut }
            : moveIn.meta
              ? { column: "moveInNotes" as const, ...moveIn }
              : null;

      if (!target || !target.meta) {
        return Response.json(
          { error: "That record has no caretaker submission envelope.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }

      const withDeposit: SubmissionMeta =
        action === "set_deposit"
          ? {
              ...target.meta,
              kind: "deposit_settlement",
              deposit: {
                refund: toAmount(parsed.data.refund),
                deductions: toAmount(parsed.data.deductions),
                note,
              },
            }
          : target.meta;

      const encoded = reviewed(withDeposit, target.text);
      await db
        .update(houseInspections)
        .set(
          target.column === "moveOutNotes"
            ? { moveOutNotes: encoded, updatedAt: now }
            : { moveInNotes: encoded, updatedAt: now }
        )
        .where(
          and(
            eq(houseInspections.id, inspection.id),
            eq(houseInspections.agencyId, actor.agencyId)
          )
        );
      summary = `Admin ${action} inspection ${inspection.id}`;

      if (action === "apply_turnover") {
        // Occupancy only: rent, payments and commission are untouched.
        await db
          .update(tenants)
          .set({ status: "vacant", updatedAt: now })
          .where(
            and(
              eq(tenants.id, inspection.tenantId),
              eq(tenants.agencyId, actor.agencyId)
            )
          );
        summary = `Admin marked unit vacant after turnover checklist ${inspection.id}`;
      }
    }

    if (parsed.data.source === "vacate") {
      const [notice] = await db
        .select()
        .from(vacateNotices)
        .where(
          and(
            eq(vacateNotices.id, parsed.data.id),
            eq(vacateNotices.agencyId, actor.agencyId)
          )
        )
        .limit(1);
      if (!notice) {
        return Response.json(
          { error: "That notice was not found.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }
      const { text, meta } = decodeMeta(notice.reason);
      const baseMeta: SubmissionMeta = meta ?? {
        kind: "vacate_intent",
        workflow: "caretaker_submitted",
        submittedByName: notice.caretakerName,
        submittedAt: notice.createdAt.toISOString(),
        submittedByRole: "caretaker",
      };
      await db
        .update(vacateNotices)
        .set({
          reason: reviewed(baseMeta, text),
          status:
            action === "reject"
              ? "rejected"
              : action === "send_to_landlord"
                ? "pending_landlord_approval"
                : notice.status,
          updatedAt: now,
        })
        .where(
          and(eq(vacateNotices.id, notice.id), eq(vacateNotices.agencyId, actor.agencyId))
        );
      summary = `Admin ${action} vacate notice ${notice.id}`;
    }

    if (!summary) {
      return Response.json(
        { error: "Nothing was changed — check the submission type.", code: "NOOP" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    await db.insert(systemNotifications).values({
      id: `ntf-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: actor.agencyId,
      recipientRole: "landlord",
      category: "caretaker_submission",
      title: "Submission reviewed",
      message: `${summary}${note ? ` — ${note}` : ""}`,
      relatedId: parsed.data.id,
      isRead: false,
      createdAt: now,
    });

    await writeAuditLog({
      agencyId: actor.agencyId,
      actorRole: actor.role,
      actorName,
      actorPortal: "admin",
      actorScope: actor.sessionId ? `session:${actor.sessionId}` : "",
      action: `submission.admin_${action}`,
      entityType: parsed.data.source,
      entityId: parsed.data.id,
      summary,
      after: { workflow: stage, note, estimate: parsed.data.estimate },
      metadata: { sessionId: actor.sessionId ?? "" },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        workflow: stage,
        message:
          stage === "pending_landlord_approval"
            ? "Released to the landlord for approval."
            : stage === "approved"
              ? "Approved."
              : stage === "rejected"
                ? "Rejected and recorded."
                : "Saved.",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
