import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { withVendorDispatchDatabaseReady } from "@/db/bootstrap";
import { maintenanceRequests } from "@/db/schema";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import { sanitizeMultilineText } from "@/lib/sanitize";
import {
  landlordApprovalStatusLabel,
  repairSettlementModeLabel,
} from "@/lib/repair-routing";
import { recordLandlordRepairDecision } from "@/lib/vendor-dispatch";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

const decisionSchema = z.object({
  decision: z.enum(["approve_agency_fundi", "landlord_self_handling"]),
  note: z.string().trim().max(600).optional().default(""),
});

/**
 * POST /api/portal/[token]/maintenance/[id] — landlord quick actions.
 *
 *   approve_agency_fundi     "Approve Agency Fundi" → mark approved, dispatch
 *                            the assigned fundi and tell the provider.
 *   landlord_self_handling   "I Will Send My Own Fundi" → record the landlord's
 *                            own fundi; no agency dispatch, nothing deducted.
 *
 * Only landlord links with maintenance permission, and only tickets on the
 * link's own plots, can be decided. Money is never recomputed here.
 */
export async function POST(request: Request, { params }: { params: Promise<{ token: string; id: string }> }) {
  return withVendorDispatchDatabaseReady(async () => {
    const { token, id } = await params;
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;

    const { link, role, plotIds, permissions } = resolved.value;
    if (role !== "landlord") {
      return Response.json(
        { error: "Only landlord links can decide repair routing.", code: "FORBIDDEN" },
        { status: 403, headers: NO_STORE }
      );
    }
    if (!permissions.maintenance) {
      return Response.json(
        { error: "Maintenance is not enabled on this link. Ask the agency to re-issue it.", code: "FORBIDDEN" },
        { status: 403, headers: NO_STORE }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = decisionSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Check the decision.", code: "INVALID_INPUT" },
        { status: 400, headers: NO_STORE }
      );
    }

    const [ticket] = await db
      .select()
      .from(maintenanceRequests)
      .where(and(eq(maintenanceRequests.id, id), eq(maintenanceRequests.agencyId, link.agencyId)))
      .limit(1);
    if (!ticket) {
      return Response.json({ error: "That repair was not found.", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }
    if (!plotIds.includes(ticket.plotId)) {
      return Response.json(
        { error: "That repair is outside this link's properties.", code: "FORBIDDEN" },
        { status: 403, headers: NO_STORE }
      );
    }
    if (ticket.landlordApprovalStatus === "landlord_self_handling") {
      return Response.json(
        { error: "You already chose to send your own fundi for this repair.", code: "ALREADY_DECIDED" },
        { status: 409, headers: NO_STORE }
      );
    }

    const note = sanitizeMultilineText(parsed.data.note, 600);
    const result = await recordLandlordRepairDecision({
      agencyId: link.agencyId,
      ticketId: ticket.id,
      plotId: ticket.plotId,
      landlordName: link.recipientName || "Landlord",
      decision: parsed.data.decision,
      note,
    });

    if (!result.ok) {
      return Response.json(
        { error: "That repair could not be updated.", code: result.reason.toUpperCase() },
        { status: 409, headers: NO_STORE }
      );
    }

    const message =
      parsed.data.decision === "landlord_self_handling"
        ? "Recorded. You will handle this repair with your own fundi — nothing will be deducted."
        : result.vendor
          ? `Approved. ${result.vendor.name} has been dispatched and will contact the tenant.`
          : "Approved. The agency will dispatch its fundi and update you.";

    return Response.json(
      {
        ok: true,
        decision: parsed.data.decision,
        approvalStatus: result.approvalStatus,
        approvalStatusLabel: landlordApprovalStatusLabel(result.approvalStatus),
        settlementLabel: repairSettlementModeLabel(ticket.settlementMode),
        vendor: result.vendor,
        message,
      },
      { headers: NO_STORE }
    );
  });
}
