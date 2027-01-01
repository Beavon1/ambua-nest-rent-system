/**
 * Landlord portfolio digest for inbound WhatsApp replies.
 *
 * When a registered landlord texts the agency number, the webhook replies with
 * the same numbers their Landlord Portal shows: occupancy, rent collected vs
 * due, arrears, water due, pending approvals, a plot-by-plot breakdown and
 * the link to their private portal.
 *
 * Everything is computed from the same tables `buildPortalPayload` reads, so
 * the WhatsApp summary and the portal can never disagree.
 */
import { withNetWater } from "./water-balance";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { payments, plots, portalAccessLinks, tenants } from "@/db/schema";
import { rentCredit } from "./payment-allocation";
import { parsePlotIds } from "./portal-links";
import { collectPlotSubmissions, landlordQueue } from "./portal-submissions-server";
import { currentBillingMonth } from "./portal-link-server";
import { formatKES, formatPeriodLabel } from "./format";
import { normalizeKenyanPhone, samePhone } from "./phone";
import { isOccupiedTenantStatus } from "./unit-key";

export interface LandlordPhoneMatch {
  landlordName: string;
  plotIds: string[];
}

export interface LandlordPlotLine {
  name: string;
  occupiedUnits: number;
  totalUnits: number;
  rentCollected: number;
  rentArrears: number;
  waterDue: number;
}

export interface LandlordPortfolioSummary {
  landlordName: string;
  billingPeriod: string;
  totals: {
    totalUnits: number;
    occupiedUnits: number;
    occupancyRate: number;
    rentDue: number;
    rentCollected: number;
    rentArrears: number;
    waterDue: number;
    pendingApprovals: number;
  };
  plots: LandlordPlotLine[];
  portalToken: string;
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Matches a sender's normalized phone (+254… / 07…) to a registered landlord.
 *
 * A phone hit on any property identifies the landlord, and the portfolio then
 * covers EVERY agency plot carrying that landlord's name — including plots
 * whose own `landlord_phone` cell is blank.
 */
export async function findLandlordByPhone(
  agencyId: string,
  phone: string
): Promise<LandlordPhoneMatch | null> {
  const canonical = normalizeKenyanPhone(phone);
  if (!canonical) return null;

  const rows = await db
    .select({
      id: plots.id,
      landlordName: plots.landlordName,
      landlordPhone: plots.landlordPhone,
    })
    .from(plots)
    .where(eq(plots.agencyId, agencyId))
    .limit(5000);

  const matchedNames = new Set<string>();
  let displayName = "";
  for (const row of rows) {
    if (row.landlordPhone && samePhone(row.landlordPhone, canonical)) {
      const name = (row.landlordName || "").trim();
      if (name) {
        matchedNames.add(name.toLowerCase());
        if (!displayName) displayName = name;
      }
    }
  }
  if (!matchedNames.size) return null;

  const plotIds = rows
    .filter((row) => matchedNames.has((row.landlordName || "").trim().toLowerCase()))
    .map((row) => row.id);
  if (!plotIds.length) return null;

  return { landlordName: displayName, plotIds };
}

/** The landlord's private portal token (overlap of plots first, name second). */
async function findLandlordPortalToken(
  agencyId: string,
  match: LandlordPhoneMatch
): Promise<string> {
  const links = await db
    .select()
    .from(portalAccessLinks)
    .where(
      and(
        eq(portalAccessLinks.agencyId, agencyId),
        eq(portalAccessLinks.role, "landlord"),
        eq(portalAccessLinks.isActive, true),
        sql`${portalAccessLinks.revokedAt} = ''`
      )
    )
    .limit(200);

  const scope = new Set(match.plotIds);
  const overlap = links.find((link) =>
    parsePlotIds(link.plotIdsJson).some((id) => scope.has(id))
  );
  if (overlap?.token) return overlap.token;

  const lower = match.landlordName.toLowerCase();
  const byName = links.find(
    (link) => (link.recipientName || "").trim().toLowerCase() === lower
  );
  return byName?.token ?? "";
}

/**
 * Builds the full portfolio summary for one landlord, scoped to their plots
 * and the current Kenyan billing month — the exact figures the Landlord
 * Portal header shows.
 */
export async function buildLandlordPortfolioSummary(
  agencyId: string,
  match: LandlordPhoneMatch
): Promise<LandlordPortfolioSummary> {
  const billingPeriod = currentBillingMonth();
  const empty: LandlordPortfolioSummary = {
    landlordName: match.landlordName,
    billingPeriod,
    totals: {
      totalUnits: 0,
      occupiedUnits: 0,
      occupancyRate: 0,
      rentDue: 0,
      rentCollected: 0,
      rentArrears: 0,
      waterDue: 0,
      pendingApprovals: 0,
    },
    plots: [],
    portalToken: "",
  };
  if (!match.plotIds.length) return empty;

  const [plotRows, tenantRows, paymentRows, portalToken, submissions] =
    await Promise.all([
      db
        .select()
        .from(plots)
        .where(and(eq(plots.agencyId, agencyId), inArray(plots.id, match.plotIds)))
        .orderBy(plots.name),
      db
        .select()
        .from(tenants)
        .where(
          and(
            eq(tenants.agencyId, agencyId),
            inArray(tenants.plotId, match.plotIds)
          )
        ),
      db
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.agencyId, agencyId),
            inArray(payments.plotId, match.plotIds),
            eq(payments.billingPeriod, billingPeriod)
          )
        )
        .limit(3000),
      findLandlordPortalToken(agencyId, match),
      collectPlotSubmissions(agencyId, match.plotIds, 200).catch(() => []),
    ]);

  const tenantsByPlot = new Map<string, typeof tenantRows>();
  for (const tenant of await withNetWater(agencyId, tenantRows)) {
    const bucket = tenantsByPlot.get(tenant.plotId) ?? [];
    bucket.push(tenant);
    tenantsByPlot.set(tenant.plotId, bucket);
  }
  const paymentsByPlot = new Map<string, typeof paymentRows>();
  for (const payment of paymentRows) {
    const bucket = paymentsByPlot.get(payment.plotId) ?? [];
    bucket.push(payment);
    paymentsByPlot.set(payment.plotId, bucket);
  }

  const plotLines: LandlordPlotLine[] = plotRows.map((plot) => {
    const plotTenants = tenantsByPlot.get(plot.id) ?? [];
    const active = plotTenants.filter((tenant) => tenant.status === "active");
    // Occupancy follows the dashboard definition: a resident is still in the
    // unit during `notice`. Rent/water maths stay on `active` tenants only.
    const occupied = plotTenants.filter((tenant) =>
      isOccupiedTenantStatus(tenant.status)
    );
    const totalUnits = Math.max(toNumber(plot.totalUnits), occupied.length);
    const rentDue = active.reduce(
      (sum, tenant) =>
        sum + toNumber(tenant.monthlyRent) + toNumber(tenant.arrearsBroughtForward),
      0
    );
    const rentCollected = (paymentsByPlot.get(plot.id) ?? []).reduce(
      (sum, payment) => sum + rentCredit(payment),
      0
    );
    const waterDue = plotTenants.reduce(
      (sum, tenant) =>
        sum + toNumber(tenant.currentWaterBill) + toNumber(tenant.waterArrears),
      0
    );
    return {
      name: plot.name,
      occupiedUnits: occupied.length,
      totalUnits,
      rentCollected,
      rentArrears: Math.max(0, rentDue - rentCollected),
      waterDue,
    };
  });

  const totalUnits = plotLines.reduce((sum, line) => sum + line.totalUnits, 0);
  const occupiedUnits = plotLines.reduce((sum, line) => sum + line.occupiedUnits, 0);
  // Same rent-due maths as buildPortalPayload: active tenants' rent + brought
  // forward arrears for the current month.
  const rentDue = tenantRows
    .filter((tenant) => tenant.status === "active")
    .reduce(
      (sum, tenant) =>
        sum + toNumber(tenant.monthlyRent) + toNumber(tenant.arrearsBroughtForward),
      0
    );
  const rentCollected = plotLines.reduce((sum, line) => sum + line.rentCollected, 0);
  const rentArrears = plotLines.reduce((sum, line) => sum + line.rentArrears, 0);
  const waterDue = plotLines.reduce((sum, line) => sum + line.waterDue, 0);

  return {
    landlordName: match.landlordName,
    billingPeriod,
    totals: {
      totalUnits,
      occupiedUnits,
      occupancyRate: totalUnits > 0 ? Math.round((occupiedUnits / totalUnits) * 100) : 0,
      rentDue,
      rentCollected,
      rentArrears,
      waterDue,
      pendingApprovals: landlordQueue(submissions).length,
    },
    plots: plotLines,
    portalToken,
  };
}

/**
 * Formats the digest as a clean WhatsApp message: headline totals, a
 * plot-by-plot breakdown, and the landlord's private portal link.
 */
export function formatLandlordPortfolioMessage(input: {
  summary: LandlordPortfolioSummary;
  portalUrl: string;
}): string {
  const { summary, portalUrl } = input;
  const { totals } = summary;
  const lines: string[] = [
    "*Ambua Nest Realty — Portfolio Update*",
    `*${summary.landlordName}* · ${formatPeriodLabel(summary.billingPeriod)}`,
    "",
    `*Occupancy:* ${totals.occupiedUnits}/${totals.totalUnits} units (${totals.occupancyRate}%)`,
    `*Rent collected:* ${formatKES(totals.rentCollected)} of ${formatKES(totals.rentDue)}`,
    `*Rent arrears:* ${formatKES(totals.rentArrears)}`,
    `*Water due:* ${formatKES(totals.waterDue)}`,
    `*Pending approvals:* ${totals.pendingApprovals}`,
  ];

  if (summary.plots.length) {
    lines.push("", "*By plot*");
    for (const plot of summary.plots) {
      lines.push(
        `• *${plot.name}:* ${plot.occupiedUnits}/${plot.totalUnits} units · collected ${formatKES(plot.rentCollected)} · arrears ${formatKES(plot.rentArrears)} · water ${formatKES(plot.waterDue)}`
      );
    }
  }

  if (portalUrl) {
    lines.push("", "*Your landlord portal:*", portalUrl);
  }

  return lines.join("\n");
}
