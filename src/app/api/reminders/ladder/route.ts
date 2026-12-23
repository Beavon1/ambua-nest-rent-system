import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { writeAuditLog } from "@/lib/audit";
import { requireLedgerAdmin } from "@/lib/payment-route-guard";
import { resolveActorContext } from "@/lib/rbac";
import { runAgencyLadder } from "@/lib/rent-ladder";

export const dynamic = "force-dynamic";

/** "Run now": the same steps as the automatic run, for this agency only. */
export async function POST(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = await requireLedgerAdmin(actor, "run the rent reminder ladder");
    if (denied) return denied;
    const summary = await runAgencyLadder(actor.agencyId);
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "rent_ladder.run",
      entityType: "reminder_schedule",
      entityId: actor.agencyId,
      summary: `Ran the rent reminder ladder: ${summary.sent} sent, ${summary.failed} failed, ${summary.lockouts} lockout penalties.`,
    });
    return Response.json(summary);
  } catch (error) {
    console.error("[POST /api/reminders/ladder] Error:", error);
    return Response.json({ error: "Could not run the reminders." }, { status: 500 });
  }
}
