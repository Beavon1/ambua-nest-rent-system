import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import {
  cancelQueued,
  listQueue,
  processWhatsAppQueue,
  queueSummary,
  reapStuckSending,
  requeueFailed,
} from "@/lib/whatsapp-queue";

export const dynamic = "force-dynamic";

/**
 * Per-agency WhatsApp outbound queue.
 *
 * Every row is filtered by the session's `agency_id`, so one agency never sees
 * another's receipts, reminders or notices. Reads need `view_whatsapp`;
 * cancel/retry need `manage_whatsapp` (CEO only).
 */
const actionSchema = z.object({
  action: z.enum(["cancel", "requeue_failed"]),
  id: z.string().trim().max(80).optional().default(""),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "view the WhatsApp queue");
    if (roleErr) return roleErr;
    if (!staffCan(actor, "view_whatsapp")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner or office manager can view the WhatsApp queue."
      );
    }

    const status = request.nextUrl.searchParams.get("status") ?? "";
    const limit = Number(request.nextUrl.searchParams.get("limit") ?? 40);

    const [items, summary] = await withDatabaseReady(() =>
      Promise.all([
        listQueue({ agencyId: actor.agencyId, status, limit }),
        queueSummary(actor.agencyId),
      ])
    );

    return Response.json(
      { items, summary, canManage: staffCan(actor, "manage_whatsapp") },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/whatsapp/queue] Error:", error);
    return Response.json({ error: "Failed to load the WhatsApp queue" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(actor, ["admin"], "manage the WhatsApp queue");
    if (roleErr) return roleErr;
    if (!staffCan(actor, "manage_whatsapp")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner (CEO) can cancel or retry queued messages."
      );
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = actionSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid action", code: "INVALID_INPUT" },
        { status: 400 }
      );
    }

    if (parsed.data.action === "cancel") {
      if (!parsed.data.id) {
        return Response.json({ error: "A queue id is required.", code: "INVALID_INPUT" }, { status: 400 });
      }
      const cancelled = await withDatabaseReady(() =>
        cancelQueued(actor.agencyId, parsed.data.id, actor.actorName)
      );
      if (!cancelled) {
        return Response.json(
          { error: "That message is not queued in this workspace.", code: "NOT_CANCELLABLE" },
          { status: 404 }
        );
      }
      const items = await listQueue({ agencyId: actor.agencyId });
      return Response.json({
        ok: true,
        message: "Message cancelled.",
        items,
        summary: await queueSummary(actor.agencyId),
      });
    }

    const reaped = await withDatabaseReady(() => reapStuckSending(actor.agencyId));
    const ids = await withDatabaseReady(() =>
      requeueFailed(actor.agencyId, actor.actorName)
    );
    // Re-queueing is not delivery. Run the bounded worker before returning so
    // the settings button reflects sent/failed/queued rows immediately.
    // Process eligible queued rows too: a previous attempt can return to
    // `queued` for a manual resend when credentials are temporarily absent.
    // Restricting this to only the newly re-queued ids would strand that row.
    const retry = await withDatabaseReady(() =>
      processWhatsAppQueue(actor.agencyId)
    ).catch(() => null);
    const items = await listQueue({ agencyId: actor.agencyId });
    const processed = retry?.processed ?? 0;
    return Response.json({
      ok: true,
      message: ids.length
        ? retry
          ? `${ids.length} failed message(s) re-queued; ${retry.sent} sent, ${retry.failed} failed, ${retry.queued} still queued.`
          : `${ids.length} failed message(s) re-queued; the retry worker could not start.`
        : processed > 0
          ? `${processed} queued message(s) processed; ${retry?.sent ?? 0} sent, ${retry?.failed ?? 0} failed.`
          : "There are no retryable failed messages to retry.",
      requeued: ids.length,
      reaped,
      retry,
      items,
      summary: await queueSummary(actor.agencyId),
    });
  } catch (error) {
    console.error("[POST /api/whatsapp/queue] Error:", error);
    return Response.json({ error: "Failed to update the WhatsApp queue" }, { status: 500 });
  }
}
