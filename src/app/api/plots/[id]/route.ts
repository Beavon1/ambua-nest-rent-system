import { NextRequest } from "next/server";
import { db } from "@/db";
import { agencies, agencyUsers, plots } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  assertSameAgency,
  forbiddenResponse,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { serializeRestrictedAgentIds, staffCan } from "@/lib/staff";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { logAuditEntry } from "@/lib/whatsapp-receipt";
import { writeAuditLog } from "@/lib/audit";
import { phoneForStorage } from "@/lib/phone";
import { commissionLabel, resolvePlotTerms } from "@/lib/plot-terms";
import { PLOT_TERMS_KEYS, plotTermsShape, windowError } from "@/lib/plot-terms-input";
import { sanitizeMultilineText } from "@/lib/sanitize";
import { normalizePaybillValue } from "@/lib/water-billing";
import { plotRoutingShape, plotRoutingValues } from "@/lib/plot-routing-input";
import { plotSplitRailsShape, splitRailsPatch } from "@/lib/split-rails-input";
import { normalizeRentCollectionMode } from "@/lib/repair-routing";

export const dynamic = "force-dynamic";

const updatePlotSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  code: z.string().trim().max(40).optional(),
  location: z.string().trim().max(200).optional(),
  landlordName: z.string().trim().min(1).max(160).optional(),
  landlordPhone: z.string().trim().max(40).optional(),
  caretakerName: z.string().trim().max(160).optional(),
  caretakerPhone: z.string().trim().max(40).optional(),
  ...plotTermsShape,
  remitUtilities: z.boolean().optional(),
  /** KES per water unit; 0 = the rate is entered with each reading. */
  waterRatePerUnit: z.coerce.number().min(0).max(100_000).optional(),
  /** Flat monthly fee (garbage, security) added to each water bill. */
  serviceFeeAmount: z.coerce.number().min(0).max(100_000).optional(),
  serviceFeeLabel: z.string().trim().max(60).optional(),
  /** Water ENTRY mode default (0015): 'direct' | 'metered'. */
  waterBillingMode: z.enum(["direct", "metered"]).optional(),
  totalUnits: z.coerce.number().int().min(0).max(5000).optional(),
  notes: z.string().trim().max(1000).optional(),
  /** Tenant-facing house rules shown in the Tenant Portal lease summary. */
  houseRules: z.string().trim().max(3000).optional(),
  /** Latest plot-wide announcement shown to tenants of this plot. */
  announcements: z.string().trim().max(2000).optional(),
  /** Water Paybill business number for this property ("properties" = plots). */
  waterPaybillBusinessNo: z.string().trim().max(50).optional(),
  /** Default water account number for the property; tenants may override. */
  waterPaybillAccountNo: z.string().trim().max(100).optional(),
  /**
   * Optional per-plot field-agent restriction (CEO only). An empty array means
   * office-wide visibility — every field agent in the agency may cover it.
   */
  restrictedAgentIds: z.array(z.string().trim().max(120)).max(200).optional(),
  /** Who manages the property: the agency (AGENT) or the owner (LANDLORD). Omitted = unchanged. */
  managedBy: z.enum(["AGENT", "LANDLORD"], { error: "Managed by must be Agent or Landlord." }).optional(),
  /** Per-property repair routing (migration 0032). */
  ...plotRoutingShape,
  /** Per-property split payment rails (migration 0033). */
  ...plotSplitRailsShape,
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
      "edit plots or commission rates (Landlords and Caretakers have read-only plot access)"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = updatePlotSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid plot update" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, id))
        .limit(1);
      if (!existing) return { status: 404 as const, error: "Plot not found" };

      const agencyErr = assertSameAgency(actor, existing.agencyId, "plot");
      if (agencyErr) return { response: agencyErr };

      // `restrictedAgentIds` is stored as JSON text, so it is split off the
      // patch and serialised explicitly below.
      const {
        restrictedAgentIds,
        rentCollectionMode: _routingRentMode,
        repairSettlementMode: _routingSettlementMode,
        autoApproveRepairLimitKes: _routingLimit,
        defaultVendorId: _routingVendor,
        autoDispatchAssignedVendor: _routingAutoDispatch,
        ...plotPatch
      } = parsed.data;
      // Repair-routing keys are normalised by `plotRoutingValues` (vendor
      // ownership, legacy collection_mode mirror), never written raw.
      void _routingRentMode;
      void _routingSettlementMode;
      void _routingLimit;
      void _routingVendor;
      void _routingAutoDispatch;

      const routing = await plotRoutingValues(parsed.data, existing.agencyId);
      if (!routing.ok) {
        return { status: 400 as const, error: routing.error };
      }

      // Split payment rails (0033). Empty string = inherit the workspace rail,
      // which is a change only the CEO may make on a live property.
      const splitRails = splitRailsPatch(parsed.data);
      const railsChanged = Object.entries(splitRails).some(
        ([key, value]) => value !== ((existing as Record<string, unknown>)[key] ?? "")
      );
      if (railsChanged && !staffCan(actor, "edit_paybill")) {
        return {
          response: forbiddenResponse(
            "Forbidden: only the agency owner (CEO) can change a property's rent or penalty payment rail."
          ),
        };
      }
      // The money-bearing routing settings follow the commission permission:
      // only the CEO changes who pays the fundi. The default fundi and the
      // auto-dispatch toggle are day-to-day settings. Comparisons are made
      // against the stored row so a non-owner re-saving the form (which always
      // echoes the current values) is never blocked.
      const sameNumber = (a: unknown, b: unknown) => Number(a ?? 0) === Number(b ?? 0);
      const sameMode = (a: unknown, b: unknown) => (a ?? "") === (b ?? "");
      const moneyRoutingTouched =
        (routing.values.rentCollectionMode !== undefined &&
          !sameMode(routing.values.rentCollectionMode, existing.rentCollectionMode)) ||
        (routing.values.collectionMode !== undefined &&
          !sameMode(routing.values.collectionMode, existing.collectionMode)) ||
        (routing.values.repairSettlementMode !== undefined &&
          !sameMode(routing.values.repairSettlementMode, existing.repairSettlementMode)) ||
        (routing.values.autoApproveRepairLimitKes !== undefined &&
          !sameNumber(routing.values.autoApproveRepairLimitKes, existing.autoApproveRepairLimitKes));
      if (moneyRoutingTouched && !staffCan(actor, "edit_commission")) {
        return {
          response: forbiddenResponse(
            "Forbidden: only the agency owner (CEO) can change a plot's rent flow, service-provider payment mode or auto-approve limit."
          ),
        };
      }

      // Only the CEO may restrict a plot to specific field agents.
      if (restrictedAgentIds !== undefined) {
        if (!staffCan(actor, "manage_team")) {
          return {
            response: forbiddenResponse(
              "Forbidden: only the agency owner (CEO) can restrict a plot to specific field agents."
            ),
          };
        }
        const requested = Array.from(
          new Set(restrictedAgentIds.map((value) => value.trim()).filter(Boolean))
        );
        if (requested.length) {
          const staffRows = await db
            .select({ id: agencyUsers.id })
            .from(agencyUsers)
            .where(
              and(eq(agencyUsers.agencyId, existing.agencyId), inArray(agencyUsers.id, requested))
            );
          const valid = new Set(staffRows.map((row) => row.id));
          const unknown = requested.filter((id) => !valid.has(id));
          if (unknown.length) {
            return {
              response: forbiddenResponse(
                `Forbidden: ${unknown.length} agent id(s) do not belong to this agency.`
              ),
            };
          }
        }
      }

      const badWindow = windowError(
        plotPatch.settlementStartDay ?? existing.settlementStartDay,
        plotPatch.settlementEndDay ?? existing.settlementEndDay
      );
      if (badWindow) return { status: 400 as const, error: badWindow };
      // The agency defaults are the CEO's, so exceptions to them are too.
      const termsChanged = PLOT_TERMS_KEYS.some(
        (key) => plotPatch[key] !== undefined && plotPatch[key] !== existing[key]
      );
      if (termsChanged && !staffCan(actor, "edit_commission")) {
        return {
          response: forbiddenResponse(
            "Forbidden: only the agency owner (CEO) can change a plot's commission, due dates, collection mode or landlord account."
          ),
        };
      }
      const [agency] = await db
        .select()
        .from(agencies)
        .where(eq(agencies.id, existing.agencyId))
        .limit(1);

      const [row] = await db
        .update(plots)
        .set({
          ...plotPatch,
          ...routing.values,
          ...splitRails,
          ...(restrictedAgentIds !== undefined
            ? { restrictedAgentIds: serializeRestrictedAgentIds(restrictedAgentIds) }
            : {}),
          // Numbers are stored canonically (2547… / 2541…) so M-Pesa matching
          // and wa.me links work regardless of how they were typed.
          ...(parsed.data.landlordPhone !== undefined
            ? { landlordPhone: phoneForStorage(parsed.data.landlordPhone) }
            : {}),
          ...(parsed.data.caretakerPhone !== undefined
            ? { caretakerPhone: phoneForStorage(parsed.data.caretakerPhone) }
            : {}),
          ...(parsed.data.houseRules !== undefined
            ? { houseRules: sanitizeMultilineText(parsed.data.houseRules, 3000) }
            : {}),
          ...(parsed.data.announcements !== undefined
            ? { announcements: sanitizeMultilineText(parsed.data.announcements, 2000) }
            : {}),
          ...(parsed.data.waterPaybillBusinessNo !== undefined
            ? {
                waterPaybillBusinessNo: normalizePaybillValue(
                  parsed.data.waterPaybillBusinessNo,
                  50
                ),
              }
            : {}),
          ...(parsed.data.waterPaybillAccountNo !== undefined
            ? {
                waterPaybillAccountNo: normalizePaybillValue(
                  parsed.data.waterPaybillAccountNo,
                  100
                ),
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(plots.id, id))
        .returning();

      const before = resolvePlotTerms(existing, agency);
      const after = resolvePlotTerms(row, agency);
      const commissionChanged = commissionLabel(before) !== commissionLabel(after);
      const caretakerChanged =
        (existing.caretakerName || "") !== (row.caretakerName || "");
      const waterPaybillChanged =
        (existing.waterPaybillBusinessNo || "") !==
          (row.waterPaybillBusinessNo || "") ||
        (existing.waterPaybillAccountNo || "") !==
          (row.waterPaybillAccountNo || "");
      const nameChanged = (existing.name || "") !== (row.name || "");
      const touchedOnlyWaterPaybill =
        waterPaybillChanged && !termsChanged && !caretakerChanged && !nameChanged;

      await writeAuditLog({
        agencyId: existing.agencyId,
        actor,
        action: commissionChanged
          ? "plot_commission_changed"
          : touchedOnlyWaterPaybill
          ? "plot_water_paybill_updated"
          : "plot_updated",
        entityType: "plot",
        entityId: row.id,
        summary: commissionChanged
          ? `Commission on "${row.name}" changed from ${commissionLabel(before)} to ${commissionLabel(after)} (landlord ${row.landlordName}).`
          : touchedOnlyWaterPaybill
          ? `Water Paybill on "${row.name}" set to business ${row.waterPaybillBusinessNo || "—"} / account ${row.waterPaybillAccountNo || "—"}.`
          : `Updated plot "${row.name}" (Landlord: ${row.landlordName}, Caretaker: ${row.caretakerName || "None"}, Commission: ${commissionLabel(after)}).`,
        before: {
          ...before,
          caretakerName: existing.caretakerName,
          landlordPhone: existing.landlordPhone,
          caretakerPhone: existing.caretakerPhone,
          waterPaybillBusinessNo: existing.waterPaybillBusinessNo,
          waterPaybillAccountNo: existing.waterPaybillAccountNo,
        },
        after: {
          ...after,
          caretakerName: row.caretakerName,
          landlordPhone: row.landlordPhone,
          caretakerPhone: row.caretakerPhone,
          waterPaybillBusinessNo: row.waterPaybillBusinessNo,
          waterPaybillAccountNo: row.waterPaybillAccountNo,
        },
        metadata: { commissionChanged, caretakerChanged, waterPaybillChanged },
      });

      return { plot: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ plot: result.plot });
  } catch (error) {
    console.error("[PATCH /api/plots/[id]] Error:", error);
    return Response.json({ error: "Failed to update plot" }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const actor = await withDatabaseReady(() => resolveActorContext(request));

    const denied = requireRoles(
      actor,
      ["admin"],
      "delete plots (Landlords and Caretakers cannot delete plots)"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, id))
        .limit(1);
      if (!existing) return { status: 404 as const, error: "Plot not found" };

      const agencyErr = assertSameAgency(actor, existing.agencyId, "plot");
      if (agencyErr) return { response: agencyErr };

      const [row] = await db.delete(plots).where(eq(plots.id, id)).returning();
      return { deleted: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ deleted: true, id: result.deleted.id });
  } catch (error) {
    console.error("[DELETE /api/plots/[id]] Error:", error);
    return Response.json({ error: "Failed to delete plot" }, { status: 500 });
  }
}
