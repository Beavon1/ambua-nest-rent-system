import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  agencyUsers,
  landlordPayoutBatches,
  maintenanceRequests,
  mpesaIngestionEvents,
  mpesaSubmissions,
  paymentIntakeRows,
  payments,
  plots,
  portalAccessLinks,
  tenants,
} from "@/db/schema";
import type { ActorContext } from "./rbac";
import { getWorkspacePayload } from "./workspace-server";
import { getCurrentPeriod, formatKES, formatPeriodLabel } from "./format";
import { normalizeKenyanPhone, samePhone } from "./phone";
import { resolvePortalLink } from "./portal-link-server";
import { dispatchWhatsAppReceipt } from "./whatsapp-receipt";
import { sendWhatsAppText } from "./whatsapp-send";
import { loadPayoutStatement } from "./payout-statement";

export type FinancialRole = "tenant" | "landlord" | "admin" | "guest";

export interface FinancialIdentity {
  verified: boolean;
  source: "session" | "portal" | "whatsapp" | "otp" | "public";
  role: FinancialRole;
  agencyId: string;
  actorName: string;
  phone: string;
  tenantId: string;
  landlordName: string;
  plotIds: string[];
  staffUserId: string;
  staffRole: string;
  portalToken: string;
  error?: string;
}

const guestIdentity = (source: FinancialIdentity["source"] = "public"): FinancialIdentity => ({
  verified: false,
  source,
  role: "guest",
  agencyId: "",
  actorName: "Guest",
  phone: "",
  tenantId: "",
  landlordName: "",
  plotIds: [],
  staffUserId: "",
  staffRole: "",
  portalToken: "",
});

function parseRestrictedIds(raw: string): string[] {
  if (!raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return raw.split(",").map((v) => v.trim()).filter(Boolean);
  }
}

async function activePortalToken(input: {
  agencyId: string;
  role: "tenant" | "landlord";
  tenantId?: string;
  plotIds?: string[];
}): Promise<string> {
  const rows = await db
    .select()
    .from(portalAccessLinks)
    .where(
      and(
        eq(portalAccessLinks.agencyId, input.agencyId),
        eq(portalAccessLinks.role, input.role),
        eq(portalAccessLinks.isActive, true),
        eq(portalAccessLinks.revokedAt, "")
      )
    );
  const match = input.role === "tenant"
    ? rows.find((r) => r.tenantId === input.tenantId)
    : rows.find((r) => {
        let ids: string[] = [];
        try { ids = JSON.parse(r.plotIdsJson); } catch { ids = []; }
        return (input.plotIds ?? []).some((id) => ids.includes(id));
      });
  return match?.token ?? "";
}

/** Resolve a server-trusted identity. A user-supplied tool argument never widens this scope. */
export async function resolveFinancialIdentity(input: {
  actor?: ActorContext | null;
  pathname?: string;
  agencyId?: string;
  verifiedPhone?: string;
  whatsappPhone?: string;
}): Promise<FinancialIdentity> {
  const actor = input.actor;
  if (actor?.authenticated && actor.agencyId) {
    if (actor.role === "tenant") {
      const [tenant] = await db.select().from(tenants).where(and(eq(tenants.id, actor.tenantId), eq(tenants.agencyId, actor.agencyId))).limit(1);
      if (!tenant) return guestIdentity("session");
      return { verified: true, source: "session", role: "tenant", agencyId: actor.agencyId, actorName: actor.actorName || tenant.fullName, phone: normalizeKenyanPhone(tenant.phone), tenantId: tenant.id, landlordName: "", plotIds: [tenant.plotId], staffUserId: "", staffRole: "", portalToken: "" };
    }
    if (actor.role === "landlord") {
      const owned = await db.select().from(plots).where(and(eq(plots.agencyId, actor.agencyId), eq(plots.landlordName, actor.landlordName)));
      return { verified: true, source: "session", role: "landlord", agencyId: actor.agencyId, actorName: actor.actorName || actor.landlordName, phone: normalizeKenyanPhone(owned[0]?.landlordPhone ?? ""), tenantId: "", landlordName: actor.landlordName, plotIds: owned.map((p) => p.id), staffUserId: "", staffRole: "", portalToken: "" };
    }
    if (actor.role === "admin") {
      const [agency] = await db.select().from(agencies).where(eq(agencies.id, actor.agencyId)).limit(1);
      const phone = actor.userId
        ? (await db.select().from(agencyUsers).where(and(eq(agencyUsers.id, actor.userId), eq(agencyUsers.agencyId, actor.agencyId))).limit(1))[0]?.phone
        : agency?.ownerPhone || agency?.phone;
      return { verified: true, source: "session", role: "admin", agencyId: actor.agencyId, actorName: actor.actorName || agency?.name || "Agency Admin", phone: normalizeKenyanPhone(phone ?? ""), tenantId: "", landlordName: "", plotIds: [], staffUserId: actor.userId, staffRole: actor.staffRole, portalToken: "" };
    }
    return { ...guestIdentity("session"), error: "This account is not permitted to access property financial reports." };
  }

  const pathname = input.pathname ?? "";
  const portalMatch = pathname.match(/^\/portal\/(tenant|landlord)\/([A-Za-z0-9_-]{24,200})(?:\/|$)/);
  if (portalMatch) {
    const resolved = await resolvePortalLink(portalMatch[2]);
    if (!resolved.ok || resolved.value.role !== portalMatch[1]) return { ...guestIdentity("portal"), error: "This portal link is invalid, expired or has the wrong role." };
    const p = resolved.value;
    let registeredPhone = normalizeKenyanPhone(p.link.recipientPhone);
    if (!registeredPhone && p.role === "tenant" && p.tenantId) {
      const [row] = await db.select({ phone: tenants.phone }).from(tenants).where(and(eq(tenants.id, p.tenantId), eq(tenants.agencyId, p.link.agencyId))).limit(1);
      registeredPhone = normalizeKenyanPhone(row?.phone ?? "");
    }
    if (!registeredPhone && p.role === "landlord" && p.plotIds.length) {
      const [row] = await db.select({ phone: plots.landlordPhone }).from(plots).where(and(eq(plots.id, p.plotIds[0]), eq(plots.agencyId, p.link.agencyId))).limit(1);
      registeredPhone = normalizeKenyanPhone(row?.phone ?? "");
    }
    return {
      verified: true,
      source: "portal",
      role: p.role as "tenant" | "landlord",
      agencyId: p.link.agencyId,
      actorName: p.link.recipientName,
      phone: registeredPhone,
      tenantId: p.tenantId,
      landlordName: p.role === "landlord" ? p.link.recipientName : "",
      plotIds: p.plotIds,
      staffUserId: "",
      staffRole: "",
      portalToken: portalMatch[2],
    };
  }

  const rawPhone = input.whatsappPhone || input.verifiedPhone || "";
  const phone = normalizeKenyanPhone(rawPhone);
  const source = input.whatsappPhone ? "whatsapp" : input.verifiedPhone ? "otp" : "public";
  if (!phone) return guestIdentity(source);

  // A signed webhook is already bound to one receiving workspace. Public OTP
  // resolution has no workspace hint, so it fails closed when the same phone is
  // attached to more than one workspace.
  const agencyRows = input.agencyId
    ? await db.select().from(agencies).where(eq(agencies.id, input.agencyId))
    : await db.select().from(agencies);
  const allUsers = input.agencyId
    ? await db.select().from(agencyUsers).where(and(eq(agencyUsers.agencyId, input.agencyId), eq(agencyUsers.status, "active")))
    : await db.select().from(agencyUsers).where(eq(agencyUsers.status, "active"));
  const allPlots = input.agencyId ? await db.select().from(plots).where(eq(plots.agencyId, input.agencyId)) : await db.select().from(plots);
  const allTenants = input.agencyId ? await db.select().from(tenants).where(eq(tenants.agencyId, input.agencyId)) : await db.select().from(tenants);

  const agency = agencyRows.find((a) => samePhone(a.ownerPhone || a.phone, phone) || samePhone(a.phone, phone) || samePhone(a.secondaryPhone, phone));
  const user = allUsers.find((u) => samePhone(u.phone, phone));
  const tenant = allTenants.find((t) => samePhone(t.phone, phone) && t.status !== "vacated" && t.status !== "vacant");
  const landlordPlot = allPlots.find((p) => samePhone(p.landlordPhone, phone));
  const candidateAgencies = new Set([agency?.id, user?.agencyId, tenant?.agencyId, landlordPlot?.agencyId].filter(Boolean));
  if (candidateAgencies.size > 1 && !input.agencyId) {
    return { ...guestIdentity(source), phone, error: "This phone is linked to more than one workspace. Please use your portal link or contact your agency desk." };
  }
  if (agency || user) {
    const selected = user?.agencyId ?? agency!.id;
    return { verified: true, source, role: "admin", agencyId: selected, actorName: user?.fullName || agency?.ownerName || agency?.name || "Agency Admin", phone, tenantId: "", landlordName: "", plotIds: [], staffUserId: user?.id ?? "", staffRole: user?.role ?? "agency_owner", portalToken: "" };
  }
  if (landlordPlot) {
    const owned = allPlots.filter((p) => p.agencyId === landlordPlot.agencyId && samePhone(p.landlordPhone, phone));
    return { verified: true, source, role: "landlord", agencyId: landlordPlot.agencyId, actorName: landlordPlot.landlordName, phone, tenantId: "", landlordName: landlordPlot.landlordName, plotIds: owned.map((p) => p.id), staffUserId: "", staffRole: "", portalToken: "" };
  }
  if (tenant) {
    return { verified: true, source, role: "tenant", agencyId: tenant.agencyId, actorName: tenant.fullName, phone, tenantId: tenant.id, landlordName: "", plotIds: [tenant.plotId], staffUserId: "", staffRole: "", portalToken: "" };
  }
  return { ...guestIdentity(source), phone, error: "No active tenant, landlord or agency account is linked to this number." };
}

function appOrigin(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || process.env.PUBLIC_SITE_URL || "https://portal.ambuanestrealty.co.ke").replace(/\/$/, "");
}

function assertRole(identity: FinancialIdentity, role: FinancialRole): void {
  if (!identity.verified || identity.role !== role || !identity.agencyId) {
    throw new Error(`Access denied: a verified ${role} identity is required.`);
  }
}

export async function lookupTenantInvoice(identity: FinancialIdentity, billingPeriod = getCurrentPeriod()) {
  assertRole(identity, "tenant");
  const ws = await getWorkspacePayload(billingPeriod, identity.agencyId, { role: "tenant", tenantId: identity.tenantId });
  const tenant = ws.tenants.find((t) => t.id === identity.tenantId);
  if (!tenant) throw new Error("No active tenancy is available in this verified scope.");
  const tenantPayments = ws.payments.filter((p) => p.tenantId === tenant.id && p.billingPeriod === billingPeriod && !p.voidedAt);
  const latest = tenantPayments[0] ?? ws.payments.find((p) => p.tenantId === tenant.id && !p.voidedAt);
  const token = identity.portalToken || await activePortalToken({ agencyId: identity.agencyId, role: "tenant", tenantId: tenant.id });
  const origin = appOrigin();
  return {
    reportType: "tenant_invoice",
    billingPeriod,
    periodLabel: formatPeriodLabel(billingPeriod),
    tenantName: tenant.fullName,
    plotName: tenant.plotName,
    unitName: tenant.unitNumber,
    monthlyRent: tenant.monthlyRent,
    currentWaterBill: tenant.currentWaterBill,
    waterArrears: tenant.waterArrears,
    totalInvoiced: tenant.payable.lines
      .filter((line) => line.amount > 0)
      .reduce((sum, line) => sum + line.amount, 0),
    mpesaPaymentsRecorded: tenantPayments.map((p) => ({ id: p.id, amount: p.amount, mpesaCode: p.mpesaCode, date: p.paymentDate })),
    totalMpesaRecorded: tenantPayments.reduce((sum, payment) => sum + payment.amount, 0),
    rentPaid: tenant.paidForPeriod,
    currentBalance: tenant.payable.total,
    rentArrears: Math.max(0, tenant.balanceForPeriod),
    receiptLink: latest ? `${origin}/print/receipt/${latest.id}` : "",
    portalLink: token ? `${origin}/portal/tenant/${token}` : "",
    latestPaymentId: latest?.id ?? "",
  };
}

async function scopedPlots(identity: FinancialIdentity) {
  const rows = await db.select().from(plots).where(eq(plots.agencyId, identity.agencyId));
  if (identity.role === "landlord") return rows.filter((p) => identity.plotIds.includes(p.id));
  if (identity.role !== "admin") return [];
  if (!identity.staffUserId || identity.staffRole !== "field_agent") return rows;
  return rows.filter((p) => {
    const restricted = parseRestrictedIds(p.restrictedAgentIds);
    return restricted.length === 0 || restricted.includes(identity.staffUserId);
  });
}

export async function lookupLandlordReport(identity: FinancialIdentity, billingPeriod = getCurrentPeriod()) {
  assertRole(identity, "landlord");
  const owned = await scopedPlots(identity);
  if (!owned.length) throw new Error("No property is available in this verified landlord scope.");
  const plotIds = owned.map((p) => p.id);
  const roster = await db.select().from(tenants).where(and(eq(tenants.agencyId, identity.agencyId), inArray(tenants.plotId, plotIds)));
  const live = roster.filter((t) => t.status === "active" || t.status === "notice");
  const statements = (await Promise.all(plotIds.map((plotId) => loadPayoutStatement({ agencyId: identity.agencyId, plotId, billingPeriod })))).filter(Boolean);
  const ws = await getWorkspacePayload(billingPeriod, identity.agencyId, { role: "landlord", landlordName: identity.landlordName });
  const scopedTenants = ws.tenants.filter((t) => plotIds.includes(t.plotId));
  const portalToken = identity.portalToken || await activePortalToken({ agencyId: identity.agencyId, role: "landlord", plotIds });
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  return {
    reportType: "landlord_report",
    billingPeriod,
    periodLabel: formatPeriodLabel(billingPeriod),
    landlordName: identity.actorName,
    totalPlots: owned.length,
    totalUnits: sum(owned.map((p) => p.totalUnits)),
    occupiedUnits: live.length,
    vacantUnits: Math.max(0, sum(owned.map((p) => p.totalUnits)) - live.length),
    rentBilled: sum(scopedTenants.map((t) => t.expectedForPeriod)),
    rentCollected: sum(scopedTenants.map((t) => t.paidForPeriod)),
    tenantsWithArrears: scopedTenants.filter((t) => t.balanceForPeriod > 0).map((t) => ({ plot: t.plotName, unit: t.unitNumber, tenant: t.fullName, arrears: t.balanceForPeriod })),
    expenses: sum(statements.map((s) => s!.expensesTotal)),
    managementCommission: sum(statements.map((s) => s!.commissionAmount)),
    netPayoutDue: sum(statements.filter((s) => s!.collectionMode !== "direct_to_landlord").map((s) => s!.outstanding)),
    portalLink: portalToken ? `${appOrigin()}/portal/landlord/${portalToken}` : "",
    plots: statements.map((s) => ({ plot: s!.plotName, billed: scopedTenants.filter((t) => t.plotId === s!.plotId).reduce((n, t) => n + t.expectedForPeriod, 0), collected: s!.grossRent, expenses: s!.expensesTotal, commission: s!.commissionAmount, netDue: s!.outstanding, status: s!.status })),
  };
}

export async function lookupAgentPortfolioReport(identity: FinancialIdentity, billingPeriod = getCurrentPeriod()) {
  assertRole(identity, "admin");
  const managed = await scopedPlots(identity);
  const plotIds = managed.map((p) => p.id);
  const ws = await getWorkspacePayload(billingPeriod, identity.agencyId, { role: "admin", staffUserId: identity.staffUserId, staffRole: identity.staffRole });
  const visiblePlots = ws.plots.filter((p) => plotIds.includes(p.id));
  const visibleTenants = ws.tenants.filter((t) => plotIds.includes(t.plotId));
  const statements = plotIds.length ? (await Promise.all(plotIds.map((plotId) => loadPayoutStatement({ agencyId: identity.agencyId, plotId, billingPeriod })))).filter(Boolean) : [];
  const [pendingSubs, pendingIntake, pendingIngestion, openMaintenance, pendingBatches] = await Promise.all([
    plotIds.length ? db.select().from(mpesaSubmissions).where(and(eq(mpesaSubmissions.agencyId, identity.agencyId), inArray(mpesaSubmissions.plotId, plotIds), eq(mpesaSubmissions.status, "pending_approval"))) : [],
    db.select().from(paymentIntakeRows).where(and(
      eq(paymentIntakeRows.agencyId, identity.agencyId),
      inArray(paymentIntakeRows.status, ["unmatched", "mismatch_suspected"])
    )),
    db.select().from(mpesaIngestionEvents).where(and(
      eq(mpesaIngestionEvents.agencyId, identity.agencyId),
      inArray(mpesaIngestionEvents.status, ["needs_review", "pending_verification"])
    )),
    plotIds.length ? db.select().from(maintenanceRequests).where(and(eq(maintenanceRequests.agencyId, identity.agencyId), inArray(maintenanceRequests.plotId, plotIds), ne(maintenanceRequests.status, "resolved"))) : [],
    plotIds.length ? db.select().from(landlordPayoutBatches).where(and(
      eq(landlordPayoutBatches.agencyId, identity.agencyId),
      inArray(landlordPayoutBatches.plotId, plotIds),
      inArray(landlordPayoutBatches.status, ["draft", "pending_approval", "approved"])
    )) : [],
  ]);
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const totalUnits = sum(managed.map((p) => p.totalUnits));
  const occupied = visibleTenants.filter((t) => t.status === "active" || t.status === "notice").length;
  const fieldAgentScoped = Boolean(identity.staffUserId && identity.staffRole === "field_agent");
  const visibleIntake = fieldAgentScoped
    ? pendingIntake.filter((row) => row.matchedPlotId && plotIds.includes(row.matchedPlotId))
    : pendingIntake;
  const visibleIngestion = fieldAgentScoped
    ? pendingIngestion.filter((row) => row.plotId && plotIds.includes(row.plotId))
    : pendingIngestion;
  return {
    reportType: "agent_portfolio_report",
    agencyName: ws.agency.name,
    agentName: identity.actorName,
    billingPeriod,
    periodLabel: formatPeriodLabel(billingPeriod),
    totalPlots: managed.length,
    totalUnits,
    occupiedUnits: occupied,
    vacantUnits: Math.max(0, totalUnits - occupied),
    occupancyPercent: totalUnits ? Math.round((occupied / totalUnits) * 1000) / 10 : 0,
    rentBilled: sum(visibleTenants.map((t) => t.expectedForPeriod)),
    rentCollected: sum(visibleTenants.map((t) => t.paidForPeriod)),
    totalArrears: sum(visibleTenants.map((t) => Math.max(0, t.balanceForPeriod))),
    pendingLandlordPayouts: sum(pendingBatches.map((b) => Math.max(0, b.netLandlordPayable - b.settledAmount))),
    agencyCommissionEarned: sum(statements.map((s) => s!.commissionAmount)),
    unreviewedMpesaTransactions: pendingSubs.length + visibleIntake.length + visibleIngestion.length,
    openMaintenanceTickets: openMaintenance.length,
    dashboardLink: `${appOrigin()}/dashboard`,
    statementLink: `${appOrigin()}/dashboard?section=payouts&period=${billingPeriod}`,
    plots: visiblePlots.map((p) => ({ plot: p.name, units: p.totalUnits, occupied: p.activeTenants, vacant: Math.max(0, p.totalUnits - p.activeTenants), billed: p.expectedRent, collected: p.collectedRent, arrears: p.balanceArrears, commission: p.commissionAmount })),
  };
}

function formatTenantMessage(r: Awaited<ReturnType<typeof lookupTenantInvoice>>) {
  return `*INVOICE & ACCOUNT — ${r.periodLabel}*\n${r.tenantName} · ${r.plotName}, Unit ${r.unitName}\nRent: ${formatKES(r.monthlyRent)}\nWater bill: ${formatKES(r.currentWaterBill)}${r.waterArrears ? ` · Water arrears: ${formatKES(r.waterArrears)}` : ""}\nTotal invoiced: *${formatKES(r.totalInvoiced)}*\nM-Pesa recorded: ${formatKES(r.totalMpesaRecorded)}\nBalance: *${formatKES(Math.max(0, r.currentBalance))}*${r.receiptLink ? `\nReceipt: ${r.receiptLink}` : ""}${r.portalLink ? `\nPortal: ${r.portalLink}` : ""}`;
}

function formatLandlordMessage(r: Awaited<ReturnType<typeof lookupLandlordReport>>) {
  return `*LANDLORD REPORT — ${r.periodLabel}*\n${r.landlordName}\nOccupancy: ${r.occupiedUnits}/${r.totalUnits} (${r.vacantUnits} vacant)\nRent billed: ${formatKES(r.rentBilled)}\nCollected: ${formatKES(r.rentCollected)}\nExpenses: ${formatKES(r.expenses)}\nManagement commission: ${formatKES(r.managementCommission)}\nNet payout due: *${formatKES(r.netPayoutDue)}*\nTenants in arrears: ${r.tenantsWithArrears.length}${r.portalLink ? `\nPortal: ${r.portalLink}` : ""}`;
}

function formatAgentMessage(r: Awaited<ReturnType<typeof lookupAgentPortfolioReport>>) {
  return `*AGENCY PORTFOLIO — ${r.periodLabel}*\n${r.agencyName}\nPlots: ${r.totalPlots} · Units: ${r.totalUnits}\nOccupancy: ${r.occupiedUnits}/${r.totalUnits} (${r.occupancyPercent}%)\nRent billed: ${formatKES(r.rentBilled)}\nCollected: ${formatKES(r.rentCollected)}\nArrears: ${formatKES(r.totalArrears)}\nPending landlord payouts: ${formatKES(r.pendingLandlordPayouts)}\nCommission earned: ${formatKES(r.agencyCommissionEarned)}\nM-Pesa to review: ${r.unreviewedMpesaTransactions} · Open maintenance: ${r.openMaintenanceTickets}\nDashboard: ${r.dashboardLink}\nStatements: ${r.statementLink}`;
}

export async function sendTenantReceiptWhatsApp(
  identity: FinancialIdentity,
  billingPeriod = getCurrentPeriod(),
  documentType: "invoice" | "receipt" = "receipt"
) {
  const report = await lookupTenantInvoice(identity, billingPeriod);
  if (documentType === "receipt" && report.latestPaymentId) {
    const delivery = await dispatchWhatsAppReceipt({ paymentId: report.latestPaymentId, mode: "cloud", actorRole: identity.role, actorName: identity.actorName });
    return { sent: delivery.status === "sent", status: delivery.status, error: delivery.error, messageId: delivery.messageId, recipient: identity.phone, receiptLink: report.receiptLink };
  }
  const delivery = await sendWhatsAppText({ agencyId: identity.agencyId, to: identity.phone, body: formatTenantMessage(report), relatedType: "chat", relatedId: identity.tenantId });
  return { sent: delivery.status === "sent", status: delivery.status, error: delivery.error, messageId: delivery.waMessageId, recipient: identity.phone };
}

export async function sendLandlordReportWhatsApp(identity: FinancialIdentity, billingPeriod = getCurrentPeriod()) {
  const report = await lookupLandlordReport(identity, billingPeriod);
  const delivery = await sendWhatsAppText({ agencyId: identity.agencyId, to: identity.phone, body: formatLandlordMessage(report), relatedType: "chat", relatedId: identity.plotIds.join(",") });
  return { sent: delivery.status === "sent", status: delivery.status, error: delivery.error, messageId: delivery.waMessageId, recipient: identity.phone };
}

export async function sendAgentReportWhatsApp(identity: FinancialIdentity, billingPeriod = getCurrentPeriod()) {
  const report = await lookupAgentPortfolioReport(identity, billingPeriod);
  const delivery = await sendWhatsAppText({ agencyId: identity.agencyId, to: identity.phone, body: formatAgentMessage(report), relatedType: "chat", relatedId: identity.staffUserId || identity.agencyId });
  return { sent: delivery.status === "sent", status: delivery.status, error: delivery.error, messageId: delivery.waMessageId, recipient: identity.phone };
}

export type FinancialToolName = "lookup_tenant_invoice" | "send_tenant_receipt_whatsapp" | "lookup_landlord_report" | "send_landlord_report_whatsapp" | "lookup_agent_portfolio_report" | "send_agent_report_whatsapp";

export async function executeFinancialTool(name: FinancialToolName, args: Record<string, unknown>, identity: FinancialIdentity) {
  const period = typeof args.billing_period === "string" && /^\d{4}-\d{2}$/.test(args.billing_period) ? args.billing_period : getCurrentPeriod();
  switch (name) {
    case "lookup_tenant_invoice": return lookupTenantInvoice(identity, period);
    case "send_tenant_receipt_whatsapp": return sendTenantReceiptWhatsApp(
      identity,
      period,
      args.document_type === "invoice" ? "invoice" : "receipt"
    );
    case "lookup_landlord_report": return lookupLandlordReport(identity, period);
    case "send_landlord_report_whatsapp": return sendLandlordReportWhatsApp(identity, period);
    case "lookup_agent_portfolio_report": return lookupAgentPortfolioReport(identity, period);
    case "send_agent_report_whatsapp": return sendAgentReportWhatsApp(identity, period);
    default: throw new Error("Unknown financial tool.");
  }
}
