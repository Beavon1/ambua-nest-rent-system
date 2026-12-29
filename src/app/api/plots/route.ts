import { NextRequest } from "next/server";
import { db } from "@/db";
import { agencies, plots, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import {
  forbiddenResponse,
  isPlotAccessibleByActor,
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { isFieldAgent, serializeRestrictedAgentIds, staffCan } from "@/lib/staff";
import { agencyUsers } from "@/db/schema";
import { stageApproval, stagedResponse } from "@/lib/approvals";
import { logAuditEntry } from "@/lib/whatsapp-receipt";
import { phoneForStorage } from "@/lib/phone";
import { commissionLabel, resolvePlotTerms } from "@/lib/plot-terms";
import { PLOT_TERMS_KEYS, plotTermsShape, windowError } from "@/lib/plot-terms-input";
import { sanitizeMultilineText } from "@/lib/sanitize";
import { isManagedBy } from "@/lib/property-management";
import { plotRoutingShape, plotRoutingValues } from "@/lib/plot-routing-input";
import { plotSplitRailsShape, splitRailsPatch } from "@/lib/split-rails-input";
import {
  normalizeRepairSettlementMode,
  normalizeRentCollectionMode,
  repairSettlementModeLabel,
  rentCollectionModeLabel,
} from "@/lib/repair-routing";

export const dynamic = "force-dynamic";

const createPlotSchema = z.object({
  agencyId: z.string().trim().optional(),
  name: z.string().trim().min(1, "Plot name is required").max(160),
  code: z.string().trim().max(40).optional().default(""),
  location: z.string().trim().max(200).optional().default(""),
  landlordName: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .default("Benedict Nyatangi"),
  landlordPhone: z.string().trim().max(40).optional().default(""),
  caretakerName: z.string().trim().max(160).optional().default(""),
  caretakerPhone: z.string().trim().max(40).optional().default(""),
  ...plotTermsShape,
  remitUtilities: z.boolean().optional(),
  /** KES per water unit; 0 = the rate is entered with each reading. */
  waterRatePerUnit: z.coerce.number().min(0).max(100_000).optional(),
  /** Flat monthly fee (garbage, security) added to each water bill. */
  serviceFeeAmount: z.coerce.number().min(0).max(100_000).optional(),
  serviceFeeLabel: z.string().trim().max(60).optional(),
  /** Water ENTRY mode default (0015): 'direct' | 'metered'. */
  waterBillingMode: z.enum(["direct", "metered"]).optional(),
  totalUnits: z.coerce.number().int().min(0).max(5000).optional().default(0),
  notes: z.string().trim().max(1000).optional().default(""),
  houseRules: z.string().trim().max(3000).optional().default(""),
  announcements: z.string().trim().max(2000).optional().default(""),
  restrictedAgentIds: z.array(z.string().trim()).optional(),
  /** Who manages the property: the agency (AGENT, default) or the owner (LANDLORD). */
  managedBy: z.enum(["AGENT", "LANDLORD"], { error: "Managed by must be Agent or Landlord." }).optional().default("AGENT"),
  /** Per-property repair routing (migration 0032). */
  ...plotRoutingShape,
  /** Per-property split payment rails (migration 0033). */
  ...plotSplitRailsShape,
});

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    // `?managedBy=AGENT|LANDLORD` narrows the list. Unknown values are a 400.
    const managedByParam = (request.nextUrl.searchParams.get("managedBy") ?? "").trim().toUpperCase();
    if (managedByParam && !isManagedBy(managedByParam)) {
      return Response.json({ error: "managedBy must be AGENT or LANDLORD.", code: "MANAGED_BY_INVALID" }, { status: 400 });
    }

    const rows = await withDatabaseReady(async () => {
      const agencyPlots = await db
        .select()
        .from(plots)
        .where(eq(plots.agencyId, actor.agencyId))
        .orderBy(asc(plots.name));

      // Tenants only ever see the plot they actually rent (plot rows carry
      // landlord/caretaker contact details, so the whole agency list must not
      // be exposed to a tenant session).
      if (actor.role === "tenant") {
        if (!actor.tenantId) return [];
        const myRows = await db
          .select({ plotId: tenants.plotId })
          .from(tenants)
          .where(and(eq(tenants.id, actor.tenantId), eq(tenants.agencyId, actor.agencyId)))
          .limit(1);
        const myPlotId = myRows[0]?.plotId ?? "";
        if (!myPlotId) return [];
        return agencyPlots.filter((p) => p.id === myPlotId);
      }

      return agencyPlots
        .filter((p) => isPlotAccessibleByActor(actor, p))
        .filter((p) => !managedByParam || p.managedBy === managedByParam);
    });
    return Response.json({ plots: rows });
  } catch (error) {
    console.error("[GET /api/plots] Error:", error);
    return Response.json({ error: "Failed to list plots" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );

    const denied = requireRoles(
      actor,
      ["admin"],
      "create rental plots (Landlords and Caretakers cannot create or edit plots)"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = createPlotSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid plot payload" },
        { status: 400 }
      );
    }

    const badWindow = windowError(parsed.data.settlementStartDay, parsed.data.settlementEndDay);
    if (badWindow) return Response.json({ error: badWindow }, { status: 400 });
    const [agency] = await db
      .select()
      .from(agencies)
      .where(eq(agencies.id, actor.agencyId))
      .limit(1);

    /** Maker-Checker: a field agent's new plot waits for the CEO. */
    if (isFieldAgent(actor)) {
      const staged = await stageApproval({
        actor,
        kind: "plot",
        source: "/api/plots",
        payload: { ...parsed.data },
        summary: `New plot "${parsed.data.name}" — Landlord ${parsed.data.landlordName}, ${parsed.data.totalUnits} unit(s), ${commissionLabel(resolvePlotTerms(parsed.data, agency))} commission.`,
      });
      return stagedResponse(staged);
    }

    // Only the CEO may scope a brand-new plot to specific field agents; the
    // ids must belong to this agency or they are silently dropped.
    let restrictedAgentIds = "";
    if (parsed.data.restrictedAgentIds?.length && staffCan(actor, "manage_team")) {
      const known = await withDatabaseReady(() =>
        db
          .select({ id: agencyUsers.id })
          .from(agencyUsers)
          .where(eq(agencyUsers.agencyId, actor.agencyId))
      );
      const allowed = new Set(known.map((row) => row.id));
      restrictedAgentIds = serializeRestrictedAgentIds(
        parsed.data.restrictedAgentIds.filter((id) => allowed.has(id))
      );
    }

    // A new property starts empty, so there is nothing to compare against: only
    // an *explicit* money-routing choice needs the CEO's commission permission.
    const explicitMoneyRouting =
      Boolean(normalizeRentCollectionMode(parsed.data.rentCollectionMode)) ||
      Boolean(normalizeRepairSettlementMode(parsed.data.repairSettlementMode)) ||
      Number(parsed.data.autoApproveRepairLimitKes ?? 0) > 0;
    if (explicitMoneyRouting && !staffCan(actor, "edit_commission")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner (CEO) can set a plot's rent flow, service-provider payment mode or auto-approve limit."
      );
    }

    const routing = await plotRoutingValues(parsed.data, actor.agencyId);
    if (!routing.ok) {
      return Response.json({ error: routing.error, code: "INVALID_VENDOR" }, { status: 400 });
    }

    // Split payment rails (0033): only an explicit rail choice needs the CEO's
    // paybill permission — like the workspace Paybill it is money routing.
    const splitRails = splitRailsPatch(parsed.data);
    if (
      Object.values(splitRails).some((value) => value) &&
      !staffCan(actor, "edit_paybill")
    ) {
      return forbiddenResponse(
        "Forbidden: only the agency owner (CEO) can set the rent or penalty payment rail of a property."
      );
    }

    const created = await withDatabaseReady(async () => {
      const id = `plot-${crypto.randomUUID().slice(0, 12)}`;
      const now = new Date();
      const [row] = await db
        .insert(plots)
        .values({
          id,
          agencyId: actor.agencyId,
          name: parsed.data.name,
          code:
            parsed.data.code ||
            parsed.data.name
              .replace(/[^a-zA-Z0-9]/g, "")
              .slice(0, 6)
              .toUpperCase(),
          location: parsed.data.location,
          landlordName: parsed.data.landlordName,
          landlordPhone: phoneForStorage(parsed.data.landlordPhone),
          caretakerName: parsed.data.caretakerName,
          caretakerPhone: phoneForStorage(parsed.data.caretakerPhone),
          ...Object.fromEntries(PLOT_TERMS_KEYS.map((key) => [key, parsed.data[key]])),
          ...routing.values,
          ...splitRails,
          remitUtilities: parsed.data.remitUtilities,
          waterRatePerUnit: parsed.data.waterRatePerUnit,
          serviceFeeAmount: parsed.data.serviceFeeAmount,
          serviceFeeLabel: parsed.data.serviceFeeLabel,
          waterBillingMode: parsed.data.waterBillingMode ?? "direct",
          totalUnits: parsed.data.totalUnits,
          notes: parsed.data.notes,
          houseRules: sanitizeMultilineText(parsed.data.houseRules, 3000),
          announcements: sanitizeMultilineText(parsed.data.announcements, 2000),
          restrictedAgentIds,
          managedBy: parsed.data.managedBy,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await logAuditEntry({
        agencyId: actor.agencyId,
        actorRole: "admin",
        actorName: actor.actorName || "Agency Admin",
        action: "plot_created",
        entityType: "plot",
        entityId: row.id,
        summary: `Created plot "${row.name}" under Landlord ${row.landlordName} (${commissionLabel(resolvePlotTerms(row, agency))} commission${row.caretakerName ? `, Caretaker: ${row.caretakerName}` : ", No Caretaker"}). Rent flow: ${rentCollectionModeLabel(row.rentCollectionMode ?? row.collectionMode)}. Repair settlement: ${repairSettlementModeLabel(row.repairSettlementMode)}.`,
      });

      return row;
    });

    return Response.json({ plot: created }, { status: 201 });
  } catch (error) {
    console.error("[POST /api/plots] Error:", error);
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to create plot",
      },
      { status: 500 }
    );
  }
}
