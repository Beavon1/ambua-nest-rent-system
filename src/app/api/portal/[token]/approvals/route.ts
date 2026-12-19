import crypto from "crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import {
  houseInspections,
  maintenanceRequests,
  remittances,
  systemNotifications,
  vacateNotices,
} from "@/db/schema";
import { resolvePortalLink } from "@/lib/portal-link-server";
import { writeAuditLog } from "@/lib/audit";
import {
  advanceWorkflow,
  decodeMeta,
  encodeMeta,
  stageForLandlordDecision,
  type SubmissionMeta,
} from "@/lib/submission-meta";

export const dynamic = "force-dynamic";

const decisionSchema = z.object({
  source: z.enum(["maintenance", "inspection", "vacate", "remittance"]),
  id: z.string().trim().min(1).max(80),
  decision: z.enum(["approved", "queried", "rejected", "on_hold", "confirmed", "disputed"]),
  note: z.string().trim().max(600).optional().default(""),
});

/** Which decisions each submission kind allows, for a clear error message. */
const ALLOWED: Record<string, string[]> = {
  repair: ["approved", "queried", "rejected"],
  deposit_settlement: ["approved", "queried"],
  checklist: ["approved", "queried"],
  turnover: ["approved", "queried"],
  vacate_intent: ["approved", "on_hold"],
  eviction_authorization: ["approved", "on_hold"],
  statement_ack: ["confirmed", "disputed"],
};

/**
 * POST /api/portal/[token]/approvals — landlord decision on a submission that
 * the admin has already reviewed (`pending_landlord_approval`).
 *
 * Only landlords with `statements`/`maintenance` permission on their own plots
 * can act, and only on rows already released by the agency. The decision is
 * recorded in the submission's metadata envelope and in the audit trail; no
 * money field is recalculated here.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLink(token);
    if (!resolved.ok) {
      return Response.json(
        { error: resolved.error, code: resolved.code },
        { status: resolved.status, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { link, role, plotIds, permissions } = resolved.value;
    if (role !== "landlord") {
      return Response.json(
        { error: "Only landlord links can approve submissions.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!permissions.maintenance && !permissions.statements) {
      return Response.json(
        {
          error: "Approvals are not enabled on this link. Ask the agency to re-issue it.",
          code: "FORBIDDEN",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = decisionSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Check the decision details.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const actorName = link.recipientName || "Landlord";
    const now = new Date();
    const decision = parsed.data.decision;
    const stage = stageForLandlordDecision(decision);
    const inScope = (plotId: string) => plotIds.includes(plotId);

    const denyScope = () =>
      Response.json(
        { error: "That submission is outside this link's properties.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );

    const notReady = () =>
      Response.json(
        {
          error:
            "This submission is not awaiting your approval yet — the agency must review it first.",
          code: "NOT_PENDING",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );

    /** Applies the landlord decision to a decoded envelope and re-encodes it. */
    const applyDecision = (
      humanText: string,
      meta: SubmissionMeta,
      allowedKindKeys: string[]
    ): { encoded: string; error?: string } => {
      const allowedFor = ALLOWED[meta.kind] ?? allowedKindKeys;
      if (!allowedFor.includes(decision)) {
        return {
          encoded: "",
          error: `A ${meta.kind.replace("_", " ")} can only be ${allowedFor.join(", ")}.`,
        };
      }
      const next = advanceWorkflow(
        {
          ...meta,
          landlord: {
            decision,
            note: parsed.data.note,
            at: now.toISOString(),
            byToken: link.id,
            byName: actorName,
          },
        },
        stage,
        { by: actorName, role: "landlord", note: parsed.data.note },
        now
      );
      return { encoded: encodeMeta(humanText, next) };
    };

    let summary = "";

    if (parsed.data.source === "maintenance") {
      const [ticket] = await db
        .select()
        .from(maintenanceRequests)
        .where(
          and(
            eq(maintenanceRequests.id, parsed.data.id),
            eq(maintenanceRequests.agencyId, link.agencyId)
          )
        )
        .limit(1);
      if (!ticket) {
        return Response.json(
          { error: "That repair was not found.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }
      if (!inScope(ticket.plotId)) return denyScope();
      const { text, meta } = decodeMeta(ticket.description);
      if (!meta || meta.workflow !== "pending_landlord_approval") return notReady();

      const applied = applyDecision(text, meta, ["approved", "queried", "rejected"]);
      if (applied.error) {
        return Response.json(
          { error: applied.error, code: "DECISION_NOT_ALLOWED" },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }

      await db
        .update(maintenanceRequests)
        .set({ description: applied.encoded, updatedAt: now })
        .where(
          and(
            eq(maintenanceRequests.id, ticket.id),
            eq(maintenanceRequests.agencyId, link.agencyId)
          )
        );
      summary = `Landlord ${decision} repair "${ticket.title}"`;
    }

    if (parsed.data.source === "inspection") {
      const [inspection] = await db
        .select()
        .from(houseInspections)
        .where(
          and(
            eq(houseInspections.id, parsed.data.id),
            eq(houseInspections.agencyId, link.agencyId)
          )
        )
        .limit(1);
      if (!inspection) {
        return Response.json(
          { error: "That checklist was not found.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }
      if (!inScope(inspection.plotId)) return denyScope();

      const moveOut = decodeMeta(inspection.moveOutNotes);
      const moveIn = decodeMeta(inspection.moveInNotes);
      const target =
        moveOut.meta?.workflow === "pending_landlord_approval"
          ? { column: "moveOutNotes" as const, ...moveOut }
          : moveIn.meta?.workflow === "pending_landlord_approval"
            ? { column: "moveInNotes" as const, ...moveIn }
            : null;
      if (!target || !target.meta) return notReady();

      const applied = applyDecision(target.text, target.meta, ["approved", "queried"]);
      if (applied.error) {
        return Response.json(
          { error: applied.error, code: "DECISION_NOT_ALLOWED" },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }

      await db
        .update(houseInspections)
        .set(
          target.column === "moveOutNotes"
            ? { moveOutNotes: applied.encoded, updatedAt: now }
            : { moveInNotes: applied.encoded, updatedAt: now }
        )
        .where(
          and(
            eq(houseInspections.id, inspection.id),
            eq(houseInspections.agencyId, link.agencyId)
          )
        );
      summary = `Landlord ${decision} move-out settlement for inspection ${inspection.id}`;
    }

    if (parsed.data.source === "vacate") {
      const [notice] = await db
        .select()
        .from(vacateNotices)
        .where(
          and(
            eq(vacateNotices.id, parsed.data.id),
            eq(vacateNotices.agencyId, link.agencyId)
          )
        )
        .limit(1);
      if (!notice) {
        return Response.json(
          { error: "That notice was not found.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }
      if (!inScope(notice.plotId)) return denyScope();
      const { text, meta } = decodeMeta(notice.reason);
      if (!meta || meta.workflow !== "pending_landlord_approval") return notReady();

      const applied = applyDecision(text, meta, ["approved", "on_hold"]);
      if (applied.error) {
        return Response.json(
          { error: applied.error, code: "DECISION_NOT_ALLOWED" },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }

      await db
        .update(vacateNotices)
        .set({ reason: applied.encoded, updatedAt: now })
        .where(
          and(eq(vacateNotices.id, notice.id), eq(vacateNotices.agencyId, link.agencyId))
        );
      summary = `Landlord ${decision} notice-to-vacate for ${notice.vacateDate}`;
    }

    if (parsed.data.source === "remittance") {
      const [remit] = await db
        .select()
        .from(remittances)
        .where(
          and(
            eq(remittances.id, parsed.data.id),
            eq(remittances.agencyId, link.agencyId)
          )
        )
        .limit(1);
      if (!remit) {
        return Response.json(
          { error: "That statement was not found.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }
      if (!inScope(remit.plotId)) return denyScope();
      const { text, meta } = decodeMeta(remit.notes);
      if (!meta || meta.workflow !== "pending_landlord_approval") return notReady();

      const applied = applyDecision(text, meta, ["confirmed", "disputed"]);
      if (applied.error) {
        return Response.json(
          { error: applied.error, code: "DECISION_NOT_ALLOWED" },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }

      await db
        .update(remittances)
        .set({ notes: applied.encoded, updatedAt: now })
        .where(and(eq(remittances.id, remit.id), eq(remittances.agencyId, link.agencyId)));
      summary = `Landlord ${decision} statement ${remit.billingPeriod}`;
    }

    await db.insert(systemNotifications).values({
      id: `ntf-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: link.agencyId,
      recipientRole: "admin",
      category: "landlord_approval",
      title: `Landlord ${decision.replace("_", " ")}`,
      message: `${actorName}: ${summary}${parsed.data.note ? ` — “${parsed.data.note}”` : ""}`,
      relatedId: parsed.data.id,
      isRead: false,
      createdAt: now,
    });

    await writeAuditLog({
      agencyId: link.agencyId,
      actorRole: "landlord",
      actorName,
      actorPortal: "landlord",
      actorScope: `portal_link:${link.id}`,
      action: `landlord.${parsed.data.source}_${decision}`,
      entityType: parsed.data.source,
      entityId: parsed.data.id,
      summary,
      after: { decision, workflow: stage, note: parsed.data.note },
      metadata: { source: "portal_link", portalLinkId: link.id },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        decision,
        workflow: stage,
        message:
          decision === "approved" || decision === "confirmed"
            ? "Approved. The agency has been notified."
            : decision === "on_hold"
              ? "Held. The agency will follow up before acting."
              : "Sent back to the agency with your note.",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
