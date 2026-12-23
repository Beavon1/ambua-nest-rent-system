import { NextRequest } from "next/server";
import { db } from "@/db";
import { mpesaIngestionEvents, plots, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  assertPlotScope,
  assertSameAgency,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { postPaymentForIngestion, settleIngestionEvent } from "@/lib/mpesa-reconcile";
import { writeAuditLog } from "@/lib/audit";
import { rememberPayer } from "@/lib/payer-aliases";
import { reallocatePayment } from "@/lib/payment-adjustments";
import { validateAllocations } from "@/lib/payment-allocation";
import { staffCan } from "@/lib/staff";
import { dispatchWhatsAppReceipt } from "@/lib/whatsapp-receipt";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const resolveSchema = z.object({
  action: z.enum(["assign", "dismiss", "flag_refund"]),
  tenantId: z.string().trim().min(1).max(120).optional(),
  /** Verify this sender as a payer for the chosen unit(s). */
  rememberPayer: z.boolean().optional().default(false),
  allocations: z
    .array(
      z.object({
        tenantId: z.string().trim().max(120).optional(),
        category: z.enum(["rent", "deposit", "water", "other"]),
        amount: z.number().positive(),
        billingPeriod: z.string().trim().max(7),
      })
    )
    .min(1)
    .max(12)
    .optional(),
  note: z.string().trim().max(400).optional().default(""),
});

/**
 * POST /api/mpesa/review/[id] — resolve one Needs Review entry.
 *
 * `assign`  → posts the confirmation to the chosen tenancy (idempotently) and
 *             marks the event matched.
 *             With `allocations` the payment is split over units or charges;
 *             with `rememberPayer` the sender matches on their own next time.
 * `flag_refund` → keeps the money in suspense, marked to be sent back.
 * `dismiss` → closes it as rejected (e.g. a personal transfer, not rent).
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body as Record<string, unknown>)
    );

    const denied = requireRoles(
      actor,
      ["admin"],
      "resolve M-Pesa needs-review entries"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = resolveSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid review action" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [event] = await db
        .select()
        .from(mpesaIngestionEvents)
        .where(eq(mpesaIngestionEvents.id, id))
        .limit(1);

      if (!event) return { error: "Entry not found", status: 404 as const };
      const agErr = assertSameAgency(actor, event.agencyId, "M-Pesa entry");
      if (agErr) return { response: agErr };

      if (event.status === "matched" || event.status === "rejected") {
        return {
          error: `This confirmation was already ${event.status}.`,
          status: 409 as const,
        };
      }

      if (parsed.data.action === "dismiss") {
        await settleIngestionEvent({
          eventId: event.id,
          status: "rejected",
          reviewedBy: actor.actorName,
          note: parsed.data.note || "Dismissed from the Needs Review queue",
        });
        await writeAuditLog({
          agencyId: event.agencyId,
          actor,
          action: "mpesa_review_dismissed",
          entityType: "mpesa_ingestion_event",
          entityId: event.id,
          summary: `Dismissed M-Pesa confirmation ${event.mpesaReceiptNumber || event.id} (KES ${Number(event.amount).toLocaleString()}) — ${parsed.data.note || "not rent"}`,
          before: { status: event.status },
          after: { status: "rejected" },
          metadata: { senderPhone: event.senderPhone },
        });
        return { ok: true, resolution: "rejected" as const, eventId: event.id };
      }

      if (parsed.data.action === "flag_refund") {
        if (!parsed.data.note) {
          return { error: "Say why this money should be refunded.", status: 400 as const };
        }
        await settleIngestionEvent({
          eventId: event.id,
          status: "refund_flagged",
          reviewedBy: actor.actorName,
          note: parsed.data.note,
        });
        await writeAuditLog({
          agencyId: event.agencyId,
          actor,
          action: "mpesa_review_refund_flagged",
          entityType: "mpesa_ingestion_event",
          entityId: event.id,
          summary: `Flagged M-Pesa confirmation ${event.mpesaReceiptNumber || event.id} (KES ${Number(event.amount).toLocaleString()}) for refund: ${parsed.data.note}`,
          before: { status: event.status },
          after: { status: "refund_flagged" },
        });
        return { ok: true, resolution: "refund_flagged" as const, eventId: event.id };
      }

      // assign, optionally split over several months, charges or units
      const lines = parsed.data.allocations;
      const mainTenantId = parsed.data.tenantId ?? lines?.[0]?.tenantId;
      if (!mainTenantId) {
        return { error: "Select the tenant this payment belongs to.", status: 400 as const };
      }
      if (lines) {
        const invalid = validateAllocations(lines, Number(event.amount) || 0);
        if (invalid) return { error: invalid, status: 400 as const };
      }
      if (parsed.data.rememberPayer && !staffCan(actor, "direct_write")) {
        return { error: "Only office staff can remember a payer.", status: 403 as const };
      }

      const unitIds = [
        ...new Set([mainTenantId, ...(lines ?? []).map((line) => line.tenantId || mainTenantId)]),
      ];
      const units = await db
        .select({ tenant: tenants, plot: plots })
        .from(tenants)
        .innerJoin(plots, eq(plots.id, tenants.plotId))
        .where(and(inArray(tenants.id, unitIds), eq(tenants.agencyId, event.agencyId)));
      if (units.length !== unitIds.length) return { error: "Tenant not found", status: 404 as const };
      for (const unit of units) {
        const scopeErr = assertPlotScope(actor, unit.plot, "assign this payment");
        if (scopeErr) return { response: scopeErr };
        if (unit.tenant.status === "vacant") {
          return {
            error: `Unit ${unit.tenant.unitNumber} is vacant. Add the tenant before posting a payment.`,
            status: 409 as const,
          };
        }
      }
      const { tenant, plot } = units.find((unit) => unit.tenant.id === mainTenantId)!;

      const payment = await postPaymentForIngestion({
        event,
        tenant,
        plot,
        actor,
        actorName: actor.actorName || "Admin review",
        skipReceipt: Boolean(lines),
        notes: `Assigned from Needs Review by ${actor.actorName || "admin"}${
          parsed.data.note ? ` — ${parsed.data.note}` : ""
        }`,
      });
      if (payment.tenantId !== tenant.id) {
        return {
          error: "This M-Pesa code is already on the ledger for another unit.",
          status: 409 as const,
        };
      }

      if (lines) {
        const plotOf = new Map(units.map((unit) => [unit.tenant.id, unit.plot.id]));
        const split = await reallocatePayment({
          agencyId: event.agencyId,
          paymentId: payment.id,
          lines: lines.map((line) => {
            const tenantId = line.tenantId || mainTenantId;
            return { ...line, tenantId, plotId: plotOf.get(tenantId) ?? plot.id };
          }),
          reason: parsed.data.note || "Split from the suspense queue",
          actor,
        });
        if (!split.ok) {
          return {
            error: `The payment was posted to Unit ${tenant.unitNumber} but not split: ${split.error}`,
            status: 409 as const,
          };
        }
        // One receipt per unit, sent only after the split is final.
        const sent = new Set<string>();
        for (const [index, line] of lines.entries()) {
          const tenantId = line.tenantId || mainTenantId;
          if (sent.has(tenantId)) continue;
          sent.add(tenantId);
          await dispatchWhatsAppReceipt({
            paymentId: split.paymentIds[index],
            mode: "auto",
            actorRole: "admin",
            actorName: actor.actorName,
          }).catch(() => null);
        }
      }

      if (parsed.data.rememberPayer) {
        const alias = await rememberPayer({
          agencyId: event.agencyId,
          tenantIds: unitIds,
          senderPhone: event.senderPhone,
          senderName: event.senderName,
          verifiedByName: actor.actorName,
          sourceEventId: event.id,
        });
        if (alias) {
          await writeAuditLog({
            agencyId: event.agencyId,
            actor,
            action: "payer_alias.verified",
            entityType: "payer_alias",
            entityId: event.id,
            summary: `${actor.actorName} verified ${event.senderName || event.senderPhone} as a payer for ${units
              .map((unit) => `${unit.plot.name} Unit ${unit.tenant.unitNumber}`)
              .join(", ")}`,
            after: { payer: alias.key, tenantIds: unitIds },
          });
        }
      }

      await settleIngestionEvent({
        eventId: event.id,
        status: "matched",
        paymentId: payment.id,
        tenantId: tenant.id,
        plotId: plot.id,
        reviewedBy: actor.actorName,
        note: parsed.data.note || "Assigned from the Needs Review queue",
      });

      await writeAuditLog({
        agencyId: event.agencyId,
        actor,
        action: "mpesa_review_assigned",
        entityType: "payment",
        entityId: payment.id,
        summary: `Assigned M-Pesa confirmation ${event.mpesaReceiptNumber || event.id} (KES ${Number(event.amount).toLocaleString()}) to ${tenant.fullName} — ${plot.name} Unit ${tenant.unitNumber}.`,
        before: { status: event.status, tenantId: event.tenantId },
        after: { status: "matched", tenantId: tenant.id, paymentId: payment.id },
        metadata: { ingestionEventId: event.id },
      });

      return {
        ok: true,
        resolution: "matched" as const,
        eventId: event.id,
        payment,
      };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json(result);
  } catch (error) {
    console.error("[POST /api/mpesa/review/[id]] Error:", error);
    return Response.json(
      { error: "Failed to resolve the M-Pesa review entry" },
      { status: 500 }
    );
  }
}
