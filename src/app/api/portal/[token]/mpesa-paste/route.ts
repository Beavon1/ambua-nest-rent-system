import crypto from "crypto";
import { z } from "zod";
import { and, eq, ne, or } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import {
  mpesaIngestionEvents,
  mpesaSubmissions,
  payments,
  systemNotifications,
  tenants,
} from "@/db/schema";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import { hashRawMessage, parseMpesaMessage } from "@/lib/mpesa";
import { getCurrentPeriod, getTodayISO, normalizeMpesaCode } from "@/lib/format";
import { writeAuditLog } from "@/lib/audit";
import { encodeMeta, type SubmissionMeta } from "@/lib/submission-meta";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const pasteSchema = z.object({
  // Required for caretaker links; completely ignored for tenant links (derived from token).
  tenantId: z.string().trim().max(80).optional().default(""),
  rawMessage: z.string().trim().min(10, "Paste the full M-Pesa SMS").max(2000),
  overrideCode: z.string().trim().max(20).optional().default(""),
  overrideAmount: z.number().min(0).max(2_000_000).optional().default(0),
});

/**
 * POST /api/portal/[token]/mpesa-paste — caretaker OR tenant submits a payment SMS.
 *
 * SECURITY:
 *   • Always enters `mpesa_submissions` with status `pending_approval`
 *     ("Pending Agency Verification"). Never creates a payment, never reduces
 *     rent/water balances, and never marks a payment verified.
 *   • For tenant tokens, `tenantId`, `plotId`, and `agencyId` are derived
 *     EXCLUSIVELY from the validated server-side token — any id in the body or
 *     query string is ignored.
 *   • Enforces agency-scoped unique transaction code & message hash checks
 *     across `mpesa_submissions`, `payments`, and `mpesa_ingestion_events`.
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
    if (role !== "caretaker" && role !== "tenant") {
      return Response.json(
        { error: "Only caretaker or tenant links can submit M-Pesa references.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (role === "caretaker" && !link.plotId) {
      return Response.json(
        { error: "This link is not attached to a property yet.", code: "NO_PLOT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = pasteSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Check the pasted message.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const targetTenantId = role === "tenant" ? boundTenantId : parsed.data.tenantId;
    if (!targetTenantId) {
      return Response.json(
        { error: "Choose the unit this payment belongs to.", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, targetTenantId), eq(tenants.agencyId, link.agencyId)))
      .limit(1);

    if (!tenant || tenant.status === "vacated" || tenant.status === "vacant") {
      return Response.json(
        { error: "That active tenancy was not found in this workspace.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!plotIds.includes(tenant.plotId)) {
      return Response.json(
        {
          error: "This link can only submit payments for its own property.",
          code: "FORBIDDEN",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const cleanRawMessage = sanitizeMultilineText(parsed.data.rawMessage, 2000);
    if (cleanRawMessage.length < 10) {
      return Response.json(
        { error: "Paste the full M-Pesa SMS.", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const cleanOverrideCode = sanitizePlainLine(parsed.data.overrideCode, 20);
    const extracted = parseMpesaMessage(cleanRawMessage);
    const mpesaCode = normalizeMpesaCode(cleanOverrideCode || extracted.mpesaCode);
    const amount = Number(parsed.data.overrideAmount || extracted.amount) || 0;

    if (!mpesaCode) {
      return Response.json(
        {
          error:
            "Could not detect an M-Pesa code (e.g. TD49K8M2PQ). Type it in the Code field and try again.",
          code: "NO_CODE",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (amount <= 0) {
      return Response.json(
        {
          error: "Could not detect the amount. Type it in the Amount field and try again.",
          code: "NO_AMOUNT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Strict per-agency duplicate guard across queue, ledger, and ingestion events.
    const messageHash = extracted.messageHash || hashRawMessage(cleanRawMessage);
    const [existingSub, existingPayment, existingEvent] = await Promise.all([
      db
        .select({ id: mpesaSubmissions.id, status: mpesaSubmissions.status })
        .from(mpesaSubmissions)
        .where(
          and(
            eq(mpesaSubmissions.agencyId, link.agencyId),
            ne(mpesaSubmissions.status, "rejected"),
            or(
              eq(mpesaSubmissions.messageHash, messageHash),
              eq(mpesaSubmissions.mpesaCode, mpesaCode)
            )
          )
        )
        .limit(1),
      db
        .select({ id: payments.id })
        .from(payments)
        .where(
          and(
            eq(payments.agencyId, link.agencyId),
            ne(payments.approvalStage, "voided"),
            or(
              eq(payments.mpesaCode, mpesaCode),
              eq(payments.rawMessageHash, messageHash)
            )
          )
        )
        .limit(1),
      db
        .select({ id: mpesaIngestionEvents.id })
        .from(mpesaIngestionEvents)
        .where(
          and(
            eq(mpesaIngestionEvents.agencyId, link.agencyId),
            or(
              eq(mpesaIngestionEvents.mpesaReceiptNumber, mpesaCode),
              eq(mpesaIngestionEvents.fallbackHash, messageHash)
            )
          )
        )
        .limit(1),
    ]);

    if (
      existingSub.length > 0 ||
      existingPayment.length > 0 ||
      existingEvent.length > 0
    ) {
      return Response.json(
        {
          error: `M-Pesa ${mpesaCode} has already been submitted or recorded for this agency.`,
          code: "DUPLICATE",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    const billingPeriod =
      extracted.billingPeriod && /^\d{4}-\d{2}$/.test(extracted.billingPeriod)
        ? extracted.billingPeriod
        : getCurrentPeriod();
    const paymentDate =
      extracted.paymentDate && /^\d{4}-\d{2}-\d{2}$/.test(extracted.paymentDate)
        ? extracted.paymentDate
        : getTodayISO();

    const submitterLabel =
      role === "tenant"
        ? tenant.fullName || link.recipientName || "Tenant"
        : link.recipientName || "Caretaker";

    const meta: SubmissionMeta = {
      kind: "mpesa_paste",
      workflow: "caretaker_submitted",
      submittedByToken: link.id,
      submittedByRole: role === "tenant" ? "caretaker" : role,
      submittedByName: submitterLabel,
      submittedAt: new Date().toISOString(),
    };

    const [submission] = await db
      .insert(mpesaSubmissions)
      .values({
        id: `msub-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: link.agencyId,
        plotId: tenant.plotId,
        tenantId: tenant.id,
        submittedByRole: role,
        submittedByName: submitterLabel,
        rawMessage: encodeMeta(cleanRawMessage, meta),
        messageHash,
        mpesaCode,
        parsedAmount: amount,
        parsedSender: sanitizePlainLine(extracted.senderName || "", 120),
        parsedDate: paymentDate,
        billingPeriod,
        status: "pending_approval",
        reviewedBy: "",
        reviewedAt: "",
        rejectionReason: "",
        paymentId: "",
        createdAt: new Date(),
      })
      .returning();

    await db.insert(systemNotifications).values({
      id: `ntf-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: link.agencyId,
      recipientRole: "admin",
      category: "mpesa_verification",
      title: "M-Pesa paste awaiting approval",
      message: `${submitterLabel} queued ${mpesaCode} — KES ${amount.toLocaleString("en-KE")} for Unit ${tenant.unitNumber}. Approve it in M-Pesa Reconciliation.`,
      relatedId: submission.id,
      isRead: false,
      createdAt: new Date(),
    });

    await writeAuditLog({
      agencyId: link.agencyId,
      actorRole: role,
      actorName: submitterLabel,
      actorPortal: role,
      actorScope: `portal_link:${link.id}`,
      action: "mpesa.paste_queued",
      entityType: "mpesa_submission",
      entityId: submission.id,
      summary: `Queued M-Pesa ${mpesaCode} (KES ${amount}) for ${tenant.unitNumber} — pending agency verification`,
      after: {
        mpesaCode,
        amount,
        tenantId: tenant.id,
        unitNumber: tenant.unitNumber,
        billingPeriod,
        status: "pending_approval",
      },
      metadata: { source: "portal_link", portalLinkId: link.id, role },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        submission: {
          id: submission.id,
          mpesaCode,
          amount,
          sender: extracted.senderName || "",
          paymentDate,
          billingPeriod,
          unitNumber: tenant.unitNumber,
          status: "pending_approval",
          statusLabel: "Pending Agency Verification",
          workflow: "caretaker_submitted",
        },
        message:
          "Submitted for Pending Agency Verification. Your balance is NOT updated until the agency verifies this payment.",
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  });
}
