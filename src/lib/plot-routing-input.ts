/**
 * Validation + normalisation for the repair-routing settings sent to the plot
 * and agency (workspace) APIs.
 *
 * Kept out of `plot-terms-input.ts` on purpose: those keys feed the backup
 * export/restore pipeline, and a vendor id from one deployment must never be
 * written into another deployment's `plots.default_vendor_id` foreign key.
 */
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { vendors } from "@/db/schema";
import {
  legacyCollectionMode,
  normalizeRepairSettlementMode,
  normalizeRentCollectionMode,
} from "./repair-routing";

/** Per-property overrides. `""` / null clears the override (follow workspace). */
export const plotRoutingShape = {
  rentCollectionMode: z
    .enum(["", "direct_to_landlord", "agency_collected", "agency_collected_remit"])
    .nullable()
    .optional(),
  repairSettlementMode: z
    .enum(["", "landlord_direct", "deduct_from_remittance", "agency_advance"])
    .nullable()
    .optional(),
  autoApproveRepairLimitKes: z.coerce
    .number()
    .min(0, "The auto-approve limit cannot be negative")
    .max(10_000_000)
    .nullable()
    .optional(),
  /** `""` / null = no default fundi for this property. */
  defaultVendorId: z.string().trim().max(120).nullable().optional(),
  autoDispatchAssignedVendor: z.boolean().optional(),
};

/** Workspace (agency) defaults. */
export const workspaceRoutingShape = {
  defaultRentCollectionMode: z
    .enum(["direct_to_landlord", "agency_collected", "agency_collected_remit"])
    .optional(),
  defaultRepairSettlementMode: z
    .enum(["landlord_direct", "deduct_from_remittance", "agency_advance"])
    .optional(),
  autoApproveRepairLimitKes: z.coerce.number().min(0).max(10_000_000).optional(),
};

export const PLOT_ROUTING_KEYS = Object.keys(plotRoutingShape) as Array<keyof typeof plotRoutingShape>;
export const WORKSPACE_ROUTING_KEYS = Object.keys(workspaceRoutingShape) as Array<
  keyof typeof workspaceRoutingShape
>;

export interface PlotRoutingInput {
  rentCollectionMode?: string | null;
  repairSettlementMode?: string | null;
  autoApproveRepairLimitKes?: number | null;
  defaultVendorId?: string | null;
  autoDispatchAssignedVendor?: boolean;
}

export interface PlotRoutingValues {
  rentCollectionMode?: string | null;
  /** Legacy mirror so the settlement engine keeps reading one column. */
  collectionMode?: string;
  repairSettlementMode?: string | null;
  autoApproveRepairLimitKes?: number | null;
  defaultVendorId?: string | null;
  autoDispatchAssignedVendor?: boolean;
}

export type PlotRoutingResult =
  | { ok: true; values: PlotRoutingValues; touched: boolean }
  | { ok: false; error: string };

/**
 * Turns a request body into plot columns.
 *
 * - `rentCollectionMode` is stored in the new column AND mirrored into the
 *   legacy `collectionMode` column (`agency_collected` → `agency_collected_remit`),
 *   so remittance/commission reads are unchanged.
 * - `defaultVendorId` must belong to the same workspace; anything else is a 400.
 */
export async function plotRoutingValues(
  input: PlotRoutingInput,
  agencyId: string
): Promise<PlotRoutingResult> {
  const values: PlotRoutingValues = {};
  let touched = false;

  if (input.rentCollectionMode !== undefined) {
    touched = true;
    const normalized = normalizeRentCollectionMode(input.rentCollectionMode);
    values.rentCollectionMode = normalized;
    values.collectionMode = normalized ? legacyCollectionMode(normalized) : "";
  }

  if (input.repairSettlementMode !== undefined) {
    touched = true;
    values.repairSettlementMode = normalizeRepairSettlementMode(input.repairSettlementMode);
  }

  if (input.autoApproveRepairLimitKes !== undefined) {
    touched = true;
    values.autoApproveRepairLimitKes =
      input.autoApproveRepairLimitKes === null
        ? null
        : Math.max(0, Math.round(Number(input.autoApproveRepairLimitKes) * 100) / 100);
  }

  if (input.defaultVendorId !== undefined) {
    touched = true;
    const vendorId = (input.defaultVendorId ?? "").trim();
    if (!vendorId) {
      values.defaultVendorId = null;
    } else {
      const [vendor] = await db
        .select({ id: vendors.id })
        .from(vendors)
        .where(and(eq(vendors.id, vendorId), eq(vendors.workspaceId, agencyId)))
        .limit(1);
      if (!vendor) {
        return { ok: false, error: "The selected default fundi does not belong to this workspace." };
      }
      values.defaultVendorId = vendor.id;
    }
  }

  if (input.autoDispatchAssignedVendor !== undefined) {
    touched = true;
    values.autoDispatchAssignedVendor = Boolean(input.autoDispatchAssignedVendor);
  }

  return { ok: true, values, touched };
}
