import { NextRequest } from "next/server";
import { db } from "@/db";
import { moveOutSettlements, plots, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { logAuditEntry } from "@/lib/whatsapp-receipt";
import { writeAuditLog } from "@/lib/audit";
import { phoneForStorage } from "@/lib/phone";
import {
  assertPlotScope,
  forbiddenResponse,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { appBaseUrl } from "@/lib/app-url";
import {
  canHavePortalLink,
  issueAndDeliverTenantLink,
  revokeTenantLinks,
} from "@/lib/portal-link-delivery";
import { requireLedgerAdmin } from "@/lib/payment-route-guard";
import { isLiveUnitStatus, unitKey } from "@/lib/unit-key";
import {
  UnitConflictError,
  assertUnitFree,
  cleanupUnit,
  isUnitIndexViolation,
  lockPlotUnits,
  unitConflictResponse,
} from "@/lib/unit-registry";
import { loadUnitInScope } from "@/lib/unit-route-guard";
import { isFieldAgent } from "@/lib/staff";
import { stageApproval, stagedResponse } from "@/lib/approvals";
import { formatKES } from "@/lib/format";

export const dynamic = "force-dynamic";

const updateTenantSchema = z.object({
  plotId: z.string().trim().min(1).optional(),
  unitNumber: z.string().trim().min(1).max(40).optional(),
  fullName: z.string().trim().min(1).max(160).optional(),
  phone: z.string().trim().max(40).optional(),
  idNumber: z.string().trim().max(40).optional(),
  monthlyRent: z.coerce.number().min(0).optional(),
  depositAmount: z.coerce.number().min(0).optional(),
  arrearsBroughtForward: z.coerce.number().optional(),
  status: z.enum(["active", "notice", "vacated", "vacant"]).optional(),
  lockoutActive: z.boolean().optional(),
  lockoutPenaltyDue: z.coerce.number().min(0).optional(),
  agreementFeePaid: z.boolean().optional(),
  paymentPlanActive: z.boolean().optional(),
  paymentPlanNote: z.string().trim().max(300).optional(),
  moveInDate: z.string().trim().max(30).optional(),
  notes: z.string().trim().max(1000).optional(),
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
      ["admin", "caretaker"],
      "update tenant operational status"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = updateTenantSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid tenant update" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [before] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, id))
        .limit(1);
      if (!before) return { error: "Tenant not found", status: 404 as const };

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, before.plotId))
        .limit(1);
      if (!plot) return { error: "Plot not found", status: 404 as const };

      const scopeErr = assertPlotScope(
        actor,
        plot,
        "update unit status in this plot"
      );
      if (scopeErr) return { response: scopeErr };

      // Caretakers are strictly limited to operational status & notes (no financial/rent/plot edits)
      if (actor.role === "caretaker") {
        if (
          parsed.data.plotId !== undefined ||
          parsed.data.monthlyRent !== undefined ||
          parsed.data.depositAmount !== undefined ||
          parsed.data.arrearsBroughtForward !== undefined ||
          parsed.data.lockoutPenaltyDue !== undefined ||
          parsed.data.paymentPlanActive !== undefined ||
          parsed.data.paymentPlanNote !== undefined ||
          parsed.data.agreementFeePaid !== undefined
        ) {
          return {
            response: forbiddenResponse(
              "Forbidden: Caretakers can only update operational status and notes on assigned plots (no financial or plot edits)."
            ),
          };
        }
      }

      const patch =
        actor.role === "caretaker"
          ? {
              ...(parsed.data.status !== undefined
                ? { status: parsed.data.status }
                : {}),
              ...(parsed.data.notes !== undefined
                ? { notes: parsed.data.notes }
                : {}),
            }
          : { ...parsed.data };

      if (
        actor.role === "admin" &&
        patch.lockoutActive === true &&
        patch.lockoutPenaltyDue === undefined
      ) {
        patch.lockoutPenaltyDue = before.lockoutPenaltyDue || 1000;
      }
      if (
        actor.role === "admin" &&
        patch.lockoutActive === false &&
        patch.lockoutPenaltyDue === undefined
      ) {
        patch.lockoutPenaltyDue = 0;
      }

      /**
       * Maker-Checker: a field agent's rent / deposit / arrears adjustment (or
       * any tenant edit) waits for the CEO. Balances stay untouched until then.
       */
      if (isFieldAgent(actor)) {
        const moneyBits: string[] = [];
        if (parsed.data.monthlyRent !== undefined) {
          moneyBits.push(
            `rent ${formatKES(Number(before.monthlyRent) || 0)} → ${formatKES(Number(parsed.data.monthlyRent) || 0)}`
          );
        }
        if (parsed.data.depositAmount !== undefined) {
          moneyBits.push(
            `deposit ${formatKES(Number(before.depositAmount) || 0)} → ${formatKES(Number(parsed.data.depositAmount) || 0)}`
          );
        }
        if (parsed.data.arrearsBroughtForward !== undefined) {
          moneyBits.push(
            `arrears ${formatKES(Number(before.arrearsBroughtForward) || 0)} → ${formatKES(Number(parsed.data.arrearsBroughtForward) || 0)}`
          );
        }
        const otherBits = Object.keys(parsed.data).filter(
          (key) =>
            !["monthlyRent", "depositAmount", "arrearsBroughtForward"].includes(key)
        );
        const summary = moneyBits.length
          ? `Adjustment for ${before.fullName} (${plot.name} Unit ${before.unitNumber}): ${moneyBits.join("; ")}.`
          : `Tenant edit for ${before.fullName} (${plot.name} Unit ${before.unitNumber}): ${otherBits.join(", ") || "no changes"}.`;

        const staged = await stageApproval({
          actor,
          kind: "adjustment",
          source: "/api/tenants",
          payload: { ...parsed.data },
          summary,
          targetId: before.id,
          plotId: plot.id,
          tenantId: before.id,
        });
        return { staged };
      }

      // Canonical Kenyan phone storage (2547… / 2541…).
      const normalizedPatch: Record<string, unknown> = { ...patch };
      if (typeof normalizedPatch.phone === "string") {
        normalizedPatch.phone = phoneForStorage(normalizedPatch.phone);
      }

      if (parsed.data.paymentPlanActive !== undefined && actor.role === "admin") {
        normalizedPatch.paymentPlanSetBy = actor.actorName;
        normalizedPatch.paymentPlanSetAt = new Date().toISOString();
      }

      // An open move-out hands the unit back itself, once both parties signed.
      if (parsed.data.status === "vacated" || parsed.data.status === "vacant") {
        const [open] = await db
          .select({ id: moveOutSettlements.id })
          .from(moveOutSettlements)
          .where(and(eq(moveOutSettlements.tenantId, id), eq(moveOutSettlements.status, "open")))
          .limit(1);
        if (open) {
          return {
            error: "A move-out is open for this tenant. Complete or cancel it under Move-Outs first.",
            status: 409 as const,
          };
        }
      }

      const next = { ...before, ...patch };
      const identityChanged =
        next.plotId !== before.plotId ||
        unitKey(next.unitNumber) !== unitKey(before.unitNumber) ||
        !isLiveUnitStatus(before.status);
      if (next.plotId !== before.plotId) {
        const [nextPlot] = await db
          .select()
          .from(plots)
          .where(eq(plots.id, next.plotId))
          .limit(1);
        if (!nextPlot) return { error: "Plot not found", status: 404 as const };
        const targetErr = assertPlotScope(actor, nextPlot, "move a tenant to this plot");
        if (targetErr) return { response: targetErr };
      }
      const [row] = await db.transaction(async (tx) => {
        if (identityChanged && isLiveUnitStatus(next.status)) {
          await lockPlotUnits(tx, next.plotId);
          await assertUnitFree(tx, {
            plotId: next.plotId,
            unitNumber: next.unitNumber,
            excludeId: id,
          });
        }
        return tx
          .update(tenants)
          .set({ ...normalizedPatch, updatedAt: new Date() })
          .where(eq(tenants.id, id))
          .returning();
      });
      // A vacant unit was filled through Edit: the old occupant's link must not
      // open the new occupant's account.
      const movedIn =
        Boolean(row) &&
        !canHavePortalLink(before.status) &&
        canHavePortalLink(row.status);
      if (movedIn && row.fullName !== before.fullName) {
        await revokeTenantLinks(plot.agencyId, row.id);
      }

      // Status transitions (active → notice/vacated, etc.) are money-relevant:
      // they change what the tenant is expected to pay next period.
      if (row && parsed.data.status !== undefined && row.status !== before.status) {
        await writeAuditLog({
          agencyId: plot.agencyId,
          actor,
          action: "tenant_status_changed",
          entityType: "tenant",
          entityId: row.id,
          summary: `${row.fullName} (${plot.name} Unit ${row.unitNumber}) status changed from "${before.status}" to "${row.status}".`,
          before: { status: before.status },
          after: { status: row.status },
          metadata: { plotId: plot.id, unitNumber: row.unitNumber },
        });
      }

      if (row && parsed.data.phone !== undefined && row.phone !== before.phone) {
        await writeAuditLog({
          agencyId: plot.agencyId,
          actor,
          action: "tenant_phone_changed",
          entityType: "tenant",
          entityId: row.id,
          summary: `Phone for ${row.fullName} (${plot.name} Unit ${row.unitNumber}) changed from "${before.phone || "none"}" to "${row.phone || "none"}".`,
          before: { phone: before.phone },
          after: { phone: row.phone },
        });
      }

      if (
        row &&
        actor.role === "admin" &&
        parsed.data.lockoutActive !== undefined &&
        parsed.data.lockoutActive !== before.lockoutActive
      ) {
        await logAuditEntry({
          agencyId: plot.agencyId,
          actorRole: "admin",
          actorName: actor.actorName || "Agency Admin",
          action: row.lockoutActive ? "unit_lockout_applied" : "unit_unlocked",
          entityType: "tenant",
          entityId: row.id,
          summary: row.lockoutActive
            ? `Lockout applied on ${plot.name} Unit ${row.unitNumber} (${row.fullName}) — KES ${row.lockoutPenaltyDue || 1000} lockout/unlock penalty added to balance.`
            : `Unit unlocked for ${plot.name} Unit ${row.unitNumber} (${row.fullName}) — lockout penalty cleared.`,
        });
      }

      if (
        row &&
        parsed.data.paymentPlanActive !== undefined &&
        row.paymentPlanActive !== before.paymentPlanActive
      ) {
        await writeAuditLog({
          agencyId: plot.agencyId,
          actor,
          action: row.paymentPlanActive ? "payment_plan.started" : "payment_plan.ended",
          entityType: "tenant",
          entityId: row.id,
          summary: `${row.paymentPlanActive ? "Payment plan set for" : "Payment plan ended for"} ${row.fullName} (${plot.name} Unit ${row.unitNumber})${row.paymentPlanNote ? `: ${row.paymentPlanNote}` : ""}.`,
          before: { paymentPlanActive: before.paymentPlanActive },
          after: { paymentPlanActive: row.paymentPlanActive, note: row.paymentPlanNote },
        });
      }

      const newOccupant = movedIn && row.status === "active" && row.fullName !== before.fullName;
      return { tenant: row, newOccupant, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    if ("staged" in result && result.staged) {
      return stagedResponse(result.staged);
    }

    const portalLink =
      result.newOccupant && result.tenant
        ? await issueAndDeliverTenantLink({
            tenant: { ...result.tenant, agencyId: actor.agencyId },
            baseUrl: appBaseUrl(request),
            actor,
          })
        : null;
    return Response.json({ tenant: result.tenant, portalLink });
  } catch (error) {
    if (error instanceof UnitConflictError) return unitConflictResponse(error);
    if (isUnitIndexViolation(error)) {
      return unitConflictResponse(
        new UnitConflictError("That unit already exists on this plot.", null)
      );
    }
    console.error("[PATCH /api/tenants/[id]] Error:", error);
    return Response.json(
      { error: "Failed to update tenant" },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/tenants/[id] — remove a tenant or unit record that carries
 * no live payments. Records with money on them go through `/cleanup`, which makes
 * the admin reassign or void each entry first.
 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withDatabaseReady(async () => {
      const actor = await resolveActorContext(request);
      const denied = await requireLedgerAdmin(actor, "delete tenants or units");
      if (denied) return denied;
      const scope = await loadUnitInScope(actor, id, "delete tenants in this plot");
      if ("response" in scope) return scope.response;

      const result = await cleanupUnit({
        agencyId: actor.agencyId,
        unitId: id,
        resolutions: [],
        reason: "Deleted from the tenants list",
        actor,
        allowOccupied: true,
      });
      if (!result.ok) {
        return Response.json(
          { error: result.error, code: result.code, payments: result.payments ?? [] },
          { status: result.status }
        );
      }
      return Response.json({ deleted: true, id: result.deletedId });
    });
  } catch (error) {
    console.error("[DELETE /api/tenants/[id]] Error:", error);
    return Response.json({ error: "Failed to delete tenant" }, { status: 500 });
  }
}
