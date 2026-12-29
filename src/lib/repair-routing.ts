/**
 * Multi-agency three-party repair routing — pure, client-safe vocabulary.
 *
 * A workspace (an `agencies` row in this database) chooses two independent
 * defaults, and any property may override either one at any time:
 *
 *   `rentCollectionMode`   — who receives the rent
 *     `direct_to_landlord`  tenants pay the landlord's own account
 *     `agency_collected`    tenants pay the agency, which remits to the landlord
 *
 *   `repairSettlementMode` — who pays the fundi
 *     `landlord_direct`        the landlord pays the service provider directly
 *     `deduct_from_remittance` the agency pays and deducts from the remittance
 *     `agency_advance`         the agency advances the money and bills the landlord
 *
 * The two are deliberately independent: a landlord may collect rent directly and
 * still ask the agency to deduct repairs from a remittance it holds, and an
 * agency-collected property may leave repairs entirely to the landlord.
 *
 * Nothing here touches commission, M-Pesa Till 9597373, viewing/commitment fees
 * or receipt logic — it only resolves settings and labels for the maintenance
 * workflow. Every value is read through `effectiveRepairRules()` so the portal,
 * the tickets console and the payout statement can never disagree.
 */

export type RentCollectionMode = "direct_to_landlord" | "agency_collected";

export type RepairSettlementMode =
  | "landlord_direct"
  | "deduct_from_remittance"
  | "agency_advance";

export type LandlordApprovalStatus =
  | "pending"
  | "approved"
  | "auto_approved_under_limit"
  | "landlord_self_handling";

export type VendorTrade =
  | "plumbing"
  | "electrical"
  | "carpentry"
  | "painting"
  | "general";

export const DEFAULT_RENT_COLLECTION_MODE: RentCollectionMode = "direct_to_landlord";
export const DEFAULT_REPAIR_SETTLEMENT_MODE: RepairSettlementMode = "landlord_direct";

export const RENT_COLLECTION_MODES: ReadonlyArray<{
  id: RentCollectionMode;
  label: string;
  hint: string;
}> = [
  {
    id: "direct_to_landlord",
    label: "Direct to Landlord Account",
    hint:
      "Tenants pay the landlord's own account. Repair money is never held by the agency unless the landlord asks it to advance a fundi.",
  },
  {
    id: "agency_collected",
    label: "Agency Account (Pass-Through / Remittance)",
    hint:
      "Tenants pay the agency, which collects and remits. Repairs may still be handled by the landlord directly — see the payment mode below.",
  },
];

export const REPAIR_SETTLEMENT_MODES: ReadonlyArray<{
  id: RepairSettlementMode;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  {
    id: "landlord_direct",
    label: "Landlord Pays Provider Directly",
    shortLabel: "Landlord pays fundi",
    hint:
      "The repair is recorded for both parties but never deducted from a remittance and never charged as an agency expense.",
  },
  {
    id: "deduct_from_remittance",
    label: "Agency Deducts from Remittance",
    shortLabel: "Deduct from remittance",
    hint:
      "The agency pays the fundi and deducts the cost from the rent it holds before paying the landlord the net figure.",
  },
  {
    id: "agency_advance",
    label: "Agency Advances (Bill Landlord)",
    shortLabel: "Agency advance",
    hint:
      "The agency pays the fundi up-front and bills the landlord: the cost appears as a reimbursable item beside commission.",
  },
];

export const VENDOR_TRADES: ReadonlyArray<{ id: VendorTrade; label: string }> = [
  { id: "plumbing", label: "Plumbing / water" },
  { id: "electrical", label: "Electrical" },
  { id: "carpentry", label: "Carpentry / locks" },
  { id: "painting", label: "Painting" },
  { id: "general", label: "General fundi" },
];

export const LANDLORD_APPROVAL_STATUSES: ReadonlyArray<{
  id: LandlordApprovalStatus;
  label: string;
}> = [
  { id: "pending", label: "Awaiting landlord approval" },
  { id: "approved", label: "Landlord approved the agency fundi" },
  { id: "auto_approved_under_limit", label: "Auto-approved under the repair limit" },
  { id: "landlord_self_handling", label: "Landlord handling with their own fundi" },
];

export function isRentCollectionMode(value: unknown): value is RentCollectionMode {
  return value === "direct_to_landlord" || value === "agency_collected";
}

export function isRepairSettlementMode(value: unknown): value is RepairSettlementMode {
  return (
    value === "landlord_direct" ||
    value === "deduct_from_remittance" ||
    value === "agency_advance"
  );
}

export function isVendorTrade(value: unknown): value is VendorTrade {
  return VENDOR_TRADES.some((trade) => trade.id === value);
}

export function isLandlordApprovalStatus(value: unknown): value is LandlordApprovalStatus {
  return LANDLORD_APPROVAL_STATUSES.some((status) => status.id === value);
}

/**
 * Normalises the rent-collection vocabulary.
 *
 * `agency_collected_remit` is the legacy spelling already stored on
 * `agencies.collection_mode_default` and `plots.collection_mode`; it is accepted
 * everywhere and mapped to the canonical `agency_collected`. Unknown values
 * return `null` so callers can fall through to the next default.
 */
export function normalizeRentCollectionMode(value: unknown): RentCollectionMode | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (raw === "agency_collected" || raw === "agency_collected_remit") return "agency_collected";
  if (raw === "direct_to_landlord") return "direct_to_landlord";
  return null;
}

/** The legacy column spelling for `plots.collection_mode` / `agencies.collection_mode_default`. */
export function legacyCollectionMode(mode: RentCollectionMode | null): string {
  if (!mode) return "";
  return mode === "agency_collected" ? "agency_collected_remit" : "direct_to_landlord";
}

export function normalizeRepairSettlementMode(value: unknown): RepairSettlementMode | null {
  const raw = typeof value === "string" ? value.trim() : "";
  return isRepairSettlementMode(raw) ? raw : null;
}

export function normalizeVendorTrade(value: unknown): VendorTrade {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  return isVendorTrade(raw) ? raw : "general";
}

export function rentCollectionModeLabel(mode: unknown): string {
  const canonical = normalizeRentCollectionMode(mode) ?? DEFAULT_RENT_COLLECTION_MODE;
  return RENT_COLLECTION_MODES.find((item) => item.id === canonical)?.label ?? canonical;
}

export function repairSettlementModeLabel(mode: unknown): string {
  const canonical = normalizeRepairSettlementMode(mode) ?? DEFAULT_REPAIR_SETTLEMENT_MODE;
  return REPAIR_SETTLEMENT_MODES.find((item) => item.id === canonical)?.label ?? canonical;
}

export function repairSettlementModeShortLabel(mode: unknown): string {
  const canonical = normalizeRepairSettlementMode(mode) ?? DEFAULT_REPAIR_SETTLEMENT_MODE;
  return REPAIR_SETTLEMENT_MODES.find((item) => item.id === canonical)?.shortLabel ?? canonical;
}

export function vendorTradeLabel(trade: unknown): string {
  const canonical = normalizeVendorTrade(trade);
  return VENDOR_TRADES.find((item) => item.id === canonical)?.label ?? canonical;
}

export function landlordApprovalStatusLabel(status: unknown): string {
  return (
    LANDLORD_APPROVAL_STATUSES.find((item) => item.id === status)?.label ??
    "Awaiting landlord approval"
  );
}

export function vendorTradeForRepairCategory(category: unknown): VendorTrade {
  const raw = typeof category === "string" ? category.trim().toLowerCase() : "";
  switch (raw) {
    case "plumbing":
    case "leak":
    case "drainage":
      return "plumbing";
    case "electrical":
    case "lighting":
      return "electrical";
    case "door_lock":
    case "window":
    case "security":
      return "carpentry";
    case "painting":
      return "painting";
    default:
      return "general";
  }
}

/** What a settlement mode does to the landlord statement. */
export interface RepairSettlementEffect {
  /** Deducted from collected rent before the net landlord payout. */
  deductsFromRemittance: boolean;
  /** Appears as a reimbursable expense owed to the agency beside commission. */
  reimbursableToAgency: boolean;
  /** Informational record only — no money moves. */
  informationalOnly: boolean;
}

export function repairSettlementEffect(mode: unknown): RepairSettlementEffect {
  const canonical = normalizeRepairSettlementMode(mode) ?? DEFAULT_REPAIR_SETTLEMENT_MODE;
  if (canonical === "deduct_from_remittance") {
    return { deductsFromRemittance: true, reimbursableToAgency: false, informationalOnly: false };
  }
  if (canonical === "agency_advance") {
    return { deductsFromRemittance: false, reimbursableToAgency: true, informationalOnly: false };
  }
  return { deductsFromRemittance: false, reimbursableToAgency: false, informationalOnly: true };
}

/** Columns a property may override; `null` / `""` follows the workspace default. */
export interface PropertyRepairRulesRow {
  /** New per-property override (migration 0032). */
  rentCollectionMode?: string | null;
  /** Legacy per-property override, kept in sync by the plot APIs. */
  collectionMode?: string | null;
  repairSettlementMode?: string | null;
  autoApproveRepairLimitKes?: number | string | null;
  defaultVendorId?: string | null;
  autoDispatchAssignedVendor?: boolean | null;
}

/** Workspace (agency) defaults. */
export interface WorkspaceRepairRulesRow {
  defaultRentCollectionMode?: string | null;
  /** Legacy workspace default, kept in sync by the agency API. */
  collectionModeDefault?: string | null;
  defaultRepairSettlementMode?: string | null;
  autoApproveRepairLimitKes?: number | string | null;
}

export interface EffectiveRepairRules {
  rentCollectionMode: RentCollectionMode;
  repairSettlementMode: RepairSettlementMode;
  /** KES a repair may cost before it still needs explicit landlord approval. 0 = always ask. */
  autoApproveRepairLimitKes: number;
  /** '' when the property has no default fundi. */
  defaultVendorId: string;
  autoDispatchAssignedVendor: boolean;
  /** TRUE when the rent flow came from the property rather than the workspace. */
  rentCollectionFromProperty: boolean;
  settlementFromProperty: boolean;
  limitFromProperty: boolean;
}

function amount(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : null;
}

/**
 * Resolves the three effective rules for one property.
 *
 * Property override → workspace default → safe fallback. The fallbacks never
 * deduct money: an unconfigured workspace behaves as rent-to-landlord with the
 * landlord paying fundis directly.
 */
export function effectiveRepairRules(
  property: PropertyRepairRulesRow | null | undefined,
  workspace: WorkspaceRepairRulesRow | null | undefined
): EffectiveRepairRules {
  const propertyRent = normalizeRentCollectionMode(property?.rentCollectionMode);
  const legacyPropertyRent = normalizeRentCollectionMode(property?.collectionMode);
  const workspaceRent =
    normalizeRentCollectionMode(workspace?.defaultRentCollectionMode) ??
    normalizeRentCollectionMode(workspace?.collectionModeDefault);

  const rentCollectionMode =
    propertyRent ?? legacyPropertyRent ?? workspaceRent ?? DEFAULT_RENT_COLLECTION_MODE;

  const propertySettlement = normalizeRepairSettlementMode(property?.repairSettlementMode);
  const workspaceSettlement = normalizeRepairSettlementMode(workspace?.defaultRepairSettlementMode);
  const repairSettlementMode =
    propertySettlement ?? workspaceSettlement ?? DEFAULT_REPAIR_SETTLEMENT_MODE;

  const propertyLimit = amount(property?.autoApproveRepairLimitKes);
  const workspaceLimit = amount(workspace?.autoApproveRepairLimitKes);
  const autoApproveRepairLimitKes = propertyLimit ?? workspaceLimit ?? 0;

  return {
    rentCollectionMode,
    repairSettlementMode,
    autoApproveRepairLimitKes,
    defaultVendorId: (property?.defaultVendorId ?? "").trim(),
    autoDispatchAssignedVendor: property?.autoDispatchAssignedVendor !== false,
    rentCollectionFromProperty: Boolean(propertyRent ?? legacyPropertyRent),
    settlementFromProperty: Boolean(propertySettlement),
    limitFromProperty: propertyLimit !== null,
  };
}

/**
 * TRUE when a repair may be dispatched without asking the landlord first.
 *
 * A zero limit means "always ask" — it must never auto-approve a cost, which is
 * why the limit itself has to exceed zero before the comparison runs.
 *
 * A ticket reported without a quote counts as KES 0: the workspace owner opted
 * into a non-zero limit and the property kept auto-dispatch on, so the fundi is
 * sent to inspect and quote. The office always records the quote/final cost on
 * the ticket, and that figure is what the payout statement deducts.
 */
export function withinAutoApproveLimit(estimatedCostKes: unknown, limitKes: unknown): boolean {
  const limit = amount(limitKes) ?? 0;
  const estimate = amount(estimatedCostKes) ?? 0;
  return limit > 0 && estimate <= limit;
}

export interface VendorCandidate {
  id: string;
  name: string;
  trade: string;
  area?: string | null;
  /** Contact number when the caller loaded the full directory row. */
  phone?: string | null;
  /** Canonical landlord key for a landlord's own fundi; '' for agency-wide fundis. */
  landlordId?: string | null;
  isActive?: boolean | null;
}

function sameArea(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = (left ?? "").trim().toLowerCase();
  const b = (right ?? "").trim().toLowerCase();
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function tradeMatches(vendorTrade: unknown, trade: VendorTrade): boolean {
  const canonical = normalizeVendorTrade(vendorTrade);
  return canonical === trade || canonical === "general";
}

/**
 * Service-provider lookup priority:
 *   1. a landlord-assigned fundi matching the ticket trade,
 *   2. the property's `default_vendor_id`,
 *   3. an agency-wide fundi matching the trade (area match preferred).
 *
 * Inactive vendors are never returned. `preferredVendorId` (an explicit admin
 * pick) wins over the automatic priority so "Dispatch / Reassign" is always
 * authoritative.
 */
export function pickVendorByPriority(input: {
  vendors: readonly VendorCandidate[];
  trade: VendorTrade;
  landlordKey?: string | null;
  defaultVendorId?: string | null;
  area?: string | null;
  preferredVendorId?: string | null;
}): VendorCandidate | null {
  const active = input.vendors.filter((vendor) => vendor.isActive !== false);
  const preferred = (input.preferredVendorId ?? "").trim();
  if (preferred) {
    return active.find((vendor) => vendor.id === preferred) ?? null;
  }

  const landlordKey = (input.landlordKey ?? "").trim();
  if (landlordKey) {
    const landlordVendor = active.find(
      (vendor) =>
        (vendor.landlordId ?? "").trim() === landlordKey && tradeMatches(vendor.trade, input.trade)
    );
    if (landlordVendor) return landlordVendor;
  }

  const defaultVendorId = (input.defaultVendorId ?? "").trim();
  if (defaultVendorId) {
    const propertyVendor = active.find((vendor) => vendor.id === defaultVendorId);
    if (propertyVendor) return propertyVendor;
  }

  const agencyVendors = active.filter(
    (vendor) =>
      !(vendor.landlordId ?? "").trim() && tradeMatches(vendor.trade, input.trade)
  );
  const areaMatch = agencyVendors.find((vendor) => sameArea(vendor.area, input.area));
  return areaMatch ?? agencyVendors[0] ?? null;
}

/**
 * Plain-language routing note shown on the landlord portal and queued WhatsApp.
 * It always states who pays the fundi, whatever the rent flow is.
 */
export function repairRoutingNarrative(rules: EffectiveRepairRules): string {
  const rent =
    rules.rentCollectionMode === "agency_collected"
      ? "Rent on this property is collected by the agency and remitted to you."
      : "Rent on this property is paid directly to you.";
  const repair =
    rules.repairSettlementMode === "landlord_direct"
      ? "You handle and pay the service provider directly — this repair is recorded for information only and nothing is deducted from any remittance."
      : rules.repairSettlementMode === "deduct_from_remittance"
        ? `The agency pays the service provider and deducts the cost from the remittance before paying you the net figure${rules.autoApproveRepairLimitKes > 0 ? ` (repairs up to KSh ${rules.autoApproveRepairLimitKes.toLocaleString("en-KE")} may be auto-approved)` : ""}.`
        : `The agency advances the money to the service provider and bills you: the cost appears as a reimbursable expense beside commission${rules.autoApproveRepairLimitKes > 0 ? ` (advances up to KSh ${rules.autoApproveRepairLimitKes.toLocaleString("en-KE")} may be auto-approved)` : ""}.`;
  return `${rent} ${repair}`;
}

/** One-line mode badge for lists and ticket headers. */
export function repairRoutingBadge(rules: EffectiveRepairRules): string {
  return `${rentCollectionModeLabel(rules.rentCollectionMode)} · ${repairSettlementModeShortLabel(
    rules.repairSettlementMode
  )}`;
}
