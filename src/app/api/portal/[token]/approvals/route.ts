import crypto from "crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import {
  houseInspections,
  maintenanceRequests,
  payments,
  remittances,
  systemNotifications,
  vacateNotices,
} from "@/db/schema";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import { writeAuditLog } from "@/lib/audit";
import {
  advanceWorkflow,
  decodeMeta,
  encodeMeta,
  stageForLandlordDecision,
  type SubmissionMeta,
} from "@/lib/submission-meta";
import {
  advancePaymentStage,
  rejectPaymentSubmission,
  stageOf,
} from "@/lib/receipt-stages";
import { sanitizeMultilineText } from "@/lib/sanitize";
import { recordLandlordRepairDecision } from "@/lib/vendor-dispatch";

export const dynamic = "force-dynamic";

const decisionSchema = z.object({
  source: z.enum(["maintenance", "inspection", "vacate", "remittance", "payment"]),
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
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;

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
    const cleanNote = sanitizeMultilineText(parsed.data.note, 600);
    parsed.data.note = cleanNote;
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

    /**
     * M-Pesa receipt confirmation. The caretaker stamps (stage 1) and the agency
     * reviews (stage 2) first; only then can the landlord confirm (stage 3),
     * which releases the official receipt. "rejected" flags it back with a
     * reason. The existing stage rules in receipt-stages.ts are still enforced.
     */
    if (parsed.data.source === "payment") {
      if (decision !== "confirmed" && decision !== "rejected") {
        return Response.json(
          { error: "A payment can only be confirmed or flagged.", code: "DECISION_NOT_ALLOWED" },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }
      const [pay] = await db
        .select()
        .from(payments)
        .where(and(eq(payments.id, parsed.data.id), eq(payments.agencyId, link.agencyId)))
        .limit(1);
      if (!pay) {
        return Response.json(
          { error: "That payment was not found.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }
      if (!inScope(pay.plotId)) return denyScope();
      if (pay.approvalStatus === "rejected") {
        return Response.json(
          { error: "This payment was already rejected.", code: "NOT_PENDING" },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        );
      }
      const currentStage = stageOf(pay.approvalStage);
      if (decision === "confirmed" && currentStage === "final_approved") {
        return Response.json(
          {
            ok: true,
            decision,
            workflow: currentStage,
            duplicate: true,
            verificationCode: pay.verificationCode,
            message: "This payment is already verified.",
          },
          { headers: { "Cache-Control": "no-store" } }
        );
      }
      if (currentStage !== "agency_reviewed") {
        return Response.json(
          {
            error:
              "This payment is not awaiting your confirmation yet — the caretaker and agency must review it first.",
            code: "NOT_PENDING",
          },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        );
      }

      if (decision === "rejected") {
        const flagged = await rejectPaymentSubmission({
          agencyId: link.agencyId,
          paymentId: pay.id,
          reason: parsed.data.note || "Flagged by landlord",
          actorRole: "landlord",
          actorName,
          outcome: "under_review",
          notify: true,
        });
        if (!flagged.ok) {
          return Response.json(
            { error: flagged.error ?? "Could not flag this payment.", code: "REJECTION_FAILED" },
            { status: 400, headers: { "Cache-Control": "no-store" } }
          );
        }
        summary = `Landlord flagged M-Pesa payment ${pay.mpesaCode || pay.id}`;
        await db.insert(systemNotifications).values({
          id: `ntf-${crypto.randomUUID().slice(0, 12)}`,
          agencyId: link.agencyId,
          recipientRole: "admin",
          category: "landlord_approval",
          title: "Landlord flagged payment",
          message: `${actorName}: ${summary}${parsed.data.note ? ` — “${parsed.data.note}”` : ""}`,
          relatedId: pay.id,
          isRead: false,
          createdAt: now,
        });
        await writeAuditLog({
          agencyId: link.agencyId,
          actorRole: "landlord",
          actorName,
          actorPortal: "landlord",
          actorScope: `portal_link:${link.id}`,
          action: "landlord.payment_rejected",
          entityType: "payment",
          entityId: pay.id,
          summary,
          after: { decision, note: parsed.data.note },
          metadata: { source: "portal_link", portalLinkId: link.id },
          ip: request.headers.get("x-forwarded-for") ?? "",
          userAgent: request.headers.get("user-agent") ?? "",
        });
        return Response.json(
          {
            ok: true,
            decision,
            workflow: "under_review",
            message: "Flagged and sent back to the agency with your reason.",
          },
          { headers: { "Cache-Control": "no-store" } }
        );
      }

      // Confirm: advance to FINAL APPROVED (sends the official receipt).
      const advanced = await advancePaymentStage({
        paymentId: pay.id,
        agencyId: link.agencyId,
        toStage: "final_approved",
        actorRole: "landlord",
        actorName,
        actorScope: `portal_link:${link.id}`,
        note: parsed.data.note,
        notify: true,
        ip: request.headers.get("x-forwarded-for") ?? "",
        userAgent: request.headers.get("user-agent") ?? "",
      });
      if (!advanced.ok) {
        return Response.json(
          { error: advanced.error ?? "Could not confirm this payment.", code: advanced.code ?? "STAGE_FAILED" },
          { status: advanced.code === "NOT_FOUND" ? 404 : 409, headers: { "Cache-Control": "no-store" } }
        );
      }

      // Record who approved and when, without overwriting an earlier stamp.
      const approvedAtIso = now.toISOString();
      await db
        .update(payments)
        .set({
          approvedByName: actorName,
          approvedByRole: "landlord",
          approvedAt: approvedAtIso,
          updatedAt: now,
        })
        .where(and(eq(payments.id, pay.id), eq(payments.agencyId, link.agencyId)));

      summary = `Landlord confirmed M-Pesa payment ${pay.mpesaCode || pay.id}`;
      await writeAuditLog({
        agencyId: link.agencyId,
        actorRole: "landlord",
        actorName,
        actorPortal: "landlord",
        actorScope: `portal_link:${link.id}`,
        action: "landlord.payment_confirmed",
        entityType: "payment",
        entityId: pay.id,
        summary,
        after: { decision, workflow: "final_approved", approvedAt: approvedAtIso },
        metadata: { source: "portal_link", portalLinkId: link.id },
        ip: request.headers.get("x-forwarded-for") ?? "",
        userAgent: request.headers.get("user-agent") ?? "",
      });
      return Response.json(
        {
          ok: true,
          decision,
          workflow: "final_approved",
          verificationCode: advanced.verificationCode ?? "",
          approvedAt: approvedAtIso,
          approvedByName: actorName,
          whatsappOutcome: advanced.whatsappOutcome ?? "",
          message: "Verified. The official receipt has been released to the tenant.",
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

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

      // Keep the dispatch state and the workflow envelope in step: an approval
      // here is the same approval as the "Approve Agency Fundi" quick action, so
      // it also releases the assigned fundi when one exists. Queries/rejections
      // leave the ticket pending so the landlord can still act.
      if (decision === "approved" && (ticket.landlordApprovalStatus ?? "pending") === "pending") {
        const routed = await recordLandlordRepairDecision({
          agencyId: link.agencyId,
          ticketId: ticket.id,
          plotId: ticket.plotId,
          landlordName: actorName,
          decision: "approve_agency_fundi",
          note: parsed.data.note,
          baseUrl: new URL(request.url).origin,
        }).catch(() => null);
        if (routed?.ok) {
          summary += routed.vendor
            ? ` and dispatched ${routed.vendor.name}`
            : " (no fundi on file to dispatch yet)";
        }
      }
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
