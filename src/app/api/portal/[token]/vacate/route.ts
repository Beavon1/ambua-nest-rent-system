import crypto from "crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import {
  houseInspections,
  payments,
  systemNotifications,
  tenants,
  vacateNotices,
} from "@/db/schema";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import { getTodayISO } from "@/lib/format";
import { writeAuditLog } from "@/lib/audit";
import { decodeMeta, encodeMeta, type SubmissionMeta } from "@/lib/submission-meta";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { normalizeKenyanPhone } from "@/lib/phone";
import { dispatchWhatsAppDetached } from "@/lib/whatsapp-dispatch";
import {
  buildVacateMeta,
  earliestVacateDate,
  nextVacateReference,
  noticePeriodDaysForTenant,
} from "@/lib/vacate-notice";

export const dynamic = "force-dynamic";

const tenantVacateSchema = z.object({
  vacateDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date the unit will be free"),
  reason: z.string().trim().min(3, "Give a short reason for leaving").max(400),
  refundMpesaNumber: z
    .string()
    .trim()
    .min(9, "Enter the M-Pesa number for your deposit refund")
    .max(20),
  notes: z.string().trim().max(600).optional().default(""),
});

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

    const { link, role, plotIds, tenantId: boundTenantId } = resolved.value;

    // ---- Tenant self-service Notice to Vacate -------------------------------
    // The tenancy, plot and agency come EXCLUSIVELY from the validated tenant
    // token — any tenantId/plotId in the body is ignored (never trusted).
    if (role === "tenant") {
      const body = await request.json().catch(() => null);
      const parsed = tenantVacateSchema.safeParse(body);
      if (!parsed.success) {
        return Response.json(
          {
            error: parsed.error.issues[0]?.message ?? "Check the notice details.",
            code: "INVALID_INPUT",
          },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }

      const [tenant] = await db
        .select()
        .from(tenants)
        .where(
          and(eq(tenants.id, boundTenantId), eq(tenants.agencyId, link.agencyId))
        )
        .limit(1);
      if (!tenant || tenant.status === "vacated" || tenant.status === "vacant") {
        return Response.json(
          { error: "Active tenancy not found.", code: "NOT_FOUND" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }

      const cleanReason = sanitizeMultilineText(parsed.data.reason, 400);
      const cleanNotes = sanitizeMultilineText(parsed.data.notes, 600);
      const refundPhoneRaw = sanitizePlainLine(parsed.data.refundMpesaNumber, 20).replace(/[\s-]/g, "");
      const refundPhone = normalizeKenyanPhone(refundPhoneRaw) || refundPhoneRaw;
      if (cleanReason.length < 3) {
        return Response.json(
          { error: "Give a short reason for leaving.", code: "INVALID_INPUT" },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }
      if (refundPhoneRaw.replace(/\D/g, "").length < 9) {
        return Response.json(
          {
            error: "Enter a valid M-Pesa number for your deposit refund.",
            code: "INVALID_INPUT",
          },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }

      const now = new Date();
      const today = getTodayISO();
      const vacateDate = parsed.data.vacateDate;

      // Notice-period rule from the signed agreement (default 30 days).
      const noticePeriodDays = await noticePeriodDaysForTenant(link.agencyId, tenant.id);
      const earliest = earliestVacateDate(noticePeriodDays, today);
      if (vacateDate < earliest) {
        return Response.json(
          {
            error: `Your agreement requires ${noticePeriodDays} days' notice. The earliest vacate date is ${earliest}.`,
            code: "NOTICE_TOO_SHORT",
            earliestVacateDate: earliest,
            noticePeriodDays,
          },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }

      // One open notice per tenancy.
      const openRows = await db
        .select()
        .from(vacateNotices)
        .where(
          and(
            eq(vacateNotices.agencyId, link.agencyId),
            eq(vacateNotices.tenantId, tenant.id)
          )
        )
        .limit(10);
      const terminal = new Set(["cancelled", "withdrawn", "completed", "vacated"]);
      const openNotice = openRows.find((row) => !terminal.has((row.status || "").toLowerCase()));
      if (openNotice) {
        const { meta: openMeta } = decodeMeta(openNotice.reason);
        return Response.json(
          {
            error: `You already have an open notice to vacate (${openMeta?.vacate?.reference || "submitted"}). Contact the agency to change it.`,
            code: "ALREADY_SUBMITTED",
          },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        );
      }

      // Arrears snapshot: rent + brought-forward arrears less this month's
      // verified payments (voided receipts excluded).
      const month = today.slice(0, 7);
      const monthPayments = await db
        .select({ amount: payments.amount, approvalStage: payments.approvalStage })
        .from(payments)
        .where(
          and(
            eq(payments.agencyId, link.agencyId),
            eq(payments.tenantId, tenant.id),
            eq(payments.billingPeriod, month)
          )
        )
        .limit(200);
      const paidThisMonth = monthPayments
        .filter((p) => p.approvalStage !== "voided")
        .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
      const arrearsSnapshot = Math.max(
        0,
        Number(tenant.monthlyRent || 0) + Number(tenant.arrearsBroughtForward || 0) - paidThisMonth
      );

      const reference = await nextVacateReference(link.agencyId, Number(today.slice(0, 4)));
      const meta: SubmissionMeta = {
        kind: "vacate_intent",
        workflow: "tenant_submitted",
        submittedByToken: link.id,
        submittedByRole: "tenant",
        submittedByName: tenant.fullName || link.recipientName || "Tenant",
        submittedAt: now.toISOString(),
        vacate: buildVacateMeta({
          reference,
          refundMpesaNumber: refundPhone,
          noticePeriodDays,
        }),
        history: [
          {
            stage: "tenant_submitted",
            at: now.toISOString(),
            by: tenant.fullName || "Tenant",
            role: "tenant",
            note: "Notice to Vacate submitted from the tenant portal",
          },
        ],
      };
      const reasonText = encodeMeta(
        `Notice to vacate on ${vacateDate} — ${cleanReason}${cleanNotes ? ` (${cleanNotes})` : ""}`,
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
          depositNotes: `Deposit refund to M-Pesa ${refundPhone}. Checklist: keys returned, inspection, final water, refund — all pending.`,
          arrearsSnapshot,
          noticeBody: "",
          initiatedBy: "tenant",
          status: "requested",
          caretakerDispatchedAt: "",
          caretakerName: "",
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await db.insert(systemNotifications).values({
        id: `ntf-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: link.agencyId,
        recipientRole: "admin",
        category: "vacate",
        title: "Tenant Notice to Vacate submitted",
        message: `${reference}: ${tenant.fullName} (Unit ${tenant.unitNumber}) will vacate on ${vacateDate}. Deposit refund to M-Pesa ${refundPhone}. Review the Deposit Refund Checklist.`,
        relatedId: notice.id,
        isRead: false,
        createdAt: now,
      });

      const agencyPhone = (resolved.value.agency.phone || "").trim();
      if (agencyPhone) {
        dispatchWhatsAppDetached({
          agencyId: link.agencyId,
          to: agencyPhone,
          body:
            `*Notice to Vacate ${reference}*\n` +
            `${tenant.fullName} (Unit ${tenant.unitNumber}) has given notice to vacate on ${vacateDate}.\n` +
            `Reason: ${cleanReason}\n` +
            `Deposit refund M-Pesa: ${refundPhone}\n` +
            `Checklist: keys, inspection, final water reading, then refund.`,
          idempotencyKey: `vacate-notice:${notice.id}`,
          relatedType: "notice",
          urgent: true,
        });
      }

      await writeAuditLog({
        agencyId: link.agencyId,
        actorRole: "tenant",
        actorName: tenant.fullName || "Tenant",
        actorPortal: "tenant",
        actorScope: `portal_link:${link.id}`,
        action: "vacate.tenant_notice_submitted",
        entityType: "vacate_notice",
        entityId: notice.id,
        summary: `${reference}: tenant notice to vacate on ${vacateDate}`,
        after: {
          reference,
          tenantId: tenant.id,
          unitNumber: tenant.unitNumber,
          vacateDate,
          noticePeriodDays,
          refundMpesaNumber: refundPhone,
          status: "requested",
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
            reference,
            unitNumber: tenant.unitNumber,
            tenantName: tenant.fullName,
            vacateDate,
            noticeDate: today,
            noticePeriodDays,
            refundMpesaNumber: refundPhone,
            status: notice.status,
            checklist: meta.vacate?.checklist,
            workflow: "tenant_submitted",
          },
          message: `Notice ${reference} submitted. The agency has been notified on WhatsApp and will walk through the deposit refund checklist with you.`,
        },
        { status: 201, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (role !== "caretaker") {
      return Response.json(
        { error: "Only caretaker or tenant links can record vacate intents.", code: "FORBIDDEN" },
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
