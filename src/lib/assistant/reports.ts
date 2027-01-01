import { db } from "@/db";
import { maintenanceRequests, plotExpenses, portalAccessLinks } from "@/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { formatKES, formatPeriodLabel } from "@/lib/format";
import { isOccupiedTenantStatus } from "@/lib/unit-key";
import type { TenantLedgerItem, WorkspacePayload } from "@/lib/types";

/**
 * Report builders for the assistant tools.
 *
 * Every function here takes a `WorkspacePayload` that was ALREADY scoped by
 * `getWorkspacePayload(period, agencyId, scope)`. That matters: the payload
 * loader is the single place that knows how to restrict an admin to one
 * workspace, a landlord to their own plots and a tenant to one tenancy. These
 * builders only summarise what they are handed, so a scoping bug can only
 * happen in one well-tested place instead of six tools.
 */

const pct = (part: number, whole: number): number =>
  whole <= 0 ? 0 : Math.round((part / whole) * 100);

export interface TenantInvoiceReport {
  found: boolean
  tenantName: string;
  plotName: string;
  unitNumber: string;
  monthlyRent: number;
  waterBill: number;
  waterArrears: number;
  waterTotalDue: number;
  rentBilled: number;
  rentPaid: number;
  rentBalance: number;
  waterBalance: number;
  totalPayable: number;
  lines: Array<{ label: string; amount: number }>;
  status: string;
  payments: Array<{
    id: string;
    amount: number;
    mpesaCode: string;
    paymentDate: string;
    billingPeriod: string;
    receiptPath: string;
  }>;
  latestReceiptPath: string;
  /** `/portal/tenant/<token>` when a live link exists, else the houses page. */
  portalPath: string;
  period: string;
  periodLabel: string;
}

/** Finds the tenant row for a verified identity inside the scoped payload. */
export function findTenantInPayload(
  payload: WorkspacePayload,
  tenantId: string
): TenantLedgerItem | null {
  if (!tenantId) return null;
  return payload.tenants.find((t) => t.id === tenantId) ?? null;
}

/** Builds the tenant invoice/receipt report. `tenantId` must already be scoped. */
export async function buildTenantInvoiceReport(input: {
  payload: WorkspacePayload;
  tenantId: string;
}): Promise<TenantInvoiceReport> {
  const { payload, tenantId } = input;
  const tenant = findTenantInPayload(payload, tenantId);

  if (!tenant) {
    return {
      found: false,
      tenantName: "",
      plotName: "",
      unitNumber: "",
      monthlyRent: 0,
      waterBill: 0,
      waterArrears: 0,
      waterTotalDue: 0,
      rentBilled: 0,
      rentPaid: 0,
      rentBalance: 0,
      waterBalance: 0,
      totalPayable: 0,
      lines: [],
      status: "",
      payments: [],
      latestReceiptPath: "",
      portalPath: "",
      period: payload.billingPeriod,
      periodLabel: formatPeriodLabel(payload.billingPeriod),
    };
  }

  // Only this tenant's own payments, newest first, capped so the reply stays
  // WhatsApp-sized.
  const payments = payload.payments
    .filter((p) => p.tenantId === tenant.id)
    .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate))
    .slice(0, 5)
    .map((p) => ({
      id: p.id,
      amount: p.amount,
      mpesaCode: p.mpesaCode,
      paymentDate: p.paymentDate,
      billingPeriod: p.billingPeriod,
      receiptPath: `/print/receipt/${p.id}`,
    }));

  const portalPath = await tenantPortalPath(payload.agency.id, tenant.id);

  return {
    found: true,
    tenantName: tenant.fullName,
    plotName: tenant.plotName,
    unitNumber: tenant.unitNumber,
    monthlyRent: tenant.monthlyRent,
    waterBill: tenant.currentWaterBill,
    waterArrears: tenant.waterArrears,
    waterTotalDue: tenant.waterTotalDue,
    rentBilled: tenant.expectedForPeriod,
    rentPaid: tenant.paidForPeriod,
    rentBalance: tenant.balanceForPeriod,
    waterBalance: tenant.payable?.waterBalance ?? tenant.waterTotalDue,
    totalPayable: tenant.payable?.total ?? tenant.balanceForPeriod + tenant.waterTotalDue,
    lines: (tenant.payable?.lines ?? []).map((l) => ({
      label: l.label,
      amount: l.amount,
    })),
    status: tenant.paymentStatus,
    payments,
    latestReceiptPath: payments[0]?.receiptPath ?? "",
    portalPath,
    period: payload.billingPeriod,
    periodLabel: formatPeriodLabel(payload.billingPeriod),
  };
}

/** Resolves a live tenant portal link, or "" when none is active. */
async function tenantPortalPath(agencyId: string, tenantId: string): Promise<string> {
  const [link] = await db
    .select({ token: portalAccessLinks.token })
    .from(portalAccessLinks)
    .where(
      and(
        eq(portalAccessLinks.agencyId, agencyId),
        eq(portalAccessLinks.role, "tenant"),
        eq(portalAccessLinks.tenantId, tenantId),
        eq(portalAccessLinks.isActive, true),
        eq(portalAccessLinks.revokedAt, ""),
        sql`${portalAccessLinks.token} <> ''`
      )
    )
    .limit(1);
  return link?.token ? `/portal/tenant/${link.token}` : "";
}

export interface PlotBreakdown {
  plotId: string;
  plotName: string;
  landlordName: string;
  units: number;
  occupied: number;
  vacant: number;
  occupancyPct: number;
  billed: number;
  collected: number;
  balance: number;
  collectionRate: number;
  arrearsTenants: number;
}

export interface LandlordReport {
  found: boolean;
  landlordName: string;
  plotCount: number;
  plotNames: string[];
  totalUnits: number;
  occupiedUnits: number;
  vacantUnits: number;
  occupancyPct: number;
  rentBilled: number;
  rentCollected: number;
  collectionRate: number;
  arrears: number;
  commission: number;
  netPayout: number;
  commissionReceivable: number;
  expenses: number;
  tenantsInArrears: Array<{
    tenantName: string;
    plotName: string;
    unitNumber: string;
    balance: number;
  }>;
  remittances: Array<{
    billingPeriod: string;
    netRemitted: number;
    status: string;
    remittanceDate: string;
  }>;
  perPlot: PlotBreakdown[];
  portalPath: string;
  period: string;
  periodLabel: string;
}

/**
 * Landlord statement, strictly limited to plots registered to that landlord
 * inside the already-scoped payload.
 */
export async function buildLandlordReport(input: {
  payload: WorkspacePayload;
  landlordName: string;
}): Promise<LandlordReport> {
  const { payload } = input;
  const target = input.landlordName.trim().toLowerCase();

  const myPlots = payload.plots.filter(
    (p) => p.landlordName.trim().toLowerCase() === target
  );
  const empty: LandlordReport = {
    found: false,
    landlordName: input.landlordName,
    plotCount: 0,
    plotNames: [],
    totalUnits: 0,
    occupiedUnits: 0,
    vacantUnits: 0,
    occupancyPct: 0,
    rentBilled: 0,
    rentCollected: 0,
    collectionRate: 0,
    arrears: 0,
    commission: 0,
    netPayout: 0,
    commissionReceivable: 0,
    expenses: 0,
    tenantsInArrears: [],
    remittances: [],
    perPlot: [],
    portalPath: "",
    period: payload.billingPeriod,
    periodLabel: formatPeriodLabel(payload.billingPeriod),
  };
  if (myPlots.length === 0) return empty;

  const plotIds = new Set(myPlots.map((p) => p.id));
  const myTenants = payload.tenants.filter((t) => plotIds.has(t.plotId));

  const totalUnits = myPlots.reduce((sum, p) => sum + (p.totalUnits || 0), 0);
  const occupiedUnits = myTenants.filter((t) => isOccupiedTenantStatus(t.status)).length;

  const perPlot: PlotBreakdown[] = myPlots.map((plot) => {
    const tenants = myTenants.filter((t) => t.plotId === plot.id);
    const occupied = tenants.filter((t) => isOccupiedTenantStatus(t.status)).length;
    const billed = tenants.reduce((s, t) => s + t.expectedForPeriod, 0);
    const collected = tenants.reduce((s, t) => s + t.paidForPeriod, 0);
    const balance = tenants.reduce((s, t) => s + Math.max(0, t.balanceForPeriod), 0);
    const units = plot.totalUnits || occupied;
    return {
      plotId: plot.id,
      plotName: plot.name,
      landlordName: plot.landlordName,
      units,
      occupied,
      vacant: Math.max(0, units - occupied),
      occupancyPct: pct(occupied, units),
      billed,
      collected,
      balance,
      collectionRate: pct(collected, billed),
      arrearsTenants: tenants.filter((t) => t.balanceForPeriod > 0).length,
    };
  });

  const rentBilled = perPlot.reduce((s, p) => s + p.billed, 0);
  const rentCollected = perPlot.reduce((s, p) => s + p.collected, 0);
  const arrears = perPlot.reduce((s, p) => s + p.balance, 0);

  const summary = payload.landlordsSummary.find(
    (l) => l.landlordName.trim().toLowerCase() === target
  );

  // Approved expenses for this period on this landlord's plots only.
  const expenseRows = await db
    .select({ amount: plotExpenses.amount })
    .from(plotExpenses)
    .where(
      and(
        eq(plotExpenses.agencyId, payload.agency.id),
        eq(plotExpenses.billingPeriod, payload.billingPeriod),
        eq(plotExpenses.status, "approved"),
        inArray(plotExpenses.plotId, [...plotIds])
      )
    );
  const expenses = expenseRows.reduce((s, r) => s + Number(r.amount ?? 0), 0);

  const remittances = payload.remittances
    .filter((r) => r.landlordName.trim().toLowerCase() === target)
    .sort((a, b) => b.billingPeriod.localeCompare(a.billingPeriod))
    .slice(0, 4)
    .map((r) => ({
      billingPeriod: r.billingPeriod,
      netRemitted: r.netRemitted,
      status: r.status,
      remittanceDate: r.remittanceDate,
    }));

  return {
    found: true,
    landlordName: myPlots[0]?.landlordName || input.landlordName,
    plotCount: myPlots.length,
    plotNames: myPlots.map((p) => p.name),
    totalUnits,
    occupiedUnits,
    vacantUnits: Math.max(0, totalUnits - occupiedUnits),
    occupancyPct: pct(occupiedUnits, totalUnits),
    rentBilled,
    rentCollected,
    collectionRate: pct(rentCollected, rentBilled),
    arrears,
    commission: summary?.commissionAmount ?? 0,
    netPayout: summary?.netLandlordPayable ?? 0,
    commissionReceivable: summary?.commissionReceivable ?? 0,
    expenses,
    tenantsInArrears: myTenants
      .filter((t) => t.balanceForPeriod > 0)
      .sort((a, b) => b.balanceForPeriod - a.balanceForPeriod)
      .slice(0, 6)
      .map((t) => ({
        tenantName: t.fullName,
        plotName: t.plotName,
        unitNumber: t.unitNumber,
        balance: t.balanceForPeriod,
      })),
    remittances,
    perPlot,
    portalPath: await landlordPortalPath(payload.agency.id, myPlots[0].landlordName),
    period: payload.billingPeriod,
    periodLabel: formatPeriodLabel(payload.billingPeriod),
  };
}

async function landlordPortalPath(agencyId: string, landlordName: string): Promise<string> {
  const [link] = await db
    .select({ token: portalAccessLinks.token })
    .from(portalAccessLinks)
    .where(
      and(
        eq(portalAccessLinks.agencyId, agencyId),
        eq(portalAccessLinks.role, "landlord"),
        eq(portalAccessLinks.recipientName, landlordName),
        eq(portalAccessLinks.isActive, true),
        eq(portalAccessLinks.revokedAt, ""),
        sql`${portalAccessLinks.token} <> ''`
      )
    )
    .limit(1);
  return link?.token ? `/portal/landlord/${link.token}` : "";
}

export interface AgentPortfolioReport {
  agencyName: string;
  plotCount: number;
  plotNames: string[];
  totalUnits: number;
  occupiedUnits: number;
  vacantUnits: number;
  occupancyPct: number;
  rentBilled: number;
  rentCollected: number;
  collectionRate: number;
  arrears: number;
  arrearsTenants: number;
  commission: number;
  netLandlordPayable: number;
  pendingRemittances: number;
  pendingRemittanceValue: number;
  unreviewedMpesa: number;
  openMaintenance: number;
  approvedExpenses: number;
  perPlot: PlotBreakdown[];
  period: string;
  periodLabel: string;
}

/**
 * Whole-workspace portfolio. `payload` must come from `getWorkspacePayload`
 * with role `admin`; otherwise the caller gets a landlord/tenant subset and
 * these totals would be a lie — so tools gate this behind
 * `canSeeAgencyPortfolio` before calling.
 */
export async function buildAgentPortfolioReport(
  payload: WorkspacePayload
): Promise<AgentPortfolioReport> {
  const plotIds = payload.plots.map((p) => p.id);
  const occupiedTenants = payload.tenants.filter((t) =>
    isOccupiedTenantStatus(t.status)
  );

  const perPlot: PlotBreakdown[] = payload.plots.map((plot) => {
    const tenants = payload.tenants.filter((t) => t.plotId === plot.id);
    const occupied = tenants.filter((t) => isOccupiedTenantStatus(t.status)).length;
    const billed = tenants.reduce((s, t) => s + t.expectedForPeriod, 0);
    const collected = tenants.reduce((s, t) => s + t.paidForPeriod, 0);
    const balance = tenants.reduce((s, t) => s + Math.max(0, t.balanceForPeriod), 0);
    const units = plot.totalUnits || occupied;
    return {
      plotId: plot.id,
      plotName: plot.name,
      landlordName: plot.landlordName,
      units,
      occupied,
      vacant: Math.max(0, units - occupied),
      occupancyPct: pct(occupied, units),
      billed,
      collected,
      balance,
      collectionRate: pct(collected, billed),
      arrearsTenants: tenants.filter((t) => t.balanceForPeriod > 0).length,
    };
  });

  const rentBilled = perPlot.reduce((s, p) => s + p.billed, 0);
  const rentCollected = perPlot.reduce((s, p) => s + p.collected, 0);
  const arrears = perPlot.reduce((s, p) => s + p.balance, 0);
  const totalUnits = perPlot.reduce((s, p) => s + p.units, 0);

  const unreviewedMpesa = payload.mpesaSubmissions.filter(
    (m) => m.status === "pending_approval"
  ).length;

  const openMaintenanceRows = plotIds.length
    ? await db
        .select({ count: sql<number>`count(*)::int` })
        .from(maintenanceRequests)
        .where(
          and(
            eq(maintenanceRequests.agencyId, payload.agency.id),
            inArray(maintenanceRequests.plotId, plotIds),
            inArray(maintenanceRequests.status, ["open", "in_progress"])
          )
        )
    : [{ count: 0 }];

  const expenseRows = plotIds.length
    ? await db
        .select({ amount: plotExpenses.amount })
        .from(plotExpenses)
        .where(
          and(
            eq(plotExpenses.agencyId, payload.agency.id),
            eq(plotExpenses.billingPeriod, payload.billingPeriod),
            eq(plotExpenses.status, "approved"),
            inArray(plotExpenses.plotId, plotIds)
          )
        )
    : [];

  const pending = payload.remittances.filter(
    (r) => r.status !== "paid" && r.status !== "remitted"
  );

  return {
    agencyName: payload.agency.name,
    plotCount: payload.plots.length,
    plotNames: payload.plots.map((p) => p.name),
    totalUnits,
    occupiedUnits: occupiedTenants.length,
    vacantUnits: Math.max(0, totalUnits - occupiedTenants.length),
    occupancyPct: pct(occupiedTenants.length, totalUnits),
    rentBilled,
    rentCollected,
    collectionRate: pct(rentCollected, rentBilled),
    arrears,
    arrearsTenants: payload.tenants.filter((t) => t.balanceForPeriod > 0).length,
    commission: payload.kpis.managementCommission,
    netLandlordPayable: payload.kpis.netLandlordPayable,
    pendingRemittances: pending.length,
    pendingRemittanceValue: pending.reduce((s, r) => s + r.netRemitted, 0),
    unreviewedMpesa,
    openMaintenance: openMaintenanceRows[0]?.count ?? 0,
    approvedExpenses: expenseRows.reduce((s, r) => s + Number(r.amount ?? 0), 0),
    perPlot,
    period: payload.billingPeriod,
    periodLabel: formatPeriodLabel(payload.billingPeriod),
  };
}

/** Renders a tenant report as WhatsApp-friendly text. */
export function renderTenantReport(r: TenantInvoiceReport): string {
  if (!r.found) return "I could not find an active tenancy on that account.";
  const lines = [
    `*${r.tenantName}* — ${r.plotName}, Unit ${r.unitNumber}`,
    `Period: ${r.periodLabel}`,
    "",
    `Rent: ${formatKES(r.monthlyRent)}/month`,
    `Rent billed: ${formatKES(r.rentBilled)}`,
    `Paid: ${formatKES(r.rentPaid)}`,
    `Rent balance: ${formatKES(Math.max(0, r.rentBalance))}`,
  ];
  if (r.waterTotalDue > 0) {
    lines.push(
      `Water: ${formatKES(r.waterBill)} current${r.waterArrears > 0 ? ` + ${formatKES(r.waterArrears)} arrears` : ""}`
    );
  }
  lines.push(`*Total due: ${formatKES(Math.max(0, r.totalPayable))}*`);
  if (r.payments.length) {
    lines.push("", "Recent payments:");
    for (const p of r.payments.slice(0, 3)) {
      lines.push(
        `• ${formatKES(p.amount)} — ${p.mpesaCode || "on file"} (${p.paymentDate}) → ${p.receiptPath}`
      );
    }
  }
  if (r.portalPath) lines.push("", `Portal: ${r.portalPath}`);
  return lines.join("\n");
}

/** Renders a landlord statement as WhatsApp-friendly text. */
export function renderLandlordReport(r: LandlordReport): string {
  if (!r.found) return "I could not find any plots registered to that landlord.";
  const lines = [
    `*${r.landlordName}* — ${r.periodLabel}`,
    `${r.plotCount} plot${r.plotCount === 1 ? "" : "s"}: ${r.plotNames.join(", ")}`,
    "",
    `Occupancy: ${r.occupiedUnits}/${r.totalUnits} units (${r.occupancyPct}%)`,
    `Billed: ${formatKES(r.rentBilled)}`,
    `Collected: ${formatKES(r.rentCollected)} (${r.collectionRate}%)`,
    `Arrears: ${formatKES(r.arrears)}`,
    `Expenses: ${formatKES(r.expenses)}`,
    `Commission: ${formatKES(r.commission)}`,
    `*Net payout: ${formatKES(r.netPayout)}*`,
  ];
  if (r.tenantsInArrears.length) {
    lines.push("", "Tenants in arrears:");
    for (const t of r.tenantsInArrears.slice(0, 5)) {
      lines.push(`• ${t.tenantName} (${t.plotName} U${t.unitNumber}) — ${formatKES(t.balance)}`);
    }
  }
  if (r.portalPath) lines.push("", `Portal: ${r.portalPath}`);
  return lines.join("\n");
}

/** Renders the agency portfolio report as WhatsApp-friendly text. */
export function renderAgentReport(r: AgentPortfolioReport): string {
  const lines = [
    `*${r.agencyName}* — ${r.periodLabel}`,
    `${r.plotCount} plots · ${r.totalUnits} units · ${r.occupancyPct}% occupied`,
    "",
    `Billed: ${formatKES(r.rentBilled)}`,
    `Collected: ${formatKES(r.rentCollected)} (${r.collectionRate}%)`,
    `Arrears: ${formatKES(r.arrears)} across ${r.arrearsTenants} tenant${r.arrearsTenants === 1 ? "" : "s"}`,
    `Commission earned: ${formatKES(r.commission)}`,
    `Pending payouts: ${r.pendingRemittances} (${formatKES(r.pendingRemittanceValue)})`,
    `Unreviewed M-Pesa: ${r.unreviewedMpesa}`,
    `Open maintenance: ${r.openMaintenance}`,
  ];
  if (r.perPlot.length) {
    lines.push("", "By plot:");
    for (const p of r.perPlot.slice(0, 8)) {
      lines.push(
        `• ${p.plotName}: ${p.occupied}/${p.units} occ · ${formatKES(p.collected)}/${formatKES(p.billed)}`
      );
    }
  }
  return lines.join("\n");
}
