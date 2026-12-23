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
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { dispatchWhatsAppReceipt } from "@/lib/whatsapp-receipt";
import {
  settleSubmissionEvent,
  settleIngestionEvent,
} from "@/lib/mpesa-reconcile";
import { writeAuditLog } from "@/lib/audit";
import {
  assertSameAgency,
  forbiddenResponse,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { sanitizeMultilineText } from "@/lib/sanitize";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const reviewSchema = z.object({
  action: z.enum(["approve", "reject"]),
  reviewedBy: z.string().trim().max(120).optional().default("Admin / Agent"),
  rejectionReason: z.string().trim().max(500).optional().default(""),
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
      ["admin"],
      "approve or reject Caretaker M-Pesa submissions"
    );
    if (denied) return denied;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot approve or reject M-Pesa submissions.");
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = reviewSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: "Invalid review action" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [sub] = await db
        .select()
        .from(mpesaSubmissions)
        .where(eq(mpesaSubmissions.id, id))
        .limit(1);

      if (!sub) {
        return { error: "Submission not found", status: 404 as const };
      }

      const agErr = assertSameAgency(actor, sub.agencyId, "M-Pesa submission");
      if (agErr) return { response: agErr };

      if (sub.status !== "pending_approval") {
        return {
          error: `Submission has already been ${sub.status}.`,
          status: 409 as const,
        };
      }

      const now = new Date();
      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, sub.tenantId))
        .limit(1);
      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, sub.plotId))
        .limit(1);

      if (parsed.data.action === "reject") {
        const [updated] = await db
          .update(mpesaSubmissions)
          .set({
            status: "rejected",
            reviewedBy: parsed.data.reviewedBy,
            reviewedAt: now.toISOString(),
            rejectionReason:
              sanitizeMultilineText(parsed.data.rejectionReason, 500) ||
              "Rejected by Admin",
          })
          .where(eq(mpesaSubmissions.id, id))
          .returning();

        await settleSubmissionEvent({
          submissionId: sub.id,
          status: "rejected",
          reviewedBy: parsed.data.reviewedBy,
          note: updated.rejectionReason,
        });

        await writeAuditLog({
          agencyId: sub.agencyId,
          actor,
          action: "mpesa_submission_rejected",
          entityType: "mpesa_submission",
          entityId: sub.id,
          summary: `Rejected ${sub.submittedByName}'s KES ${Number(sub.parsedAmount).toLocaleString()} M-Pesa submission (${sub.mpesaCode}) for ${tenant?.fullName ?? "tenant"} — ${plot?.name ?? ""}. Reason: ${updated.rejectionReason}`,
          before: { status: "pending_approval" },
          after: { status: "rejected", rejectionReason: updated.rejectionReason },
          metadata: { mpesaCode: sub.mpesaCode, amount: sub.parsedAmount },
        });

        await db.insert(systemNotifications).values({
          id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
          agencyId: sub.agencyId,
          recipientRole: "caretaker",
          category: "mpesa_approval",
          title: `M-Pesa Submission Rejected (${sub.mpesaCode})`,
          message: `Admin rejected submission for ${tenant?.fullName ?? "tenant"} (${plot?.name ?? ""}). Reason: ${updated.rejectionReason}`,
          relatedId: updated.id,
        });

        return { submission: updated, status: 200 as const };
      }

      // Approve -> Strict agency-scoped deduplication check right before posting into payments
      if (sub.mpesaCode) {
        const [dupCode] = await db
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.agencyId, sub.agencyId),
              eq(payments.mpesaCode, sub.mpesaCode),
              ne(payments.approvalStage, "voided")
            )
          )
          .limit(1);
        if (dupCode) {
          return {
            error: `Duplicate blocked: M-Pesa code ${sub.mpesaCode} was already posted to payments.`,
            status: 409 as const,
          };
        }
      }

      if (sub.messageHash) {
        const [dupHash] = await db
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.agencyId, sub.agencyId),
              eq(payments.rawMessageHash, sub.messageHash),
              ne(payments.approvalStage, "voided")
            )
          )
          .limit(1);
        if (dupHash) {
          return {
            error:
              "Duplicate blocked: This exact M-Pesa message was already posted.",
            status: 409 as const,
          };
        }
      }

      const paymentId = `pay-${crypto.randomUUID().slice(0, 12)}`;
      const [createdPayment] = await db
        .insert(payments)
        .values({
          id: paymentId,
          agencyId: sub.agencyId,
          plotId: sub.plotId,
          tenantId: sub.tenantId,
          amount: sub.parsedAmount,
          mpesaCode: sub.mpesaCode,
          rawMessageHash: sub.messageHash,
          paymentMethod: "M-Pesa",
          paymentDate: sub.parsedDate,
          billingPeriod: sub.billingPeriod,
          notes: `Approved caretaker M-Pesa paste (${sub.submittedByName})`,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      const [updated] = await db
        .update(mpesaSubmissions)
        .set({
          status: "approved",
          reviewedBy: parsed.data.reviewedBy,
          reviewedAt: now.toISOString(),
          paymentId,
        })
        .where(eq(mpesaSubmissions.id, id))
        .returning();

      await settleSubmissionEvent({
        submissionId: sub.id,
        status: "matched",
        paymentId,
        reviewedBy: parsed.data.reviewedBy,
        note: "Approved by admin",
      });

      await writeAuditLog({
        agencyId: sub.agencyId,
        actor,
        action: "mpesa_submission_approved",
        entityType: "payment",
        entityId: paymentId,
        summary: `Approved ${sub.submittedByName}'s KES ${Number(sub.parsedAmount).toLocaleString()} M-Pesa submission (${sub.mpesaCode}) for ${tenant?.fullName ?? "tenant"} — ${plot?.name ?? ""} Unit ${tenant?.unitNumber ?? ""}.`,
        after: {
          paymentId,
          amount: sub.parsedAmount,
          mpesaCode: sub.mpesaCode,
          billingPeriod: sub.billingPeriod,
        },
        metadata: { submissionId: sub.id },
      });

      await db.insert(systemNotifications).values({
        id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
        agencyId: sub.agencyId,
        recipientRole: "caretaker",
        category: "mpesa_approval",
        title: `M-Pesa Payment Approved & Posted (${sub.mpesaCode})`,
        message: `Admin approved KES ${sub.parsedAmount.toLocaleString()} for ${tenant?.fullName ?? "tenant"} (${plot?.name ?? ""} Unit ${tenant?.unitNumber ?? ""}). Official receipt generated.`,
        relatedId: paymentId,
      });

      const whatsappDelivery = await dispatchWhatsAppReceipt({
        paymentId,
        mode: "auto",
        actorRole: "admin",
        actorName: parsed.data.reviewedBy || "Admin Approval",
      }).catch(() => null);

      const [finalPayment] = await db
        .select()
        .from(payments)
        .where(eq(payments.id, paymentId))
        .limit(1);

      return {
        submission: updated,
        payment: finalPayment ?? createdPayment,
        whatsappDelivery,
        status: 200 as const,
      };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json(result);
  } catch (error) {
    console.error("[PATCH /api/mpesa/[id]] Error:", error);
    return Response.json(
      { error: "Failed to review M-Pesa submission" },
      { status: 500 }
    );
  }
}
