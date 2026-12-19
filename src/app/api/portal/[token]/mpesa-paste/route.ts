import crypto from "crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { mpesaSubmissions, systemNotifications, tenants } from "@/db/schema";
import { resolvePortalLink } from "@/lib/portal-link-server";
import { hashRawMessage, parseMpesaMessage } from "@/lib/mpesa";
import { getCurrentPeriod, getTodayISO, normalizeMpesaCode } from "@/lib/format";
import { writeAuditLog } from "@/lib/audit";
import { encodeMeta, type SubmissionMeta } from "@/lib/submission-meta";

export const dynamic = "force-dynamic";

const pasteSchema = z.object({
  tenantId: z.string().trim().min(1, "Choose the unit this payment belongs to").max(80),
  rawMessage: z.string().trim().min(10, "Paste the full M-Pesa SMS").max(2000),
  overrideCode: z.string().trim().max(20).optional().default(""),
  overrideAmount: z.number().min(0).max(2_000_000).optional().default(0),
});

/**
 * POST /api/portal/[token]/mpesa-paste — caretaker pastes a customer M-Pesa SMS.
 *
 * This ONLY queues the message for the agency's reconciliation queue
 * (`mpesa_submissions`, status `pending_approval`). It never creates a payment,
 * never marks rent paid and never touches commission: an admin must approve it
 * in M-Pesa Reconciliation exactly as before.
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

    const { link, role, plotIds } = resolved.value;
    if (role !== "caretaker") {
      return Response.json(
        { error: "Only caretaker links can queue M-Pesa messages.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!link.plotId) {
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
        {
          error: "This link can only submit payments for its own property.",
          code: "FORBIDDEN",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const extracted = parseMpesaMessage(parsed.data.rawMessage);
    const mpesaCode = normalizeMpesaCode(parsed.data.overrideCode || extracted.mpesaCode);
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

    // Duplicate guard: the same M-Pesa code or the same SMS text can only enter
    // the queue once per agency, so double-taps cannot spam the admin.
    const messageHash = extracted.messageHash || hashRawMessage(parsed.data.rawMessage);
    const existing = await db
      .select({ id: mpesaSubmissions.id, status: mpesaSubmissions.status })
      .from(mpesaSubmissions)
      .where(
        and(
          eq(mpesaSubmissions.agencyId, link.agencyId),
          eq(mpesaSubmissions.messageHash, messageHash)
        )
      )
      .limit(1);
    const existingCode = await db
      .select({ id: mpesaSubmissions.id, status: mpesaSubmissions.status })
      .from(mpesaSubmissions)
      .where(
        and(
          eq(mpesaSubmissions.agencyId, link.agencyId),
          eq(mpesaSubmissions.mpesaCode, mpesaCode)
        )
      )
      .limit(1);

    if (existing.length > 0 || existingCode.length > 0) {
      return Response.json(
        {
          error: `M-Pesa ${mpesaCode} is already in the reconciliation queue. The agency will approve it once.`,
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

    const meta: SubmissionMeta = {
      kind: "mpesa_paste",
      workflow: "caretaker_submitted",
      submittedByToken: link.id,
      submittedByRole: "caretaker",
      submittedByName: link.recipientName || "Caretaker",
      submittedAt: new Date().toISOString(),
    };

    const [submission] = await db
      .insert(mpesaSubmissions)
      .values({
        id: `msub-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: link.agencyId,
        plotId: tenant.plotId,
        tenantId: tenant.id,
        submittedByRole: "caretaker",
        submittedByName: link.recipientName || "Caretaker",
        // The envelope rides along with the raw SMS so the queue row carries its
        // provenance (which link, when) without a schema change.
        rawMessage: encodeMeta(parsed.data.rawMessage, meta),
        messageHash,
        mpesaCode,
        parsedAmount: amount,
        parsedSender: extracted.senderName || "",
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
      message: `${link.recipientName || "Caretaker"} queued ${mpesaCode} — KES ${amount.toLocaleString("en-KE")} from ${extracted.senderName || "unknown sender"} for Unit ${tenant.unitNumber}. Approve it in M-Pesa Reconciliation.`,
      relatedId: submission.id,
      isRead: false,
      createdAt: new Date(),
    });

    await writeAuditLog({
      agencyId: link.agencyId,
      actorRole: "caretaker",
      actorName: link.recipientName || "Caretaker",
      actorPortal: "caretaker",
      actorScope: `portal_link:${link.id}`,
      action: "mpesa.paste_queued",
      entityType: "mpesa_submission",
      entityId: submission.id,
      summary: `Queued M-Pesa ${mpesaCode} (KES ${amount}) for ${tenant.unitNumber} — pending admin approval`,
      after: {
        mpesaCode,
        amount,
        tenantId: tenant.id,
        unitNumber: tenant.unitNumber,
        billingPeriod,
        status: "pending_approval",
      },
      metadata: { source: "portal_link", portalLinkId: link.id },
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
          workflow: "caretaker_submitted",
        },
        message:
          "Queued for agency approval. Rent is NOT marked paid until an admin reconciles this message.",
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  });
}
