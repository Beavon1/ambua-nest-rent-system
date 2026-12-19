import { NextRequest } from "next/server";
import { db } from "@/db";
import { evictionNotices, plots } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  assertPlotScope,
  notFoundResponse,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { writeAuditLog } from "@/lib/audit";
import {
  EVICTION_STATUSES,
  isEvictionStatus,
  isValidStatusTransition,
  statusLabel,
} from "@/lib/evictions";
import {
  deliverEvictionNotice,
  loadTenantAndPlot,
} from "@/lib/evictions-server";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  status: z.enum(EVICTION_STATUSES as [string, ...string[]]).optional(),
  resend: z.boolean().optional().default(false),
  note: z.string().trim().max(500).optional().default(""),
});

/**
 * PATCH /api/evictions/[id]
 *
 *  - `{ status }`  moves the notice along its lifecycle (remedied / vacated /
 *                  escalated) and records who decided it and when.
 *  - `{ resend }`  re-delivers the same notice (same reference, same wording)
 *                  through the WhatsApp window engine.
 */
export async function PATCH(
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
      ["admin", "landlord"],
      "update an eviction notice"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid notice update" },
        { status: 400 }
      );
    }
    const input = parsed.data;
    if (!input.status && !input.resend) {
      return Response.json(
        { error: "Provide either a new status or resend: true." },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [notice] = await db
        .select()
        .from(evictionNotices)
        .where(
          and(
            eq(evictionNotices.id, id),
            eq(evictionNotices.agencyId, actor.agencyId)
          )
        )
        .limit(1);

      if (!notice) return { notFound: true as const };

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, notice.plotId))
        .limit(1);
      if (!plot) return { notFound: true as const };

      const scopeErr = assertPlotScope(
        actor,
        plot,
        "update a notice to vacate for this plot"
      );
      if (scopeErr) return { response: scopeErr };

      if (input.resend) {
        if (notice.status === "remedied" || notice.status === "vacated") {
          return {
            error: `This notice is already marked ${statusLabel(notice.status)} and cannot be re-served.`,
            status: 409 as const,
          };
        }
        const bundle = await loadTenantAndPlot(notice.tenantId, actor.agencyId);
        if (!bundle) return { notFound: true as const };
        if (!bundle.tenant.phone) {
          return {
            error:
              "The tenant has no phone number on file — print or hand-deliver the notice instead.",
            status: 409 as const,
          };
        }

        const outcome = await deliverEvictionNotice({
          notice,
          tenant: bundle.tenant,
          plot: bundle.plot,
          actor,
          resend: true,
        });

        return {
          notice: outcome.notice,
          whatsapp: {
            ok: outcome.delivery.ok,
            status: outcome.delivery.status,
            channel: outcome.delivery.channel,
            fallbackReason: outcome.delivery.fallbackReason,
            templateName: outcome.delivery.templateName,
            waLinkTo: outcome.delivery.waLinkTo,
            error: outcome.delivery.error,
          },
        };
      }

      const nextStatus = input.status as string;
      if (!isEvictionStatus(nextStatus)) {
        return { error: "Unknown notice status.", status: 400 as const };
      }
      const currentStatus = isEvictionStatus(notice.status)
        ? notice.status
        : "draft";

      if (nextStatus === currentStatus) {
        return {
          error: `This notice is already ${statusLabel(currentStatus)}.`,
          status: 409 as const,
        };
      }
      if (!isValidStatusTransition(currentStatus, nextStatus)) {
        return {
          error: `Cannot move a ${statusLabel(currentStatus)} notice to ${statusLabel(nextStatus)}.`,
          status: 409 as const,
        };
      }

      const now = new Date();
      const [updated] = await db
        .update(evictionNotices)
        .set({
          status: nextStatus,
          remediedAt: nextStatus === "remedied" ? now : notice.remediedAt,
          updatedAt: now,
        })
        .where(eq(evictionNotices.id, notice.id))
        .returning();

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action:
          nextStatus === "remedied"
            ? "eviction_notice_remedied"
            : nextStatus === "vacated"
            ? "eviction_notice_vacated"
            : "eviction_notice_status_changed",
        entityType: "eviction_notice",
        entityId: notice.id,
        summary: `Notice ${notice.noticeRef} moved from ${statusLabel(currentStatus)} to ${statusLabel(nextStatus)}${input.note ? ` — ${input.note}` : ""}`,
        before: { status: currentStatus },
        after: { status: nextStatus },
        metadata: {
          noticeRef: notice.noticeRef,
          tenantId: notice.tenantId,
          plotId: notice.plotId,
          note: input.note || undefined,
        },
      });

      return { notice: updated ?? notice, whatsapp: null };
    });

    if ("notFound" in result) {
      return notFoundResponse("Eviction notice not found");
    }
    if ("response" in result) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json(result);
  } catch (error) {
    console.error("[PATCH /api/evictions/[id]] Error:", error);
    return Response.json(
      { error: "Failed to update the eviction notice" },
      { status: 500 }
    );
  }
}
