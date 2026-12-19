import { NextRequest } from "next/server";
import { db } from "@/db";
import { mpesaIngestionEvents, plots, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  assertPlotScope,
  assertSameAgency,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { postPaymentForIngestion, settleIngestionEvent } from "@/lib/mpesa-reconcile";
import { writeAuditLog } from "@/lib/audit";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const resolveSchema = z.object({
  action: z.enum(["assign", "dismiss"]),
  tenantId: z.string().trim().min(1).max(120).optional(),
  note: z.string().trim().max(400).optional().default(""),
});

/**
 * POST /api/mpesa/review/[id] — resolve one Needs Review entry.
 *
 * `assign`  → posts the confirmation to the chosen tenancy (idempotently) and
 *             marks the event matched.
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

      // assign
      if (!parsed.data.tenantId) {
        return { error: "Select the tenant this payment belongs to.", status: 400 as const };
      }

      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, parsed.data.tenantId))
        .limit(1);
      if (!tenant) return { error: "Tenant not found", status: 404 as const };
      if (tenant.agencyId !== event.agencyId) {
        return { error: "Tenant belongs to another workspace", status: 403 as const };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, tenant.plotId))
        .limit(1);
      if (!plot) return { error: "Tenant has no plot", status: 404 as const };

      const scopeErr = assertPlotScope(actor, plot, "assign this payment");
      if (scopeErr) return { response: scopeErr };

      const payment = await postPaymentForIngestion({
        event,
        tenant,
        plot,
        actor,
        actorName: actor.actorName || "Admin review",
        notes: `Assigned from Needs Review by ${actor.actorName || "admin"}${
          parsed.data.note ? ` — ${parsed.data.note}` : ""
        }`,
      });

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
