import { NextRequest } from "next/server";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { withVendorDispatchDatabaseReady } from "@/db/bootstrap";
import { agencies, maintenanceRequests, plots, tenants, vendors } from "@/db/schema";
import { requireActorScope, resolveActorContext } from "@/lib/rbac";
import { decodeMeta, repairCategoryLabel, REPAIR_CATEGORIES } from "@/lib/submission-meta";
import { repairPhotoLinksAvailable, repairPhotoUrl } from "@/lib/repair-photo-links";
import { repairAppBaseUrl } from "@/lib/vendor-dispatch";
import {
  effectiveRepairRules,
  landlordApprovalStatusLabel,
  repairSettlementModeLabel,
  repairSettlementModeShortLabel,
  rentCollectionModeLabel,
  vendorTradeForRepairCategory,
  vendorTradeLabel,
} from "@/lib/repair-routing";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * GET /api/maintenance — the repair tickets console.
 *
 * One row per ticket with everything the 1-click dispatch screen needs: the
 * reporter, the unit and tenant contact, the service provider, both money
 * figures, the snapshotted settlement mode and the property's *effective* rules
 * (property override → workspace default).
 *
 * Query: `?status=open|in_progress|resolved`, `?plotId=`, `?approval=pending`,
 * `?vendorId=`, `?limit=` (max 200).
 */
export async function GET(request: NextRequest) {
  return withVendorDispatchDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const query = request.nextUrl.searchParams;
    const status = (query.get("status") ?? "").trim();
    const plotFilter = (query.get("plotId") ?? "").trim();
    const approvalFilter = (query.get("approval") ?? "").trim();
    const vendorFilter = (query.get("vendorId") ?? "").trim();
    const limit = Math.min(Math.max(Number(query.get("limit")) || 60, 1), 200);

    const [agency] = await db
      .select()
      .from(agencies)
      .where(eq(agencies.id, actor.agencyId))
      .limit(1);

    const plotRows = await db
      .select()
      .from(plots)
      .where(eq(plots.agencyId, actor.agencyId));
    const plotById = new Map(plotRows.map((plot) => [plot.id, plot]));

    const conditions = [eq(maintenanceRequests.agencyId, actor.agencyId)];
    if (status) conditions.push(eq(maintenanceRequests.status, status));
    if (plotFilter) conditions.push(eq(maintenanceRequests.plotId, plotFilter));
    if (approvalFilter) conditions.push(eq(maintenanceRequests.landlordApprovalStatus, approvalFilter));
    if (vendorFilter) conditions.push(eq(maintenanceRequests.vendorId, vendorFilter));

    const ticketRows = await db
      .select()
      .from(maintenanceRequests)
      .where(and(...conditions))
      .orderBy(desc(maintenanceRequests.createdAt))
      .limit(limit);

    const tenantIds = Array.from(new Set(ticketRows.map((row) => row.tenantId).filter(Boolean)));
    const tenantRows = tenantIds.length
      ? await db
          .select({ id: tenants.id, phone: tenants.phone, fullName: tenants.fullName, unitNumber: tenants.unitNumber })
          .from(tenants)
          .where(and(eq(tenants.agencyId, actor.agencyId), inArray(tenants.id, tenantIds)))
      : [];
    const tenantById = new Map(tenantRows.map((row) => [row.id, row]));

    const vendorRows = await db
      .select()
      .from(vendors)
      .where(eq(vendors.workspaceId, actor.agencyId));
    const vendorById = new Map(vendorRows.map((row) => [row.id, row]));

    const baseUrl = repairAppBaseUrl();
    const signedPhotos = repairPhotoLinksAvailable();

    const tickets = ticketRows.map((row) => {
      const { text, meta } = decodeMeta(row.description);
      const plot = plotById.get(row.plotId);
      const rules = effectiveRepairRules(plot, agency);
      const vendor = row.vendorId ? vendorById.get(row.vendorId) : undefined;
      const tenant = row.tenantId ? tenantById.get(row.tenantId) : undefined;
      return {
        id: row.id,
        title: row.title,
        description: text,
        priority: row.priority,
        status: row.status,
        plotId: row.plotId,
        plotName: plot?.name ?? "Unknown property",
        plotArea: plot?.location ?? "",
        landlordName: plot?.landlordName ?? "",
        landlordPhone: plot?.landlordPhone ?? "",
        unitNumber: row.unitNumber || tenant?.unitNumber || "",
        tenantId: row.tenantId,
        tenantName: tenant?.fullName ?? "",
        tenantPhone: tenant?.phone ?? "",
        reportedByName: row.reportedByName,
        category: meta?.category ?? "other",
        categoryLabel: repairCategoryLabel(meta?.category ?? "other"),
        photos: (meta?.photos ?? []).map((photo) => photo.id),
        /** Signed, expiring capability URLs for the console thumbnails. */
        photoUrls: signedPhotos
          ? (meta?.photos ?? [])
              .slice(0, 3)
              .map((photo) => repairPhotoUrl(row.id, photo.id, { baseUrl }))
              .filter(Boolean)
          : [],
        photoCount: meta?.photos?.length ?? 0,
        createdAt: row.createdAt.toISOString(),
        resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : "",
        vendorId: row.vendorId ?? "",
        vendor: vendor
          ? { id: vendor.id, name: vendor.name, trade: vendor.trade, phone: vendor.phone, tradeLabel: vendorTradeLabel(vendor.trade) }
          : null,
        estimatedCostKes: row.estimatedCostKes === null ? null : Number(row.estimatedCostKes),
        actualCostKes: row.actualCostKes === null ? null : Number(row.actualCostKes),
        landlordApprovalStatus: row.landlordApprovalStatus || "pending",
        landlordApprovalLabel: landlordApprovalStatusLabel(row.landlordApprovalStatus),
        settlementMode: row.settlementMode || rules.repairSettlementMode,
        settlementLabel: repairSettlementModeLabel(row.settlementMode || rules.repairSettlementMode),
        settlementShortLabel: repairSettlementModeShortLabel(row.settlementMode || rules.repairSettlementMode),
        agentNotifiedAt: row.agentNotifiedAt ? row.agentNotifiedAt.toISOString() : "",
        landlordNotifiedAt: row.landlordNotifiedAt ? row.landlordNotifiedAt.toISOString() : "",
        vendorDispatchedAt: row.vendorDispatchedAt ? row.vendorDispatchedAt.toISOString() : "",
        /** Current effective property rules (what a *new* ticket would use). */
        effectiveRules: {
          rentCollectionMode: rules.rentCollectionMode,
          rentCollectionLabel: rentCollectionModeLabel(rules.rentCollectionMode),
          repairSettlementMode: rules.repairSettlementMode,
          repairSettlementLabel: repairSettlementModeLabel(rules.repairSettlementMode),
          autoApproveRepairLimitKes: rules.autoApproveRepairLimitKes,
          defaultVendorId: rules.defaultVendorId,
          autoDispatchAssignedVendor: rules.autoDispatchAssignedVendor,
          suggestedTrade: vendorTradeForRepairCategory(meta?.category ?? "other"),
        },
      };
    });

    return Response.json(
      {
        tickets,
        vendors: vendorRows
          .filter((row) => row.isActive !== false)
          .map((row) => ({
            id: row.id,
            name: row.name,
            trade: row.trade,
            tradeLabel: vendorTradeLabel(row.trade),
            phone: row.phone,
            area: row.area,
            landlordId: row.landlordId,
            landlordName: row.landlordName,
            scope: row.landlordId ? "landlord" : "agency",
          })),
        categories: REPAIR_CATEGORIES,
        defaults: {
          rentCollectionMode: agency?.defaultRentCollectionMode ?? "direct_to_landlord",
          repairSettlementMode: agency?.defaultRepairSettlementMode ?? "landlord_direct",
          autoApproveRepairLimitKes: Number(agency?.autoApproveRepairLimitKes ?? 0),
        },
      },
      { headers: NO_STORE }
    );
  });
}
