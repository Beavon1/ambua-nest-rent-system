import crypto from "crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import {
  houseInspections,
  systemNotifications,
  tenants,
  vacateNotices,
} from "@/db/schema";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import { getTodayISO } from "@/lib/format";
import { writeAuditLog } from "@/lib/audit";
import { encodeMeta, type SubmissionMeta } from "@/lib/submission-meta";
import { sanitizeMultilineText } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const vacateSchema = z.object({
  action: z.enum(["notice", "turnover"]),
  tenantId: z.string().trim().min(1, "Choose the unit").max(80),
  vacateDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date the unit will be free")
    .optional()
    .default(""),
  reason: z.string().trim().max(400).optional().default(""),
  notes: z.string().trim().max(600).optional().default(""),
});

/**
 * POST /api/portal/[token]/vacate — caretaker vacate intent + turnover flag.
 *
 * `notice`    → a `vacate_notices` row (status `caretaker_submitted`) that the
 *               admin reviews; the tenant still signs through the usual flow.
 * `turnover`  → a `house_inspections` row flagged turnover-ready, surfaced to
 *               the admin. The unit is NOT flipped to vacant here: only an admin
 *               can change occupancy, so rent/commission math stays untouched.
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
        { error: "Only caretaker links can record vacate intents.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = vacateSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Check the vacate details.",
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
        { error: "This link can only act on its own property units.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const now = new Date();
    const today = getTodayISO();
    const actorName = link.recipientName || "Caretaker";
    const meta: SubmissionMeta = {
      kind: parsed.data.action === "notice" ? "vacate_intent" : "turnover",
      workflow: "caretaker_submitted",
      submittedByToken: link.id,
      submittedByRole: "caretaker",
      submittedByName: actorName,
      submittedAt: now.toISOString(),
    };

    if (parsed.data.action === "turnover") {
      // Reuse today's turnover row for this unit instead of piling up duplicates.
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

      const noteText = encodeMeta(
        `Turnover ready — unit ${tenant.unitNumber} cleared and ready for the next tenant. ${
          parsed.data.notes || ""
        }`.trim(),
        meta
      );

      const inspection = existing
        ? (
            await db
              .update(houseInspections)
              .set({ moveOutNotes: noteText, updatedAt: now })
              .where(
                and(
                  eq(houseInspections.id, existing.id),
                  eq(houseInspections.agencyId, link.agencyId)
                )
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
                moveInNotes: "",
                moveOutNotes: noteText,
                comparisonSummary: "",
                damageDeductionEstimate: 0,
                createdAt: now,
                updatedAt: now,
              })
              .returning()
          )[0];

      await db.insert(systemNotifications).values({
        id: `ntf-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: link.agencyId,
        recipientRole: "admin",
        category: "turnover",
        title: "Unit marked turnover-ready",
        message: `${actorName} marked Unit ${tenant.unitNumber} as empty and turnover-ready. Confirm occupancy when the unit is re-let.`,
        relatedId: inspection.id,
        isRead: false,
        createdAt: now,
      });

      await writeAuditLog({
        agencyId: link.agencyId,
        actorRole: "caretaker",
        actorName,
        actorPortal: "caretaker",
        actorScope: `portal_link:${link.id}`,
        action: "unit.turnover_flagged",
        entityType: "house_inspection",
        entityId: inspection.id,
        summary: `Turnover-ready flag for Unit ${tenant.unitNumber}`,
        after: { tenantId: tenant.id, unitNumber: tenant.unitNumber, workflow: "caretaker_submitted" },
        metadata: { source: "portal_link", portalLinkId: link.id },
        ip: request.headers.get("x-forwarded-for") ?? "",
        userAgent: request.headers.get("user-agent") ?? "",
      });

      return Response.json(
        {
          ok: true,
          submission: {
            id: inspection.id,
            kind: "turnover",
            unitNumber: tenant.unitNumber,
            workflow: "caretaker_submitted",
          },
          message: `Turnover noted for ${tenant.unitNumber}. The agency will confirm the vacancy.`,
        },
        { status: 201, headers: { "Cache-Control": "no-store" } }
      );
    }

    const vacateDate = parsed.data.vacateDate || today;
    if (vacateDate < today) {
      return Response.json(
        { error: "The vacate date cannot be in the past.", code: "PAST_DATE" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const cleanReason = sanitizeMultilineText(parsed.data.reason, 400);
    const cleanNotes = sanitizeMultilineText(parsed.data.notes, 600);
    const reasonText = encodeMeta(
      `Vacate intent${cleanReason ? ` — ${cleanReason}` : ""}${
        cleanNotes ? ` (${cleanNotes})` : ""
      }`,
      meta
    );

    const [notice] = await db
      .insert(vacateNotices)
      .values({
        id: `vac-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: link.agencyId,
        plotId: tenant.plotId,
        tenantId: tenant.id,
        signToken: crypto.randomBytes(24).toString("base64url"),
        noticeDate: today,
        vacateDate,
        reason: reasonText,
        depositNotes: "",
        // Arrears are snapshotted by the admin when the notice is prepared; the
        // caretaker link never computes money figures.
        arrearsSnapshot: 0,
        noticeBody: "",
        initiatedBy: "caretaker",
        status: "caretaker_submitted",
        caretakerDispatchedAt: now.toISOString(),
        caretakerName: actorName,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await db.insert(systemNotifications).values({
      id: `ntf-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: link.agencyId,
      recipientRole: "admin",
      category: "vacate",
      title: "Vacate intent submitted",
      message: `${actorName} recorded a vacate intent for Unit ${tenant.unitNumber} (${tenant.fullName}) on ${vacateDate}. Review and send the notice for signature.`,
      relatedId: notice.id,
      isRead: false,
      createdAt: now,
    });

    await writeAuditLog({
      agencyId: link.agencyId,
      actorRole: "caretaker",
      actorName,
      actorPortal: "caretaker",
      actorScope: `portal_link:${link.id}`,
      action: "vacate.intent_submitted",
      entityType: "vacate_notice",
      entityId: notice.id,
      summary: `Vacate intent for ${tenant.unitNumber} on ${vacateDate}`,
      after: {
        tenantId: tenant.id,
        unitNumber: tenant.unitNumber,
        vacateDate,
        status: "caretaker_submitted",
      },
      metadata: { source: "portal_link", portalLinkId: link.id },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        submission: {
          id: notice.id,
          kind: "vacate_intent",
          unitNumber: tenant.unitNumber,
          tenantName: tenant.fullName,
          vacateDate,
          workflow: "caretaker_submitted",
        },
        message: `Vacate intent saved for ${tenant.unitNumber}. The agency will review it.`,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  });
}
