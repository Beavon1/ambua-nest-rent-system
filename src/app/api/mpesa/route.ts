import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  mpesaSubmissions,
  payments,
  plots,
  systemNotifications,
  tenants,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { parseMpesaMessage } from "@/lib/mpesa";
import { getCurrentPeriod, getTodayISO, normalizeMpesaCode } from "@/lib/format";
import { dispatchWhatsAppReceipt } from "@/lib/whatsapp-receipt";
import {
  ingestMpesaConfirmation,
  settleIngestionEvent,
  linkSubmissionToEvent,
} from "@/lib/mpesa-reconcile";
import { writeAuditLog } from "@/lib/audit";
import {
  assertPlotScope,
  getAccessiblePlotIds,
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { isFieldAgent } from "@/lib/staff";
import { sanitizeMultilineText } from "@/lib/sanitize";
import { stageApproval, stagedResponse } from "@/lib/approvals";

export const dynamic = "force-dynamic";

const submitMpesaSchema = z.object({
  tenantId: z.string().trim().min(1, "Please select the tenant for this M-Pesa message"),
  rawMessage: z.string().trim().min(8, "Please paste a valid M-Pesa confirmation message").max(3000),
  submittedByRole: z.enum(["admin", "caretaker"]).default("admin"),
  submittedByName: z.string().trim().max(160).optional().default(""),
  overrideAmount: z.coerce.number().positive().optional(),
  overrideCode: z.string().trim().max(40).optional(),
  overrideDate: z.string().trim().optional(),
  billingPeriod: z.string().trim().optional(),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const rows = await withDatabaseReady(async () => {
      if (actor.role === "landlord" || actor.role === "tenant") return [];
      if (actor.role === "caretaker") {
        const plotIds = await getAccessiblePlotIds(actor);
        if (!plotIds || plotIds.length === 0) return [];
        return db
          .select()
          .from(mpesaSubmissions)
          .where(
            and(
              eq(mpesaSubmissions.agencyId, actor.agencyId),
              inArray(mpesaSubmissions.plotId, plotIds)
            )
          )
          .orderBy(desc(mpesaSubmissions.createdAt));
      }
      return db
        .select()
        .from(mpesaSubmissions)
        .where(eq(mpesaSubmissions.agencyId, actor.agencyId))
        .orderBy(desc(mpesaSubmissions.createdAt));
    });
    return Response.json({ submissions: rows });
  } catch (error) {
    console.error("[GET /api/mpesa] Error:", error);
    return Response.json(
      { error: "Failed to load M-Pesa submissions" },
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
      ["admin", "caretaker"],
      "paste M-Pesa payment confirmations"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsedInput = submitMpesaSchema.safeParse(body);
    if (!parsedInput.success) {
      return Response.json(
        { error: parsedInput.error.issues[0]?.message ?? "Invalid M-Pesa paste payload" },
        { status: 400 }
      );
    }

    const cleanRawMessage = sanitizeMultilineText(parsedInput.data.rawMessage, 2000);
    parsedInput.data.rawMessage = cleanRawMessage;
    const extracted = parseMpesaMessage(cleanRawMessage);
    const mpesaCode = normalizeMpesaCode(
      parsedInput.data.overrideCode || extracted.mpesaCode
    );
    const amount = Number(parsedInput.data.overrideAmount || extracted.amount) || 0;
    const paymentDate =
      parsedInput.data.overrideDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(parsedInput.data.overrideDate)
        ? parsedInput.data.overrideDate
        : extracted.paymentDate || getTodayISO();
    const billingPeriod =
      parsedInput.data.billingPeriod &&
      /^\d{4}-\d{2}$/.test(parsedInput.data.billingPeriod)
        ? parsedInput.data.billingPeriod
        : extracted.billingPeriod || getCurrentPeriod();

    if (amount <= 0) {
      return Response.json(
        {
          error:
            "Could not detect a positive KES amount from the pasted M-Pesa message. Please verify the text or enter the amount.",
        },
        { status: 400 }
      );
    }

    if (!mpesaCode) {
      return Response.json(
        {
          error:
            "Could not detect an M-Pesa transaction code (e.g. TD49K8M2PQ). Please verify the pasted message or specify the code.",
        },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, parsedInput.data.tenantId))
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
        "submit M-Pesa messages for this plot"
      );
      if (scopeErr) return { response: scopeErr };

      /**
       * Maker-Checker: a field agent's M-Pesa paste waits for the CEO. Nothing
       * is ingested here — no reconciliation event, no submission row, no
       * ledger entry, no receipt.
       */
      if (isFieldAgent(actor)) {
        const staged = await stageApproval({
          actor,
          kind: "payment",
          source: "/api/mpesa",
          payload: { ...parsedInput.data },
          summary: `M-Pesa paste ${mpesaCode} · KES ${amount.toLocaleString()} for ${tenant.fullName} — ${plot.name} Unit ${tenant.unitNumber}, period ${billingPeriod}.`,
          plotId: plot.id,
          tenantId: tenant.id,
        });
        return { staged };
      }

      // Record the confirmation exactly once. A receipt number (or identical
      // message content) that was already ingested is refused here, before any
      // ledger row can be created.
      const ingestion = await ingestMpesaConfirmation({
        agencyId: plot.agencyId,
        source: "paste",
        rawMessage: parsedInput.data.rawMessage,
        mpesaReceiptNumber: mpesaCode,
        amount,
        senderPhone: extracted.senderPhone,
        senderName: extracted.senderName,
        accountReference: extracted.accountReference,
        paymentDate,
        billingPeriod,
        forcedTenantId: tenant.id,
        autoPost: false,
        actor,
        actorName: actor.actorName,
      });

      if (ingestion.duplicate) {
        const seen = ingestion.event;
        return {
          error: `Duplicate blocked: ${
            mpesaCode ? `M-Pesa code ${mpesaCode}` : "This exact M-Pesa message"
          } was already received on ${seen.createdAt.toISOString().slice(0, 10)} (${seen.status.replace(
            "_",
            " "
          )}).`,
          status: 409 as const,
          duplicateOf: { eventId: seen.id, status: seen.status, paymentId: seen.paymentId },
        };
      }

      if (ingestion.match && ingestion.match.status === "needs_review") {
        return {
          error: ingestion.match.reasons[0] ?? "This confirmation needs manual review.",
          status: 409 as const,
        };
      }

      // STRICT DEDUPLICATION CHECK 1: Existing posted payment by M-Pesa code (agency-scoped)
      const [dupCodePayment] = await db
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.agencyId, plot.agencyId),
            eq(payments.mpesaCode, mpesaCode),
            ne(payments.approvalStage, "voided")
          )
        )
        .limit(1);
      if (dupCodePayment) {
        return {
          error: `Duplicate blocked: M-Pesa code ${mpesaCode} is already posted to the rent ledger (Payment ${dupCodePayment.id}).`,
          status: 409 as const,
        };
      }

      // STRICT DEDUPLICATION CHECK 2: Existing posted payment by message hash (agency-scoped)
      const [dupHashPayment] = await db
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.agencyId, plot.agencyId),
            eq(payments.rawMessageHash, extracted.messageHash),
            ne(payments.approvalStage, "voided")
          )
        )
        .limit(1);
      if (dupHashPayment) {
        return {
          error:
            "Duplicate blocked: This exact M-Pesa message was already posted to the rent ledger.",
          status: 409 as const,
        };
      }

      // STRICT DEDUPLICATION CHECK 3: Existing pending/approved submission by code or hash (agency-scoped)
      const [dupSubCode] = await db
        .select()
        .from(mpesaSubmissions)
        .where(
          and(
            eq(mpesaSubmissions.agencyId, plot.agencyId),
            eq(mpesaSubmissions.mpesaCode, mpesaCode),
            ne(mpesaSubmissions.status, "rejected")
          )
        )
        .limit(1);
      if (dupSubCode) {
        return {
          error: `Duplicate blocked: M-Pesa code ${mpesaCode} is already in the M-Pesa submission queue (${dupSubCode.status.replace("_", " ")}).`,
          status: 409 as const,
        };
      }

      const [dupSubHash] = await db
        .select()
        .from(mpesaSubmissions)
        .where(
          and(
            eq(mpesaSubmissions.agencyId, plot.agencyId),
            eq(mpesaSubmissions.messageHash, extracted.messageHash),
            ne(mpesaSubmissions.status, "rejected")
          )
        )
        .limit(1);
      if (dupSubHash) {
        return {
          error:
            "Duplicate blocked: This exact M-Pesa message has already been submitted.",
          status: 409 as const,
        };
      }

      const now = new Date();
      const submissionId = `mps-${crypto.randomUUID().slice(0, 12)}`;

      // Admin pastes -> auto-approved & posted directly to payments ledger
      // Caretakers can NEVER bypass Admin approval even if they send submittedByRole:"admin" in body
      const effectiveRole =
        actor.role === "caretaker" ? "caretaker" : parsedInput.data.submittedByRole;
      if (effectiveRole === "admin") {
        const paymentId = `pay-${crypto.randomUUID().slice(0, 12)}`;
        const [createdPayment] = await db
          .insert(payments)
          .values({
            id: paymentId,
            agencyId: plot.agencyId,
            plotId: plot.id,
            tenantId: tenant.id,
            amount,
            mpesaCode,
            rawMessageHash: extracted.messageHash,
            paymentMethod: "M-Pesa",
            paymentDate,
            billingPeriod,
            notes: `Posted via pasted M-Pesa SMS${extracted.senderName ? ` (${extracted.senderName})` : ""}`,
            ingestionEventId: ingestion.event.id,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        const [createdSub] = await db
          .insert(mpesaSubmissions)
          .values({
            id: submissionId,
            agencyId: plot.agencyId,
            plotId: plot.id,
            tenantId: tenant.id,
            submittedByRole: "admin",
            submittedByName: parsedInput.data.submittedByName || "Admin / Agent",
            rawMessage: parsedInput.data.rawMessage,
            messageHash: extracted.messageHash,
            mpesaCode,
            parsedAmount: amount,
            parsedSender: extracted.senderName,
            parsedDate: paymentDate,
            billingPeriod,
            status: "approved",
            reviewedBy: "Admin (Direct Post)",
            reviewedAt: now.toISOString(),
            paymentId,
            createdAt: now,
          })
          .returning();

        await settleIngestionEvent({
          eventId: ingestion.event.id,
          status: "matched",
          paymentId,
          tenantId: tenant.id,
          plotId: plot.id,
          reviewedBy: parsedInput.data.submittedByName || "Admin M-Pesa Paste",
          note: "Direct-posted from pasted M-Pesa SMS",
        });
        await linkSubmissionToEvent(ingestion.event.id, submissionId, "matched");

        await writeAuditLog({
          agencyId: plot.agencyId,
          actor,
          action: "mpesa_paste_posted",
          entityType: "payment",
          entityId: paymentId,
          summary: `Posted KES ${amount.toLocaleString()} from a pasted M-Pesa SMS (${mpesaCode}) to ${tenant.fullName} — ${plot.name} Unit ${tenant.unitNumber}.`,
          after: { amount, mpesaCode, tenantId: tenant.id, plotId: plot.id },
          metadata: { ingestionEventId: ingestion.event.id, submissionId },
        });

        const whatsappDelivery = await dispatchWhatsAppReceipt({
          paymentId,
          mode: "auto",
          actorRole: "admin",
          actorName: parsedInput.data.submittedByName || "Admin M-Pesa Paste",
        }).catch(() => null);

        const [finalPayment] = await db
          .select()
          .from(payments)
          .where(eq(payments.id, paymentId))
          .limit(1);

        return {
          status: 201 as const,
          mode: "direct_posted",
          payment: finalPayment ?? createdPayment,
          submission: createdSub,
          whatsappDelivery,
        };
      }

      // Caretaker pastes -> routed to Admin approval queue!
      const [createdSub] = await db
        .insert(mpesaSubmissions)
        .values({
          id: submissionId,
          agencyId: plot.agencyId,
          plotId: plot.id,
          tenantId: tenant.id,
          submittedByRole: "caretaker",
          submittedByName:
            parsedInput.data.submittedByName ||
            plot.caretakerName ||
            "Caretaker",
          rawMessage: parsedInput.data.rawMessage,
          messageHash: extracted.messageHash,
          mpesaCode,
          parsedAmount: amount,
          parsedSender: extracted.senderName,
          parsedDate: paymentDate,
          billingPeriod,
          status: "pending_approval",
          createdAt: now,
        })
        .returning();

      await linkSubmissionToEvent(ingestion.event.id, submissionId, "pending_verification");

      await writeAuditLog({
        agencyId: plot.agencyId,
        actor,
        action: "mpesa_submission_created",
        entityType: "mpesa_submission",
        entityId: createdSub.id,
        summary: `${createdSub.submittedByName} submitted KES ${amount.toLocaleString()} (${mpesaCode}) for ${tenant.fullName} — ${plot.name} Unit ${tenant.unitNumber}; awaiting admin verification.`,
        after: {
          amount,
          mpesaCode,
          status: "pending_approval",
          tenantId: tenant.id,
        },
        metadata: { ingestionEventId: ingestion.event.id },
      });

      await db.insert(systemNotifications).values({
        id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
        agencyId: plot.agencyId,
        recipientRole: "agent",
        category: "mpesa_approval",
        title: `Caretaker M-Pesa Submission Pending Approval (${mpesaCode})`,
        message: `${createdSub.submittedByName} submitted KES ${amount.toLocaleString()} for ${tenant.fullName} (${plot.name} - Unit ${tenant.unitNumber}). Review & approve to post to ledger.`,
        relatedId: createdSub.id,
      });

      return {
        status: 201 as const,
        mode: "pending_approval",
        submission: createdSub,
      };
    });

    if ("response" in result && result.response) return result.response;
    if ("staged" in result && result.staged) return stagedResponse(result.staged);
    if ("error" in result) {
      return Response.json(
        {
          error: result.error,
          ...("duplicateOf" in result && result.duplicateOf
            ? { duplicateOf: result.duplicateOf }
            : {}),
        },
        { status: result.status }
      );
    }

    return Response.json(result, { status: 201 });
  } catch (error) {
    console.error("[POST /api/mpesa] Error:", error);
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to process M-Pesa message",
      },
      { status: 500 }
    );
  }
}
