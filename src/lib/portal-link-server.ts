/**
 * Server-side resolution of tokenized caretaker / landlord portal links.
 *
 * Everything here is scoped by the link itself: the agency comes from the link
 * row, the plots come from the link, and the payload is built with those ids
 * only. A token can never widen its own scope.
 */
import { buildTotalPayable, type TotalPayable } from "./total-payable";
import { waterBillDetails } from "./water-readings";
import { effectivePowerMode, isPrepaidPowerMode } from "./utility-billing";
import { effectiveWaterEntryMode } from "./water-billing";
import { withNetWater } from "./water-balance";
import { and, desc, eq, gt, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  evictionNotices,
  maintenanceRequests,
  mpesaSubmissions,
  payments,
  plots,
  portalAccessLinks,
  tenants,
  vacateNotices,
  vendors,
} from "@/db/schema";
import { decodeMeta } from "./submission-meta";
import {
  chargeLabel,
  depositCredit,
  depositOnFile,
  isVoidedPayment,
  rentCredit,
} from "./payment-allocation";
import { sanitizeMultilineText } from "./sanitize";
import { noticePeriodDaysForTenant } from "./vacate-notice";
import { decodeTransactionMeta } from "./mpesa-parse";
import { payToLabel } from "./pay-to";
import { ordinal, rentIsOverdue, resolvePlotTerms, tenantRentDueDate } from "./plot-terms";
import {
  effectiveRepairRules,
  isLandlordApprovalStatus,
  landlordApprovalStatusLabel,
  normalizeRepairSettlementMode,
  repairSettlementModeLabel,
  rentCollectionModeLabel,
} from "./repair-routing";
import { eatDateISO } from "./time-eat";
import {
  hashPortalToken,
  normalizePortalRole,
  parsePermissions,
  parsePlotIds,
  type PortalPermissions,
  type PortalRole,
} from "./portal-links";
import {
  checkFailureRateLimit,
  checkRateLimit,
  clientIpFromRequest,
  rateLimitResponse,
  recordRateLimitFailure,
} from "./rate-limit";

export const PORTAL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{24,200}$/;
export const PORTAL_FAIL_LIMIT = 10;
export const PORTAL_FAIL_WINDOW_MS = 15 * 60 * 1000;

export interface ResolvedPortalLink {
  link: typeof portalAccessLinks.$inferSelect;
  agency: typeof agencies.$inferSelect;
  role: PortalRole;
  plotIds: string[];
  /** Bound tenancy id for `role === "tenant"`; empty string otherwise. */
  tenantId: string;
  permissions: PortalPermissions;
}

export type PortalResolution =
  | { ok: true; value: ResolvedPortalLink }
  | { ok: false; status: number; code: string; error: string };

/** Looks the link up by token hash and validates it is still usable. */
export async function resolvePortalLink(
  token: string
): Promise<PortalResolution> {
  const clean = (token ?? "").trim();
  if (!PORTAL_TOKEN_PATTERN.test(clean)) {
    return { ok: false, status: 400, code: "INVALID_TOKEN", error: "This portal link is not valid." };
  }

  const [link] = await db
    .select()
    .from(portalAccessLinks)
    .where(eq(portalAccessLinks.tokenHash, hashPortalToken(clean)))
    .limit(1);

  if (!link) {
    return { ok: false, status: 404, code: "LINK_NOT_FOUND", error: "This portal link was not found. Ask the agency for a new one." };
  }
  if (!link.isActive || link.revokedAt) {
    return { ok: false, status: 410, code: "LINK_REVOKED", error: "This portal link has been revoked. Ask the agency for a new one." };
  }

  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, link.agencyId))
    .limit(1);
  if (!agency) {
    return { ok: false, status: 404, code: "AGENCY_NOT_FOUND", error: "The agency for this link no longer exists." };
  }

  const role: PortalRole = normalizePortalRole(link.role);
  let tenantId = "";
  let plotIds: string[] = [];

  if (role === "tenant") {
    const boundTenantId = (link.tenantId ?? "").trim();
    if (!boundTenantId) {
      return {
        ok: false,
        status: 403,
        code: "TENANCY_MISSING",
        error: "This tenant link is not tied to an active tenancy.",
      };
    }
    const [tenant] = await db
      .select({
        id: tenants.id,
        agencyId: tenants.agencyId,
        plotId: tenants.plotId,
        status: tenants.status,
      })
      .from(tenants)
      .where(and(eq(tenants.id, boundTenantId), eq(tenants.agencyId, link.agencyId)))
      .limit(1);
    if (!tenant || tenant.status === "vacated" || tenant.status === "vacant") {
      return {
        ok: false,
        status: 404,
        code: "TENANCY_INACTIVE",
        error: "This tenant link is no longer connected to an active tenancy.",
      };
    }
    tenantId = tenant.id;
    plotIds = [tenant.plotId].filter(Boolean);
  } else if (role === "caretaker") {
    plotIds = [link.plotId].filter(Boolean);
  } else {
    plotIds = parsePlotIds(link.plotIdsJson);
  }

  return {
    ok: true,
    value: {
      link,
      agency,
      role,
      plotIds,
      tenantId,
      permissions: parsePermissions(link.permissionsJson, role),
    },
  };
}

/**
 * Rate-limited portal token lookup for API endpoints:
 *  - max 10 failed token attempts per 15 minutes per IP
 *  - max 90 requests per minute per IP (flood guard)
 */
export async function resolvePortalLinkWithRateLimit(
  request: { headers: { get(name: string): string | null } },
  token: string
): Promise<{ ok: true; value: ResolvedPortalLink } | { ok: false; response: Response }> {
  const ip = clientIpFromRequest(request);
  const failGate = checkFailureRateLimit({
    key: "portal-token",
    identity: ip,
    limit: PORTAL_FAIL_LIMIT,
    windowMs: PORTAL_FAIL_WINDOW_MS,
  });
  if (!failGate.ok) {
    return { ok: false, response: rateLimitResponse(failGate.retryAfterMs) };
  }
  const reqGate = checkRateLimit({
    key: "portal-token-req",
    identity: ip,
    limit: 90,
    windowMs: 60 * 1000,
  });
  if (!reqGate.ok) {
    return { ok: false, response: rateLimitResponse(reqGate.retryAfterMs) };
  }

  const resolved = await resolvePortalLink(token);
  if (!resolved.ok) {
    recordRateLimitFailure({
      key: "portal-token",
      identity: ip,
      windowMs: PORTAL_FAIL_WINDOW_MS,
    });
    return {
      ok: false,
      response: Response.json(
        { error: resolved.error, code: resolved.code },
        { status: resolved.status, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }
  return { ok: true, value: resolved.value };
}

/** Marks a use of the link (best effort — never blocks the payload). */
export async function touchPortalLink(linkId: string): Promise<void> {
  try {
    await db
      .update(portalAccessLinks)
      .set({
        accessCount: sql`${portalAccessLinks.accessCount} + 1`,
        lastAccessedAt: new Date(),
      })
      .where(eq(portalAccessLinks.id, linkId));
  } catch (error) {
    console.error(
      "[portal] failed to record access:",
      error instanceof Error ? error.message : error
    );
  }
}

/** `YYYY-MM` for the Kenyan (UTC+3) calendar — the billing month label. */
export function currentBillingMonth(now: Date = new Date()): string {
  const kenya = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  return `${kenya.getUTCFullYear()}-${String(kenya.getUTCMonth() + 1).padStart(2, "0")}`;
}

export interface PortalRosterEntry {
  tenantId: string;
  unitNumber: string;
  fullName: string;
  phone: string;
  status: string;
  moveInDate: string;
  waterBillingMonth: string;
  currentWaterBill: number;
  waterArrears: number;
  waterDue: number;
  /** Water overpayment held as credit (tenant view). */
  waterCredit?: number;
  /** Signed water balance: waterDue − credit (tenant view). */
  waterBalance?: number;
  /** Effective water ENTRY mode: 'direct' | 'metered' (tenant view). */
  waterBillingMode?: string;
  /** Signed rent-only balance for the period (tenant view). */
  rentBalance?: number;
  /** Itemised total, on the tenant's own link only. */
  payable?: TotalPayable;
  /** Only present for landlord links. */
  monthlyRent?: number;
  arrearsBroughtForward?: number;
  /** Deposit on file — present for landlord and tenant views of their own tenancy. */
  depositAmount?: number;
}

export interface PortalPaymentEntry {
  id: string;
  tenantName: string;
  unitNumber: string;
  amount: number;
  paymentDate: string;
  billingPeriod: string;
  paymentMethod: string;
  /** M-Pesa transaction code (`payments.mpesa_code`). */
  mpesaCode: string;
  /** Exact M-Pesa transaction time, HH:MM 24-hour ('' when not captured). */
  transactionTime: string;
  /** Exact transaction instant, ISO with +03:00 ('' when not captured). */
  transactionAt: string;
  payerName: string;
  /** Receipt stage: under_review | agency_reviewed | final_approved | voided. */
  approvalStage: string;
  /** approved | pending_approval | rejected. */
  approvalStatus: string;
  /** Landlord (or agency) approval stamp; '' while not yet approved. */
  approvedAt: string;
  approvedByName: string;
  verificationCode: string;
  /** Itemized charge split (''-safe zeros for legacy rows). */
  rentAmount: number;
  waterAmount: number;
  powerAmount: number;
  depositAmount: number;
  /** What the money was for: "Rent", "Security Deposit", "Water"… */
  chargeLabel: string;
}

export interface PortalPlotSummary {
  plotId: string;
  name: string;
  code: string;
  location: string;
  landlordName: string;
  caretakerName: string;
  caretakerPhone: string;
  /** Tenant-facing plot house rules ('' when the agency has not set any). */
  houseRules: string;
  /** Latest plot-wide announcement for tenants ('' when none). */
  announcements: string;
  totalUnits: number;
  occupiedUnits: number;
  vacantUnits: number;
  occupancyRate: number;
  roster: PortalRosterEntry[];
  /** "5th" */
  rentDueDay: string;
  /** This month's due date (`YYYY-MM-DD`). */
  rentDueDate: string;
  /** Till, Paybill or bank account rent on this plot is paid into. */
  payTo: string;
  /** Landlord-only financial block. */
  financials?: {
    billingPeriod: string;
    rentDue: number;
    rentCollected: number;
    rentArrears: number;
    waterDue: number;
    payments: PortalPaymentEntry[];
  };
}

export interface PortalEvictionEntry {
  noticeRef: string;
  tenantName: string;
  unitNumber: string;
  breachCategory: string;
  issueDate: string;
  vacateDate: string;
  status: string;
  arrearsSnapshot: number;
}

export interface PortalMaintenanceEntry {
  id: string;
  title: string;
  /** Human text only — the metadata envelope (incl. photo data) is stripped. */
  description: string;
  priority: string;
  status: string;
  unitNumber: string;
  reportedByName: string;
  createdAt: string;
  resolvedAt: string;
  /** Quick-tag category id (door_lock, plumbing, …); '' for legacy rows. */
  category: string;
  /** Number of attached photos (the bytes are served by the scoped endpoint). */
  photoCount: number;
  /** Photo ids in storage order — fetch via /maintenance-photos/[ticket]/[photo]. */
  photoIds: string[];
  // ---- Three-party dispatch (migration 0032) ------------------------------
  /** pending | approved | auto_approved_under_limit | landlord_self_handling */
  landlordApprovalStatus: string;
  landlordApprovalLabel: string;
  /** landlord_direct | deduct_from_remittance | agency_advance (snapshotted). */
  settlementMode: string;
  settlementLabel: string;
  /** TRUE only on a landlord link with maintenance permission, while pending. */
  canDecide: boolean;
  vendorName: string;
  estimatedCostKes: number | null;
  actualCostKes: number | null;
  /** Effective property rules at read time, so the portal can explain the flow. */
  rentCollectionLabel: string;
  effectiveSettlementLabel: string;
}

export interface PortalVacateEntry {
  id: string;
  /** Tenant-facing reference `ANR/NTV/YYYY-NNN` ('' for caretaker-era rows). */
  reference: string;
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  plotName: string;
  noticeDate: string;
  vacateDate: string;
  /** Human reason text (envelope stripped). */
  reason: string;
  /** M-Pesa number for the deposit refund (tenant-submitted notices). */
  refundMpesaNumber: string;
  status: string;
  initiatedBy: string;
  arrearsSnapshot: number;
  /** Deposit Refund Checklist states (agency-owned, read-only in portals). */
  checklist: {
    keysReturned: string;
    inspection: string;
    finalWater: string;
    refundStatus: string;
  };
  createdAt: string;
}

export interface PortalPendingSubmissionEntry {
  id: string;
  mpesaCode: string;
  parsedAmount: number;
  status: string;
  rejectionReason: string;
  createdAt: string;
}

export interface PortalPayload {
  role: PortalRole;
  permissions: PortalPermissions;
  recipient: { name: string; phone: string };
  agency: {
    id: string;
    name: string;
    displayName: string;
    phone: string;
    email: string;
    address: string;
    paybillNumber: string;
    businessRegNo: string;
    kraPin: string;
    contactEmail: string;
    registeredAddress: string;
    accountingYearEnd: string;
    showPoweredBy: boolean;
  };
  billingPeriod: string;
  generatedAt: string;
  accessCount: number;
  lastAccessedAt: string;
  plots: PortalPlotSummary[];
  totals: {
    totalUnits: number;
    occupiedUnits: number;
    vacantUnits: number;
    occupancyRate: number;
    rentDue: number;
    rentCollected: number;
    rentArrears: number;
    waterDue: number;
  };
  activeEvictions: PortalEvictionEntry[];
  /** Tenant/caretaker Notices to Vacate still in flight (landlord + own-tenant views). */
  activeVacateNotices: PortalVacateEntry[];
  /** Tenant view only: days of notice the signed agreement requires. */
  noticePeriodDays?: number;
  openMaintenance: PortalMaintenanceEntry[];
  maintenance: PortalMaintenanceEntry[];
  /** Present only for `role === "tenant"`: their own queued payment references. */
  pendingPayments?: PortalPendingSubmissionEntry[];
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Builds the full portal payload for a resolved link, honouring the link's
 * strict role scope:
 *   • caretaker → one plot, roster + water + maintenance, NO rent money.
 *   • landlord  → owned plots, financials + statements + evictions.
 *   • tenant    → ONLY their own active tenancy, own payments/references and
 *                 own maintenance tickets. Never other tenants or tokens.
 */
export async function buildPortalPayload(
  resolved: ResolvedPortalLink
): Promise<PortalPayload> {
  const { link, agency, role, plotIds, tenantId, permissions } = resolved;
  const month = currentBillingMonth();

  const plotRows = plotIds.length
    ? await db
        .select()
        .from(plots)
        .where(and(eq(plots.agencyId, link.agencyId), inArray(plots.id, plotIds)))
        .orderBy(plots.name)
    : [];

  const tenantRows =
    role === "tenant"
      ? tenantId
        ? await db
            .select()
            .from(tenants)
            .where(and(eq(tenants.agencyId, link.agencyId), eq(tenants.id, tenantId)))
            .limit(1)
        : []
      : plotIds.length
        ? await db
            .select()
            .from(tenants)
            .where(
              and(eq(tenants.agencyId, link.agencyId), inArray(tenants.plotId, plotIds))
            )
            .orderBy(tenants.plotId, tenants.unitNumber)
        : [];

  const includeFinancials = role === "landlord" && permissions.financials;

  const paymentRows =
    role === "tenant" && tenantId
      ? await db
          .select()
          .from(payments)
          .where(and(eq(payments.agencyId, link.agencyId), eq(payments.tenantId, tenantId)))
          .orderBy(desc(payments.paymentDate))
          .limit(100)
      : includeFinancials && plotIds.length
        ? await db
            .select()
            .from(payments)
            .where(
              and(
                eq(payments.agencyId, link.agencyId),
                inArray(payments.plotId, plotIds),
                eq(payments.billingPeriod, month)
              )
            )
            .orderBy(desc(payments.paymentDate))
            .limit(300)
        : [];

  // Verified deposits over the whole tenancy, not just the current month.
  const depositRows =
    (role === "tenant" && tenantId) || (includeFinancials && plotIds.length)
      ? await db
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.agencyId, link.agencyId),
              role === "tenant"
                ? eq(payments.tenantId, tenantId)
                : inArray(payments.plotId, plotIds),
              or(eq(payments.chargeType, "deposit"), gt(payments.depositAmount, 0))
            )
          )
      : [];
  const depositByTenant = new Map<string, number>();
  for (const row of depositRows) {
    depositByTenant.set(
      row.tenantId,
      (depositByTenant.get(row.tenantId) ?? 0) + depositCredit(row)
    );
  }

  const pendingPaymentsRows =
    role === "tenant" && tenantId
      ? await db
          .select({
            id: mpesaSubmissions.id,
            mpesaCode: mpesaSubmissions.mpesaCode,
            parsedAmount: mpesaSubmissions.parsedAmount,
            status: mpesaSubmissions.status,
            rejectionReason: mpesaSubmissions.rejectionReason,
            createdAt: mpesaSubmissions.createdAt,
          })
          .from(mpesaSubmissions)
          .where(
            and(
              eq(mpesaSubmissions.agencyId, link.agencyId),
              eq(mpesaSubmissions.tenantId, tenantId)
            )
          )
          .orderBy(desc(mpesaSubmissions.createdAt))
          .limit(40)
      : [];

  const evictionRows =
    role === "landlord" && permissions.evictions && plotIds.length
      ? await db
          .select()
          .from(evictionNotices)
          .where(
            and(
              eq(evictionNotices.agencyId, link.agencyId),
              inArray(evictionNotices.plotId, plotIds),
              inArray(evictionNotices.status, ["draft", "sent", "escalated"])
            )
          )
          .orderBy(desc(evictionNotices.issueDate))
          .limit(50)
      : [];

  // Notices to Vacate in flight: landlords see every open notice on their
  // plots (the "Active notices to vacate" panel); a tenant sees only their own.
  const vacateScope =
    role === "tenant" && tenantId
      ? and(
          eq(vacateNotices.agencyId, link.agencyId),
          eq(vacateNotices.tenantId, tenantId)
        )
      : role === "landlord" && plotIds.length
        ? and(
            eq(vacateNotices.agencyId, link.agencyId),
            inArray(vacateNotices.plotId, plotIds)
          )
        : undefined;
  const vacateRows = vacateScope
    ? await db
        .select()
        .from(vacateNotices)
        .where(vacateScope)
        .orderBy(desc(vacateNotices.createdAt))
        .limit(50)
    : [];
  const TERMINAL_VACATE_STATUSES = new Set(["cancelled", "withdrawn", "completed", "vacated"]);
  const activeVacateRows = vacateRows.filter(
    (row) => !TERMINAL_VACATE_STATUSES.has((row.status || "").toLowerCase())
  );

  const maintenanceScope =
    role === "tenant" && tenantId
      ? and(
          eq(maintenanceRequests.agencyId, link.agencyId),
          eq(maintenanceRequests.tenantId, tenantId)
        )
      : role === "caretaker" && link.plotId
        ? and(
            eq(maintenanceRequests.agencyId, link.agencyId),
            eq(maintenanceRequests.plotId, link.plotId)
          )
        : plotIds.length
          ? and(
              eq(maintenanceRequests.agencyId, link.agencyId),
              inArray(maintenanceRequests.plotId, plotIds)
            )
          : undefined;

  const maintenanceRows = maintenanceScope
    ? await db
        .select()
        .from(maintenanceRequests)
        .where(maintenanceScope)
        .orderBy(desc(maintenanceRequests.createdAt))
        .limit(60)
    : [];

  // Fundi names for the tickets above (one query for the whole payload).
  const vendorRows = maintenanceRows.length
    ? await db
        .select({ id: vendors.id, name: vendors.name, trade: vendors.trade })
        .from(vendors)
        .where(eq(vendors.workspaceId, link.agencyId))
    : [];
  const vendorById = new Map(vendorRows.map((row) => [row.id, row]));

  const tenantNameById = new Map(tenantRows.map((row) => [row.id, row.fullName]));
  const tenantUnitById = new Map(tenantRows.map((row) => [row.id, row.unitNumber]));

  const tenantByPlot = new Map<string, Awaited<ReturnType<typeof withNetWater>>>();
  const netTenants = await withNetWater(link.agencyId, tenantRows);
  const waterDetails =
    role === "tenant" ? await waterBillDetails(link.agencyId, netTenants) : new Map();
  for (const tenant of netTenants) {
    const bucket = tenantByPlot.get(tenant.plotId) ?? [];
    bucket.push(tenant);
    tenantByPlot.set(tenant.plotId, bucket);
  }

  const paymentsByPlot = new Map<string, typeof paymentRows>();
  for (const payment of paymentRows) {
    if (isVoidedPayment(payment)) continue;
    const bucket = paymentsByPlot.get(payment.plotId) ?? [];
    bucket.push(payment);
    paymentsByPlot.set(payment.plotId, bucket);
  }

  const portalPlots: PortalPlotSummary[] = plotRows.map((plot) => {
    const isTenantView = role === "tenant";
    const terms = resolvePlotTerms(plot, agency);
    // Former tenants stay on the agency's books, not on staff and landlord lists.
    const plotTenants = (tenantByPlot.get(plot.id) ?? []).filter(
      (tenant) => isTenantView || tenant.status !== "vacated"
    );
    const activeTenants = plotTenants.filter(
      (tenant) => tenant.status === "active" || tenant.status === "notice"
    );
    const totalUnits = isTenantView
      ? plotTenants.length
      : Math.max(toNumber(plot.totalUnits), activeTenants.length);
    const occupiedUnits = isTenantView ? plotTenants.length : activeTenants.length;

    const roster: PortalRosterEntry[] = plotTenants.map((tenant) => {
      const currentBill = toNumber(tenant.currentWaterBill);
      const arrears = toNumber(tenant.waterArrears);
      const entry: PortalRosterEntry = {
        tenantId: tenant.id,
        unitNumber: tenant.unitNumber,
        fullName: tenant.fullName,
        phone: tenant.phone,
        status: tenant.status,
        moveInDate: tenant.moveInDate,
        waterBillingMonth: tenant.waterBillingMonth,
        currentWaterBill: currentBill,
        waterArrears: arrears,
        waterDue: currentBill + arrears,
      };
      if (includeFinancials || isTenantView) {
        entry.monthlyRent = toNumber(tenant.monthlyRent);
        entry.arrearsBroughtForward = toNumber(tenant.arrearsBroughtForward);
        entry.depositAmount = depositOnFile(
          tenant.depositAmount,
          depositByTenant.get(tenant.id) ?? 0
        );
      }
      if (isTenantView) {
        const paysWater = (plot.waterResponsibility || "tenant") === "tenant";
        const billedPower =
          (plot.powerResponsibility || "tenant") === "tenant" &&
          !isPrepaidPowerMode(effectivePowerMode(plot.powerMode, tenant.powerModeOverride));
        entry.payable = buildTotalPayable({
          monthlyRent: toNumber(tenant.monthlyRent),
          arrearsBroughtForward: Math.max(0, toNumber(tenant.arrearsBroughtForward)),
          lockoutPenalty: tenant.lockoutActive
            ? Math.max(0, toNumber(tenant.lockoutPenaltyDue) || 1000)
            : 0,
          rentPaid: (paymentsByPlot.get(plot.id) ?? [])
            .filter((payment) => payment.tenantId === tenant.id && payment.billingPeriod === month)
            .reduce((sum, payment) => sum + rentCredit(payment), 0),
          waterCurrent: paysWater ? currentBill : 0,
          waterArrears: paysWater ? arrears : 0,
          waterCredit: paysWater ? tenant.waterCredit : 0,
          waterBill: waterDetails.get(tenant.id),
          powerDue: billedPower
            ? toNumber(tenant.currentPowerBill) + toNumber(tenant.powerArrears)
            : 0,
        });
        entry.waterCredit = paysWater ? tenant.waterCredit : 0;
        entry.waterBalance = entry.payable.waterBalance;
        entry.rentBalance = entry.payable.rentBalance;
        entry.waterBillingMode =
          tenant.waterCurrentMode === "metered" || tenant.waterCurrentMode === "direct"
            ? tenant.waterCurrentMode
            : effectiveWaterEntryMode(plot.waterBillingMode, tenant.waterBillingModeOverride);
      }
      return entry;
    });

    const summary: PortalPlotSummary = {
      plotId: plot.id,
      name: plot.name,
      code: plot.code,
      location: plot.location,
      landlordName: isTenantView ? "" : plot.landlordName,
      // The caretaker IS the tenant's plot contact ("call the caretaker"), and
      // a tenant payload only ever contains their own plot — so name + phone
      // are safe (and required) in the tenant view too.
      caretakerName: plot.caretakerName,
      caretakerPhone: plot.caretakerPhone,
      houseRules: sanitizeMultilineText(plot.houseRules ?? "", 3000),
      announcements: sanitizeMultilineText(plot.announcements ?? "", 2000),
      totalUnits,
      occupiedUnits,
      vacantUnits: isTenantView ? 0 : Math.max(0, totalUnits - occupiedUnits),
      occupancyRate:
        totalUnits > 0 ? Math.round((occupiedUnits / totalUnits) * 100) : 0,
      roster,
      rentDueDay: ordinal(terms.rentDueDay),
      rentDueDate: tenantRentDueDate(month, terms, isTenantView ? plotTenants[0]?.moveInDate : ""),
      payTo: payToLabel(agency, plot),
    };

    if (includeFinancials || isTenantView) {
      const plotPayments = paymentsByPlot.get(plot.id) ?? [];
      const currentMonthPayments = isTenantView
        ? plotPayments.filter((p) => p.billingPeriod === month)
        : plotPayments;
      const rentDue = (isTenantView ? plotTenants : activeTenants).reduce(
        (sum, tenant) =>
          sum + toNumber(tenant.monthlyRent) + toNumber(tenant.arrearsBroughtForward),
        0
      );
      const rentCollected = currentMonthPayments.reduce(
        (sum, payment) => sum + rentCredit(payment),
        0
      );

      summary.financials = {
        billingPeriod: month,
        rentDue,
        rentCollected,
        // Rent that is not overdue yet is not arrears.
        rentArrears: (isTenantView ? plotTenants : activeTenants).reduce((sum, tenant) => {
          const paid = currentMonthPayments
            .filter((p) => p.tenantId === tenant.id && p.billingPeriod === month)
            .reduce((total, p) => total + rentCredit(p), 0);
          const late = rentIsOverdue(tenantRentDueDate(month, terms, tenant.moveInDate), terms, eatDateISO());
          const owed = toNumber(tenant.arrearsBroughtForward) + (late ? toNumber(tenant.monthlyRent) : 0);
          return sum + Math.max(0, owed - paid);
        }, 0),
        waterDue: (isTenantView ? plotTenants : activeTenants).reduce(
          (sum, tenant) =>
            sum + toNumber(tenant.currentWaterBill) + toNumber(tenant.waterArrears),
          0
        ),
        payments: plotPayments.map((payment) => ({
          id: payment.id,
          tenantName: tenantNameById.get(payment.tenantId) ?? "Tenant",
          unitNumber: tenantUnitById.get(payment.tenantId) ?? "",
          amount: toNumber(payment.amount),
          paymentDate: payment.paymentDate,
          billingPeriod: payment.billingPeriod,
          paymentMethod: payment.paymentMethod,
          mpesaCode: payment.mpesaCode,
          transactionTime: decodeTransactionMeta(payment.stageReceiptJson).transactionTime,
          transactionAt: decodeTransactionMeta(payment.stageReceiptJson).transactionAt,
          payerName: decodeTransactionMeta(payment.stageReceiptJson).payerName,
          approvalStage: payment.approvalStage,
          approvalStatus: payment.approvalStatus,
          approvedAt: payment.approvedAt,
          approvedByName: payment.approvedByName,
          verificationCode: payment.verificationCode,
          rentAmount: toNumber(payment.rentAmount),
          waterAmount: toNumber(payment.waterAmount),
          powerAmount: toNumber(payment.powerAmount),
          depositAmount: depositCredit(payment),
          chargeLabel: chargeLabel(payment),
        })),
      };
    }

    return summary;
  });

  const allRoster = portalPlots.flatMap((plot) => plot.roster);
  const totalUnits = portalPlots.reduce((sum, plot) => sum + plot.totalUnits, 0);
  const occupiedUnits = portalPlots.reduce((sum, plot) => sum + plot.occupiedUnits, 0);

  // Maintenance rows carry their photo payloads + workflow inside the
  // description envelope. The portal payload strips the envelope (so base64
  // photos never bloat every refresh) and exposes photo ids instead — the
  // bytes are served by the token-scoped maintenance-photos endpoint.
  const plotById = new Map(plotRows.map((plot) => [plot.id, plot]));

  const toMaintenanceEntry = (row: (typeof maintenanceRows)[number]): PortalMaintenanceEntry => {
    const { text, meta } = decodeMeta(row.description);
    const photoIds = (meta?.photos ?? []).map((photo) => photo.id).filter(Boolean);
    const rules = effectiveRepairRules(plotById.get(row.plotId) ?? null, agency);
    const settlementMode =
      normalizeRepairSettlementMode(row.settlementMode) ?? rules.repairSettlementMode;
    const approvalStatus = isLandlordApprovalStatus(row.landlordApprovalStatus)
      ? row.landlordApprovalStatus
      : "pending";
    const vendor = row.vendorId ? vendorById.get(row.vendorId) : undefined;
    return {
      id: row.id,
      title: row.title,
      description: text,
      priority: row.priority,
      status: row.status,
      unitNumber: row.unitNumber,
      reportedByName: row.reportedByName,
      createdAt: row.createdAt.toISOString(),
      resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : "",
      category: meta?.category ?? "",
      photoCount: photoIds.length,
      photoIds,
      landlordApprovalStatus: approvalStatus,
      landlordApprovalLabel: landlordApprovalStatusLabel(approvalStatus),
      settlementMode,
      settlementLabel: repairSettlementModeLabel(settlementMode),
      canDecide:
        role === "landlord" &&
        permissions.maintenance &&
        approvalStatus === "pending" &&
        row.status !== "resolved",
      vendorName: vendor?.name ?? "",
      estimatedCostKes:
        row.estimatedCostKes === null ? null : Number(row.estimatedCostKes),
      actualCostKes: row.actualCostKes === null ? null : Number(row.actualCostKes),
      rentCollectionLabel: rentCollectionModeLabel(rules.rentCollectionMode),
      effectiveSettlementLabel: repairSettlementModeLabel(rules.repairSettlementMode),
    };
  };

  const plotNameById = new Map(plotRows.map((plot) => [plot.id, plot.name]));
  const activeVacateNotices: PortalVacateEntry[] = activeVacateRows.map((row) => {
    const { text, meta } = decodeMeta(row.reason);
    return {
      id: row.id,
      reference: meta?.vacate?.reference ?? "",
      tenantId: row.tenantId,
      tenantName: tenantNameById.get(row.tenantId) ?? "",
      unitNumber: tenantUnitById.get(row.tenantId) ?? "",
      plotName: plotNameById.get(row.plotId) ?? "",
      noticeDate: row.noticeDate,
      vacateDate: row.vacateDate,
      reason: text,
      refundMpesaNumber: meta?.vacate?.refundMpesaNumber ?? "",
      status: row.status,
      initiatedBy: row.initiatedBy,
      arrearsSnapshot: toNumber(row.arrearsSnapshot),
      checklist: meta?.vacate?.checklist ?? {
        keysReturned: "pending",
        inspection: "pending",
        finalWater: "pending",
        refundStatus: "pending",
      },
      createdAt: row.createdAt.toISOString(),
    };
  });

  const totals = {
    totalUnits,
    occupiedUnits,
    vacantUnits: Math.max(0, totalUnits - occupiedUnits),
    occupancyRate: totalUnits > 0 ? Math.round((occupiedUnits / totalUnits) * 100) : 0,
    rentDue: portalPlots.reduce((sum, plot) => sum + (plot.financials?.rentDue ?? 0), 0),
    rentCollected: portalPlots.reduce(
      (sum, plot) => sum + (plot.financials?.rentCollected ?? 0),
      0
    ),
    rentArrears: portalPlots.reduce(
      (sum, plot) => sum + (plot.financials?.rentArrears ?? 0),
      0
    ),
    waterDue: allRoster.reduce((sum, entry) => sum + entry.waterDue, 0),
  };

  return {
    role,
    permissions,
    recipient: { name: link.recipientName, phone: link.recipientPhone },
    agency: {
      id: agency.id,
      name: agency.name,
      displayName: agency.displayName,
      phone: agency.phone,
      email: agency.email,
      address: agency.address,
      paybillNumber: agency.paybillNumber,
      businessRegNo: agency.businessRegNo,
      kraPin: agency.kraPin,
      contactEmail: agency.contactEmail,
      registeredAddress: agency.registeredAddress,
      accountingYearEnd: agency.accountingYearEnd,
      showPoweredBy: agency.showPoweredBy,
    },
    billingPeriod: month,
    generatedAt: new Date().toISOString(),
    accessCount: link.accessCount,
    lastAccessedAt: link.lastAccessedAt ? link.lastAccessedAt.toISOString() : "",
    plots: portalPlots,
    totals,
    activeEvictions: evictionRows.map((notice) => ({
      noticeRef: notice.noticeRef,
      tenantName: tenantNameById.get(notice.tenantId) ?? "Tenant",
      unitNumber: notice.unitNumber,
      breachCategory: notice.breachCategory,
      issueDate: notice.issueDate,
      vacateDate: notice.vacateDate,
      status: notice.status,
      arrearsSnapshot: toNumber(notice.arrearsSnapshot),
    })),
    activeVacateNotices,
    ...(role === "tenant" && tenantId
      ? { noticePeriodDays: await noticePeriodDaysForTenant(link.agencyId, tenantId) }
      : {}),
    openMaintenance: maintenanceRows
      .filter((row) => row.status !== "resolved")
      .map(toMaintenanceEntry),
    maintenance: maintenanceRows.map(toMaintenanceEntry),
    ...(role === "tenant"
      ? {
          pendingPayments: pendingPaymentsRows.map((row) => ({
            id: row.id,
            mpesaCode: row.mpesaCode,
            parsedAmount: toNumber(row.parsedAmount),
            status: row.status,
            rejectionReason: row.rejectionReason,
            createdAt: row.createdAt.toISOString(),
          })),
        }
      : {}),
  };
}
