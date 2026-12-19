import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { queryStkStatus, stkStatusLabel } from "@/lib/mpesa-stk";

export const dynamic = "force-dynamic";

/**
 * POST /api/mpesa/stk-push/[id]/query — the STK query fallback.
 *
 * When Safaricom's callback never arrives (network outage, callback URL
 * misconfigured), the office can ask Daraja directly. A paid answer is applied
 * through the same idempotent path as a callback, so it cannot double-post.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "query an STK Push status");
    if (roleErr) return roleErr;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: only office staff can query STK Push status.");
    }

    const result = await withDatabaseReady(() =>
      queryStkStatus({ agencyId: actor.agencyId, requestId: id })
    );

    if (!result.ok) {
      return Response.json({ error: result.error }, { status: 400 });
    }

    return Response.json({
      ok: true,
      status: result.status ?? "pending",
      statusLabel: stkStatusLabel(result.status ?? "pending"),
      resultDesc: result.resultDesc ?? "",
      applied: Boolean(result.applied),
    });
  } catch (error) {
    console.error("[POST /api/mpesa/stk-push/:id/query] Error:", error);
    return Response.json({ error: "Failed to query the STK Push" }, { status: 500 });
  }
}
