import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { withVendorDispatchDatabaseReady } from "@/db/bootstrap";
import { maintenanceRequests, vendors } from "@/db/schema";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import { writeAuditLog } from "@/lib/audit";
import { sanitizeMultilineText } from "@/lib/sanitize";
import { dispatchRepairTicket } from "@/lib/vendor-dispatch";
import {
  isLandlordApprovalStatus,
  isRepairSettlementMode,
  landlordApprovalStatusLabel,
  normalizeRepairSettlementMode,
  repairSettlementModeLabel,
} from "@/lib/repair-routing";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

const bodySchema = z.object({
  action: z.enum(["dispatch", "reassign", "settlement_mode", "costs", "resolve", "reopen", "request_landlord_approval"]),
  /** Explicit fundi pick for dispatch/reassign. */
  vendorId: z.string().trim().max(120).optional(),
  estimatedCostKes: z.coerce.number().min(0).max(100_000_000).nullable().optional(),
  actualCostKes: z.coerce.number().min(0).max(100_000_000).nullable().optional(),
  settlementMode: z.enum(["landlord_direct", "deduct_from_remittance", "agency_advance"]).optional(),
  note: z.string().trim().max(600).optional().default(""),
});

/**
 * PATCH /api/maintenance/[id] — one ticket, one explicit action.
 *
 *   dispatch / reassign           1-click "Dispatch / Reassign Fundi"
 *   settlement_mode               override the snapshotted settlement mode
 *                                 (owner only — it changes money on statements)
 *   costs                         record the quote / final fundi invoice
 *   resolve / reopen              close or reopen the ticket
 *   request_landlord_approval     hold the dispatch and ask the landlord
 *
 * Nothing here touches commission, Till 9597373, viewing/commitment fees or
 * receipts: a ticket only ever carries its own repair cost.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withVendorDispatchDatabaseReady(async () => {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["admin"], "manage maintenance tickets");
    if (denied) return denied;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Check the ticket update.", code: "INVALID_INPUT" },
        { status: 400, headers: NO_STORE }
      );
    }

    const [ticket] = await db
      .select()
      .from(maintenanceRequests)
      .where(and(eq(maintenanceRequests.id, id), eq(maintenanceRequests.agencyId, actor.agencyId)))
      .limit(1);
    if (!ticket) {
      return Response.json({ error: "Ticket not found.", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }

    const data = parsed.data;
    const actorName = actor.actorName || "Agency admin";

    if (data.action === "settlement_mode") {
      if (!staffCan(actor, "edit_commission")) {
        return Response.json(
          {
            error: "Only the agency owner (CEO) can change how a repair is settled — it changes the landlord statement.",
            code: "FORBIDDEN",
          },
          { status: 403, headers: NO_STORE }
        );
      }
      const nextMode = normalizeRepairSettlementMode(data.settlementMode);
      if (!nextMode) {
        return Response.json({ error: "Choose a settlement mode.", code: "INVALID_INPUT" }, { status: 400, headers: NO_STORE });
      }
      const [row] = await db
        .update(maintenanceRequests)
        .set({ settlementMode: nextMode, updatedAt: new Date() })
        .where(and(eq(maintenanceRequests.id, id), eq(maintenanceRequests.agencyId, actor.agencyId)))
        .returning();
      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "maintenance.settlement_mode_changed",
        entityType: "maintenance_request",
        entityId: id,
        summary: `Settlement for “${ticket.title}” changed from ${repairSettlementModeLabel(ticket.settlementMode)} to ${repairSettlementModeLabel(nextMode)}${data.note ? ` — ${data.note}` : ""}.`,
        before: { settlementMode: ticket.settlementMode },
        after: { settlementMode: nextMode, note: data.note },
      });
      return Response.json({ ticket: row }, { headers: NO_STORE });
    }

    if (data.action === "costs") {
      if (!isRepairSettlementMode(ticket.settlementMode)) {
        return Response.json({ error: "Ticket has no settlement mode.", code: "INVALID_STATE" }, { status: 409, headers: NO_STORE });
      }
      const [row] = await db
        .update(maintenanceRequests)
        .set({
          ...(data.estimatedCostKes !== undefined ? { estimatedCostKes: data.estimatedCostKes } : {}),
          ...(data.actualCostKes !== undefined ? { actualCostKes: data.actualCostKes } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(maintenanceRequests.id, id), eq(maintenanceRequests.agencyId, actor.agencyId)))
        .returning();
      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "maintenance.costs_recorded",
        entityType: "maintenance_request",
        entityId: id,
        summary: `Costs on “${ticket.title}”: quote ${data.estimatedCostKes ?? ticket.estimatedCostKes ?? "—"}, final ${data.actualCostKes ?? ticket.actualCostKes ?? "—"}.`,
        before: { estimatedCostKes: ticket.estimatedCostKes, actualCostKes: ticket.actualCostKes },
        after: { estimatedCostKes: row.estimatedCostKes, actualCostKes: row.actualCostKes },
      });
      return Response.json({ ticket: row }, { headers: NO_STORE });
    }

    if (data.action === "resolve" || data.action === "reopen") {
      const resolved = data.action === "resolve";
      const [row] = await db
        .update(maintenanceRequests)
        .set({
          status: resolved ? "resolved" : "open",
          resolvedAt: resolved ? new Date() : null,
          ...(resolved && data.actualCostKes !== undefined ? { actualCostKes: data.actualCostKes } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(maintenanceRequests.id, id), eq(maintenanceRequests.agencyId, actor.agencyId)))
        .returning();
      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: resolved ? "maintenance.resolved" : "maintenance.reopened",
        entityType: "maintenance_request",
        entityId: id,
        summary: `${resolved ? "Resolved" : "Reopened"} “${ticket.title}”.`,
        before: { status: ticket.status },
        after: { status: row.status },
      });
      return Response.json({ ticket: row }, { headers: NO_STORE });
    }

    if (data.action === "request_landlord_approval") {
      const [row] = await db
        .update(maintenanceRequests)
        .set({ landlordApprovalStatus: "pending", updatedAt: new Date() })
        .where(and(eq(maintenanceRequests.id, id), eq(maintenanceRequests.agencyId, actor.agencyId)))
        .returning();
      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "maintenance.landlord_approval_requested",
        entityType: "maintenance_request",
        entityId: id,
        summary: `Dispatch on “${ticket.title}” held for landlord approval${data.note ? ` — ${data.note}` : ""}.`,
        after: { landlordApprovalStatus: "pending" },
      });
      return Response.json({ ticket: row }, { headers: NO_STORE });
    }

    // dispatch / reassign
    if (data.vendorId) {
      const [vendor] = await db
        .select({ id: vendors.id })
        .from(vendors)
        .where(and(eq(vendors.id, data.vendorId), eq(vendors.workspaceId, actor.agencyId)))
        .limit(1);
      if (!vendor) {
        return Response.json({ error: "Fundi not found in this workspace.", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
      }
    }
    const result = await dispatchRepairTicket({
      agencyId: actor.agencyId,
      ticketId: id,
      actorName,
      actorRole: actor.role,
      vendorId: data.vendorId || null,
      estimatedCostKes: data.estimatedCostKes ?? null,
      note: data.note,
      approvalStatus: isLandlordApprovalStatus(ticket.landlordApprovalStatus) && ticket.landlordApprovalStatus === "auto_approved_under_limit"
        ? "auto_approved_under_limit"
        : "approved",
    });
    if (!result.ok) {
      const message =
        result.reason === "no_vendor"
          ? "No fundi matches this trade yet. Add one to the Vendors / Fundis directory first."
          : result.reason === "vendor_has_no_phone"
            ? "That fundi has no phone number on file — add one before dispatching."
            : "The ticket could not be dispatched.";
      return Response.json({ error: message, code: result.reason.toUpperCase() }, { status: 409, headers: NO_STORE });
    }

    const [row] = await db
      .select()
      .from(maintenanceRequests)
      .where(and(eq(maintenanceRequests.id, id), eq(maintenanceRequests.agencyId, actor.agencyId)))
      .limit(1);

    return Response.json(
      {
        ticket: row,
        vendor: result.vendor,
        approvalStatusLabel: landlordApprovalStatusLabel(result.approvalStatus),
        settlementLabel: repairSettlementModeLabel(result.settlementMode),
        message: `${result.reason === "reassigned" ? "Reassigned to" : "Dispatched to"} ${result.vendor?.name ?? "the fundi"}.`,
        note: sanitizeMultilineText(data.note, 600),
      },
      { headers: NO_STORE }
    );
  });
}
