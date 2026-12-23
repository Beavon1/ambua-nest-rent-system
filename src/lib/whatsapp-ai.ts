import crypto from "crypto";
import { db } from "@/db";
import {
  agencies,
  plots,
  systemNotifications,
  tenants,
  whatsappAiLogs,
} from "@/db/schema";
import { eq } from "drizzle-orm";
import { getWorkspacePayload } from "./workspace-server";
import {
  formatKES,
  formatKESDecimal,
  formatPeriodLabel,
  formatShortDate,
  getCurrentPeriod,
  toWhatsAppPhone,
} from "./format";
import { tenantPayTo } from "./pay-to";
import { ordinal } from "./plot-terms";
import { logAuditEntry } from "./whatsapp-receipt";
import type { ViewRole, WorkspacePayload } from "./types";

export type VerifiedWhatsAppRole = ViewRole | "guest";

export interface WhatsAppAiRequest {
  agencyId?: string;
  senderPhone?: string;
  message: string;
  channel: "webhook" | "simulator";
  billingPeriod?: string;
  // Simulator explicit identity (strictly verified within agencyId)
  simulateRole?: VerifiedWhatsAppRole;
  simulateLandlordName?: string;
  simulateCaretakerName?: string;
  simulateTenantId?: string;
  whatsappMessageId?: string;
}

export interface WhatsAppAiResult {
  logId: string;
  agencyId: string;
  verifiedRole: VerifiedWhatsAppRole;
  verifiedActorName: string;
  scopeSummary: string;
  reply: string;
  intent: string;
  handoffRequired: boolean;
  privacyBlocked: boolean;
  provider: "openai" | "rule_engine";
}

function phoneMatches(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = toWhatsAppPhone(a);
  const nb = toWhatsAppPhone(b);
  if (!na || !nb) return false;
  return na === nb || na.slice(-9) === nb.slice(-9);
}

interface VerifiedIdentity {
  agencyId: string;
  role: VerifiedWhatsAppRole;
  actorName: string;
  landlordName?: string;
  caretakerName?: string;
  tenantId?: string;
  scopeSummary: string;
}

async function resolveVerifiedIdentity(
  req: WhatsAppAiRequest
): Promise<VerifiedIdentity> {
  // 1. Determine agency first (strict isolation!)
  let agencyId = (req.agencyId ?? "").trim();

  if (!agencyId && req.senderPhone) {
    // Webhook path: find which agency owns this verified phone
    const allAgencies = await db.select().from(agencies);
    const matchedAgency = allAgencies.find(
      (a) =>
        phoneMatches(a.phone, req.senderPhone) ||
        phoneMatches(a.secondaryPhone, req.senderPhone)
    );
    if (matchedAgency) {
      return {
        agencyId: matchedAgency.id,
        role: "admin",
        actorName: matchedAgency.agentSignatureName || matchedAgency.name,
        scopeSummary: `Full Agency Workspace (${matchedAgency.name})`,
      };
    }

    const allPlots = await db.select().from(plots);
    const landlordPlot = allPlots.find((p) =>
      phoneMatches(p.landlordPhone, req.senderPhone)
    );
    if (landlordPlot) {
      return {
        agencyId: landlordPlot.agencyId,
        role: "landlord",
        actorName: landlordPlot.landlordName,
        landlordName: landlordPlot.landlordName,
        scopeSummary: `Landlord Portfolio (${landlordPlot.landlordName})`,
      };
    }

    const caretakerPlot = allPlots.find(
      (p) =>
        p.caretakerName.trim() &&
        phoneMatches(p.caretakerPhone, req.senderPhone)
    );
    if (caretakerPlot) {
      return {
        agencyId: caretakerPlot.agencyId,
        role: "caretaker",
        actorName: caretakerPlot.caretakerName,
        caretakerName: caretakerPlot.caretakerName,
        scopeSummary: `Caretaker Assigned Plots (${caretakerPlot.caretakerName})`,
      };
    }

    const allTenants = await db.select().from(tenants);
    const matchedTenant = allTenants.find((t) =>
      phoneMatches(t.phone, req.senderPhone)
    );
    if (matchedTenant) {
      return {
        agencyId: matchedTenant.agencyId,
        role: "tenant",
        actorName: matchedTenant.fullName,
        tenantId: matchedTenant.id,
        scopeSummary: `Single Tenant Unit (${matchedTenant.unitNumber} · ${matchedTenant.fullName})`,
      };
    }

    agencyId = allAgencies[0]?.id ?? "ambua-nest-agency";
    return {
      agencyId,
      role: "guest",
      actorName: "Unverified Caller",
      scopeSummary: "Public Info Only (Unverified Number)",
    };
  }

  // Simulator / Agency-Scoped verification
  if (!agencyId) {
    const [firstAgency] = await db.select().from(agencies).limit(1);
    agencyId = firstAgency?.id ?? "ambua-nest-agency";
  }

  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);

  const agencyPlots = await db
    .select()
    .from(plots)
    .where(eq(plots.agencyId, agencyId));

  // Explicit simulator role selection (still strictly bound to agencyId!)
  if (req.simulateRole && req.channel === "simulator") {
    if (req.simulateRole === "admin") {
      return {
        agencyId,
        role: "admin",
        actorName: agency?.agentSignatureName || agency?.name || "Agency Admin",
        scopeSummary: `Full Agency Workspace (${agency?.name || "Agency"})`,
      };
    }
    if (req.simulateRole === "landlord") {
      const targetName =
        req.simulateLandlordName ||
        agencyPlots[0]?.landlordName ||
        "Benedict Nyatangi";
      const owned = agencyPlots.filter(
        (p) => p.landlordName.trim().toLowerCase() === targetName.toLowerCase()
      );
      return {
        agencyId,
        role: "landlord",
        actorName: targetName,
        landlordName: targetName,
        scopeSummary: `Landlord ${targetName} (${owned.length} plot${owned.length === 1 ? "" : "s"})`,
      };
    }
    if (req.simulateRole === "caretaker") {
      const caretakerPlots = agencyPlots.filter((p) => p.caretakerName.trim());
      const targetName =
        req.simulateCaretakerName ||
        caretakerPlots[0]?.caretakerName ||
        "Assigned Caretaker";
      const assigned = caretakerPlots.filter(
        (p) => p.caretakerName.trim().toLowerCase() === targetName.toLowerCase()
      );
      return {
        agencyId,
        role: "caretaker",
        actorName: targetName,
        caretakerName: targetName,
        scopeSummary: `Caretaker ${targetName} (${assigned.length} assigned plot${assigned.length === 1 ? "" : "s"})`,
      };
    }
    if (req.simulateRole === "tenant") {
      const agencyTenants = await db
        .select()
        .from(tenants)
        .where(eq(tenants.agencyId, agencyId));
      const t =
        (req.simulateTenantId
          ? agencyTenants.find((x) => x.id === req.simulateTenantId)
          : undefined) ?? agencyTenants[0];
      if (t) {
        return {
          agencyId,
          role: "tenant",
          actorName: t.fullName,
          tenantId: t.id,
          scopeSummary: `Single Tenant (${t.fullName} · Unit ${t.unitNumber})`,
        };
      }
    }
    return {
      agencyId,
      role: "guest",
      actorName: "Unverified Caller",
      scopeSummary: "Public Agency Info Only",
    };
  }

  // Verify phone inside this single agency
  if (req.senderPhone) {
    if (
      agency &&
      (phoneMatches(agency.phone, req.senderPhone) ||
        phoneMatches(agency.secondaryPhone, req.senderPhone))
    ) {
      return {
        agencyId,
        role: "admin",
        actorName: agency.agentSignatureName || agency.name,
        scopeSummary: `Full Agency Workspace (${agency.name})`,
      };
    }

    const lPlot = agencyPlots.find((p) =>
      phoneMatches(p.landlordPhone, req.senderPhone)
    );
    if (lPlot) {
      return {
        agencyId,
        role: "landlord",
        actorName: lPlot.landlordName,
        landlordName: lPlot.landlordName,
        scopeSummary: `Landlord Portfolio (${lPlot.landlordName})`,
      };
    }

    const cPlot = agencyPlots.find(
      (p) =>
        p.caretakerName.trim() &&
        phoneMatches(p.caretakerPhone, req.senderPhone)
    );
    if (cPlot) {
      return {
        agencyId,
        role: "caretaker",
        actorName: cPlot.caretakerName,
        caretakerName: cPlot.caretakerName,
        scopeSummary: `Caretaker Assigned Plots (${cPlot.caretakerName})`,
      };
    }

    const agencyTenants = await db
      .select()
      .from(tenants)
      .where(eq(tenants.agencyId, agencyId));
    const matchedTenant = agencyTenants.find((t) =>
      phoneMatches(t.phone, req.senderPhone)
    );
    if (matchedTenant) {
      return {
        agencyId,
        role: "tenant",
        actorName: matchedTenant.fullName,
        tenantId: matchedTenant.id,
        scopeSummary: `Single Tenant Unit (${matchedTenant.unitNumber} · ${matchedTenant.fullName})`,
      };
    }
  }

  return {
    agencyId,
    role: "guest",
    actorName: "Unverified Caller",
    scopeSummary: "Public Agency Info Only",
  };
}

function buildRuleBasedReply(
  identity: VerifiedIdentity,
  ws: WorkspacePayload,
  message: string
): {
  reply: string;
  intent: string;
  handoffRequired: boolean;
  privacyBlocked: boolean;
} {
  const q = message.trim().toLowerCase();
  const cur = ws.agency.currency || "KES";
  const brand = ws.agency.displayName
    ? `${ws.agency.name} (${ws.agency.displayName})`
    : ws.agency.name;
  const periodLabel = formatPeriodLabel(ws.billingPeriod);

  // Detect explicit human handoff / maintenance / complaint
  const wantsHandoff =
    /\b(human|agent|call me|speak to|talk to|complaint|dispute|emergency|broken|leak|plumber|electrician|repair|help me)\b/i.test(
      q
    );

  // ---- GUEST (UNVERIFIED NUMBER) ----
  if (identity.role === "guest") {
    const probingPrivate =
      /\b(balance|arrears|tenant|rent paid|statement|commission|receipt|unit|a1|a2|b1|c1)\b/i.test(
        q
      );
    return {
      intent: probingPrivate ? "privacy_blocked_guest" : "public_greeting",
      handoffRequired: wantsHandoff,
      privacyBlocked: probingPrivate,
      reply: probingPrivate
        ? `🔒 *Privacy Protection — ${brand}*\n\nYour phone number is not verified on any active tenancy, caretaker, or landlord account. For strict privacy, rent balances, receipts, and unit records can only be shared with verified phone numbers.\n\nPlease contact our office at *${ws.agency.phone}* to verify your number.`
        : `Hello! Welcome to *${brand}* (${ws.agency.address}).\n\n• Official M-Pesa Paybill: *${ws.agency.paybillNumber}*\n• Office Contact: *${ws.agency.phone}*\n• Rent is due on the *${ordinal(ws.agency.terms.rentDueDay)} of each month* unless your plot has its own date\n\nIf you are an existing tenant, caretaker, or landlord, please message us from your registered phone number to access your account details.`,
    };
  }

  // ---- TENANT SCOPE (STRICTLY SINGLE UNIT ONLY) ----
  if (identity.role === "tenant") {
    const tenant = ws.tenants[0];
    if (!tenant) {
      return {
        intent: "tenant_not_found",
        handoffRequired: true,
        privacyBlocked: false,
        reply: `Hello ${identity.actorName}, we could not find an active unit linked to your profile. Our Managing Agent (${ws.agency.phone}) has been notified to assist you.`,
      };
    }

    // Privacy guard: block asking about other tenants, other units, or landlord/commission figures
    const asksOtherUnit =
      /\b(other tenant|neighbor|neighbour|all tenants|everyone|landlord payout|commission|total collected|who hasn't paid|who owes)\b/i.test(
        q
      );
    const mentionedOtherUnit =
      q.match(/\bunit\s+([a-z]\d+|\d+)\b/i)?.[1]?.toLowerCase() ?? "";
    if (
      asksOtherUnit ||
      (mentionedOtherUnit &&
        mentionedOtherUnit !== tenant.unitNumber.toLowerCase())
    ) {
      return {
        intent: "privacy_blocked_cross_tenant",
        handoffRequired: false,
        privacyBlocked: true,
        reply: `🔒 *Privacy Notice*\n\nI can only share information for your verified unit (*${tenant.plotName} — Unit ${tenant.unitNumber}*). I cannot disclose balances, phone numbers, or payment records belonging to other tenants, units, or landlords.`,
      };
    }

    const latestPay = ws.payments[0];
    const activeAgr = ws.agreements[0];
    const latestNotice = ws.notices[0];
    const ins = ws.inspections[0];

    if (/\b(receipt|mpesa|m-pesa|code|paid|payment|history)\b/i.test(q)) {
      if (!latestPay) {
        return {
          intent: "tenant_receipt_status",
          handoffRequired: false,
          privacyBlocked: false,
          reply: `Hello *${tenant.fullName}* (*${tenant.plotName} — Unit ${tenant.unitNumber}*):\n\nNo payment is recorded yet for *${periodLabel}*.\n• Expected Rent: *${formatKES(tenant.expectedForPeriod, cur)}*\n• Pay to *${tenantPayTo(tenant, ws.agency)}*, Account *${ws.agency.accountPrefix}-${tenant.unitNumber}* (due ${formatShortDate(tenant.rentDueDate)}).`,
        };
      }
      return {
        intent: "tenant_receipt_status",
        handoffRequired: false,
        privacyBlocked: false,
        reply: `🧾 *Latest Payment & Receipt — Unit ${tenant.unitNumber}*\n• Tenant: *${tenant.fullName}* (${tenant.plotName})\n• Amount Paid: *${formatKES(latestPay.amount, cur)}*\n• M-Pesa Ref: *${latestPay.mpesaCode || "On file"}*\n• Date of Payment: *${formatShortDate(latestPay.paymentDate)}*\n• Period: *${formatPeriodLabel(latestPay.billingPeriod)}*\n• Remaining Balance (${periodLabel}): *${formatKES(Math.max(0, tenant.balanceForPeriod), cur)}*\n\nYou can also download/print your watermarked & stamped receipt from the Tenant Portal.`,
      };
    }

    if (/\b(paybill|how to pay|account|bank|due|lockout|penalty)\b/i.test(q)) {
      return {
        intent: "tenant_payment_policy",
        handoffRequired: false,
        privacyBlocked: false,
        reply: `💳 *Payment & Policy Info — ${tenant.plotName} (Unit ${tenant.unitNumber})*\n• Pay to: *${tenantPayTo(tenant, ws.agency)}*\n• Account Number: *${ws.agency.accountPrefix}-${tenant.unitNumber}*\n• Rent Due Date: *${ordinal(tenant.rentDueDay)} of every month* (${formatShortDate(tenant.rentDueDate)})\n• Lockout Policy: If locked for arrears, unlocking requires clearing *all arrears in full + KES 1,000 lockout penalty*.\n• Your Balance (${periodLabel}): *${formatKES(Math.max(0, tenant.balanceForPeriod), cur)}*${tenant.lockoutActive ? ` (includes KES ${tenant.lockoutPenaltyDue} lockout penalty)` : ""}`,
      };
    }

    if (/\b(vacate|notice|move out|leaving|30 day|30-day)\b/i.test(q)) {
      return {
        intent: "tenant_vacate_notice",
        handoffRequired: true,
        privacyBlocked: false,
        reply: latestNotice
          ? `📋 *Your 30-Day Vacate Notice — Unit ${tenant.unitNumber}*\n• Status: *${latestNotice.status.toUpperCase()}*\n• Notice Date: ${formatShortDate(latestNotice.noticeDate)}\n• Effective Vacate Date: *${formatShortDate(latestNotice.vacateDate)}*\n\nI have notified our Caretaker & Managing Agent if you need assistance completing handover.`
          : `📋 *30-Day Notice to Vacate Policy*\nPer your tenancy agreement, a formal *30-day written notice* is required before vacating *${tenant.plotName} — Unit ${tenant.unitNumber}*.\n\nYou can submit a ready-drafted notice in the *Tenant Portal → 30-Day Notices*, or reply *CONFIRM VACATE* and our Caretaker will dispatch your online signing link. I have flagged the Managing Agent to assist you.`,
      };
    }

    if (/\b(agreement|lease|contract|inspection|photo|deposit)\b/i.test(q)) {
      return {
        intent: "tenant_agreement_inspection",
        handoffRequired: false,
        privacyBlocked: false,
        reply: `📄 *Lease & Deposit Summary — Unit ${tenant.unitNumber}*\n• Monthly Rent: *${formatKES(tenant.monthlyRent, cur)}* (Agreement Fee: KES ${activeAgr?.agreementFee ?? 1000})\n• Security Deposit Held: *${formatKES(tenant.depositAmount, cur)}*\n• Lease Status: *${activeAgr ? (activeAgr.isLocked ? "Signed & Locked (Immutable)" : activeAgr.workflowStage.replace("_", " ").toUpperCase()) : "Pending Draft"}*\n• Condition Photos: *${ins ? `${ins.photos.filter((p) => p.phase === "move_in").length} Move-In / ${ins.photos.filter((p) => p.phase === "move_out").length} Move-Out` : "None uploaded yet"}*`,
      };
    }

    return {
      intent: wantsHandoff ? "human_handoff" : "tenant_balance_overview",
      handoffRequired: wantsHandoff,
      privacyBlocked: false,
      reply: `Hello *${tenant.fullName}* (*${tenant.plotName} — Unit ${tenant.unitNumber}*):\n\n• Billing Period: *${periodLabel}*\n• Expected: *${formatKES(tenant.expectedForPeriod, cur)}*\n• Paid: *${formatKES(tenant.paidForPeriod, cur)}*\n• Remaining Balance: *${formatKES(Math.max(0, tenant.balanceForPeriod), cur)}*\n• Paybill: *${ws.agency.paybillNumber}* · Account: *${ws.agency.accountPrefix}-${tenant.unitNumber}*${
        wantsHandoff
          ? `\n\n🙋 *Agent Handoff Logged:* I have alerted our Managing Agent (${ws.agency.phone}) to follow up with you directly.`
          : `\n\nAsk me about your *receipt*, *Paybill*, *lease/deposit*, or *30-day vacate notice*.`
      }`,
    };
  }

  // ---- CARETAKER SCOPE (ASSIGNED PLOTS ONLY — ZERO COMMISSION / LANDLORD PAYOUTS / PLOT EDITING) ----
  if (identity.role === "caretaker") {
    const forbiddenAsk =
      /\b(commission|payout|remit|remittance|net to landlord|edit plot|delete plot|change rent|agency settings|other agency)\b/i.test(
        q
      );
    if (forbiddenAsk) {
      return {
        intent: "privacy_blocked_caretaker",
        handoffRequired: false,
        privacyBlocked: true,
        reply: `🔒 *Role Permission Guard (Caretaker)*\n\nCaretakers have operational access to assigned plots (*${ws.plots.map((p) => p.name).join(", ") || "None"}*) for room status, M-Pesa SMS submission to Admin, Move-In/Move-Out photo inspections, 30-day vacate notice dispatches, and Step 1 lease approvals.\n\nPlot editing, agency settings, management commissions, and landlord payouts are strictly restricted to Agency Admins.`,
      };
    }

    const unpaidTenants = ws.tenants.filter(
      (t) => (t.status === "active" || t.status === "notice") && t.balanceForPeriod > 0
    );
    const pendingApprovals = ws.agreements.filter(
      (a) => a.requiresCaretakerApproval && !a.caretakerApprovedAt
    );
    const pendingNotices = ws.notices.filter((n) => n.status === "requested");

    if (/\b(arrears|unpaid|balance|who owes|pending)\b/i.test(q)) {
      const lines = unpaidTenants
        .slice(0, 8)
        .map(
          (t) =>
            `• [${t.plotName}] *${t.unitNumber}* — ${t.fullName} (${t.phone || "No phone"}): *${formatKES(t.balanceForPeriod, cur)}*`
        )
        .join("\n");
      return {
        intent: "caretaker_unpaid_list",
        handoffRequired: false,
        privacyBlocked: false,
        reply: `📋 *Unpaid Units on Your Assigned Plot(s) — ${periodLabel}*\n\n${
          lines || "All units on your assigned plots are cleared!"
        }\n\nReminder: Paste any received M-Pesa SMS under *Caretaker → Paste M-Pesa* to route for Admin approval.`,
      };
    }

    return {
      intent: wantsHandoff ? "human_handoff" : "caretaker_ops_summary",
      handoffRequired: wantsHandoff,
      privacyBlocked: false,
      reply: `🛠️ *Caretaker Operations Summary — ${identity.actorName}*\n• Assigned Plots (${ws.plots.length}): *${ws.plots.map((p) => p.name).join(", ") || "None assigned"}*\n• Active Units: *${ws.tenants.filter((t) => t.status === "active" || t.status === "notice").length}* (*${unpaidTenants.length}* with unpaid balance)\n• Pending Step 1 Agreement Approvals: *${pendingApprovals.length}*\n• Tenant 30-Day Vacate Requests to Dispatch: *${pendingNotices.length}*\n• Inspection Photos Logged: *${ws.inspections.reduce((s, i) => s + i.photos.length, 0)}*${
        wantsHandoff
          ? `\n\n🙋 *Handoff Logged:* Agency Admin (${ws.agency.phone}) has been notified.`
          : `\n\nAsk me for *unpaid units*, *pending lease approvals*, or *inspection status*.`
      }`,
    };
  }

  // ---- LANDLORD SCOPE (OWN PLOTS ONLY — NO PLOT EDITING OR OTHER LANDLORDS) ----
  if (identity.role === "landlord") {
    const blockedEdit =
      /\b(edit plot|delete plot|create plot|change commission|other landlord|other agency|all agencies)\b/i.test(
        q
      );
    if (blockedEdit) {
      return {
        intent: "privacy_blocked_landlord",
        handoffRequired: false,
        privacyBlocked: true,
        reply: `🔒 *Role Permission Guard (Landlord)*\n\nI can share full financial collections, arrears, tenant phone contacts, stamped statements, agreements, and inspections for *your own plots* (*${ws.plots.map((p) => p.name).join(", ")}*).\n\nEditing/deleting plots, altering commission rates, or accessing other landlords' properties is strictly restricted to Agency Admins.`,
      };
    }

    const totalExpected = ws.plots.reduce((s, p) => s + p.expectedRent, 0);
    const totalCollected = ws.plots.reduce((s, p) => s + p.collectedRent, 0);
    const totalArrears = Math.max(0, totalExpected - totalCollected);
    const totalCommission = Number(
      ws.plots.reduce((s, p) => s + p.commissionAmount, 0).toFixed(2)
    );
    const totalNet = Number(
      Math.max(0, totalCollected - totalCommission).toFixed(2)
    );

    if (/\b(phone|contact|tenant|arrears|unpaid)\b/i.test(q)) {
      const due = ws.tenants.filter(
        (t) =>
          (t.status === "active" || t.status === "notice") &&
          t.balanceForPeriod > 0
      );
      const list = (due.length > 0 ? due : ws.tenants)
        .slice(0, 8)
        .map(
          (t) =>
            `• [${t.plotName}] *${t.unitNumber}* — ${t.fullName} · 📞 ${t.phone || "No phone"} · Bal: *${formatKES(Math.max(0, t.balanceForPeriod), cur)}*`
        )
        .join("\n");
      return {
        intent: "landlord_tenant_contacts",
        handoffRequired: false,
        privacyBlocked: false,
        reply: `📞 *Tenant Contacts & Balances (${identity.actorName}) — ${periodLabel}*\n\n${list}`,
      };
    }

    const perPlotLines = ws.plots
      .map(
        (p) =>
          `• *${p.name}*: Collected ${formatKES(p.collectedRent, cur)} / ${formatKES(p.expectedRent, cur)} (${p.collectionRate}%) · ${p.commissionReceivable > 0 ? `Commission due to agency: *${formatKESDecimal(p.commissionReceivable, cur)}*` : `Net: *${formatKESDecimal(p.netLandlordPayable, cur)}*`}`
      )
      .join("\n");

    return {
      intent: wantsHandoff ? "human_handoff" : "landlord_portfolio_summary",
      handoffRequired: wantsHandoff,
      privacyBlocked: false,
      reply: `🏛️ *Landlord Portfolio Summary — ${identity.actorName} (${periodLabel})*\n\n• Total Expected (${ws.plots.length} plots): *${formatKES(totalExpected, cur)}*\n• Gross Collected: *${formatKES(totalCollected, cur)}*\n• Balance / Arrears: *${formatKES(totalArrears, cur)}*\n• Management Commission: *${formatKESDecimal(totalCommission, cur)}*\n• *Net Landlord Payable:* *${formatKESDecimal(totalNet, cur)}*\n\n*Per-Plot Breakdown:*\n${perPlotLines}${
        wantsHandoff
          ? `\n\n🙋 *Agent Handoff Logged:* Managing Agent (${ws.agency.phone}) has been notified.`
          : `\n\nAsk me for *tenant phone numbers*, *arrears*, or *bank verification status*.`
      }`,
    };
  }

  // ---- AGENCY ADMIN SCOPE (FULL SINGLE-AGENCY PORTFOLIO) ----
  const pendingMpesa = ws.mpesaSubmissions.filter(
    (s) => s.status === "pending_approval"
  ).length;
  const landlordLines = ws.landlordsSummary
    .slice(0, 6)
    .map(
      (l) =>
        `• *${l.landlordName}* (${l.plotCount} plots): Collected ${formatKES(l.collectedRent, cur)} / ${formatKES(l.expectedRent, cur)} · Net: ${formatKESDecimal(l.netLandlordPayable, cur)}${l.commissionReceivable > 0 ? ` · Owes commission: ${formatKESDecimal(l.commissionReceivable, cur)}` : ""}`
    )
    .join("\n");

  return {
    intent: wantsHandoff ? "human_handoff" : "admin_agency_summary",
    handoffRequired: wantsHandoff,
    privacyBlocked: false,
    reply: `📊 *Agency Executive Brief — ${brand} (${periodLabel})*\n\n• Plots: *${ws.plots.length}* · Active Units: *${ws.kpis.activeTenantsCount}*\n• Expected: *${formatKES(ws.kpis.totalExpected, cur)}*\n• Collected: *${formatKES(ws.kpis.totalCollected, cur)}* (${ws.kpis.collectionRate}%)\n• Arrears: *${formatKES(ws.kpis.totalBalance, cur)}* (${ws.kpis.arrearsTenantsCount} unpaid)\n• Management Commission: *${formatKESDecimal(ws.kpis.managementCommission, cur)}*\n• Pending Caretaker M-Pesa Approvals: *${pendingMpesa}*\n\n*Landlord Rollups:*\n${landlordLines || "No plots configured yet."}`,
  };
}

async function tryOpenAiScopedReply(
  identity: VerifiedIdentity,
  ws: WorkspacePayload,
  userMessage: string,
  fallbackReply: string
): Promise<{ reply: string; provider: "openai" | "rule_engine" }> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return { reply: fallbackReply, provider: "rule_engine" };
  }

  // Build strictly minimal scoped context JSON (zero cross-agency or cross-role fields)
  const scopedContext = {
    agency: {
      name: ws.agency.name,
      displayName: ws.agency.displayName,
      phone: ws.agency.phone,
      paybillNumber: ws.agency.paybillNumber,
      accountPrefix: ws.agency.accountPrefix,
      currency: ws.agency.currency,
    },
    billingPeriod: ws.billingPeriod,
    verifiedActor: {
      role: identity.role,
      name: identity.actorName,
      scope: identity.scopeSummary,
    },
    plots: ws.plots.map((p) => ({
      name: p.name,
      location: p.location,
      landlordName: p.landlordName,
      caretakerName: p.caretakerName || "None",
      activeTenants: p.activeTenants,
      expectedRent: identity.role === "tenant" ? undefined : p.expectedRent,
      collectedRent: identity.role === "tenant" ? undefined : p.collectedRent,
      balanceArrears: identity.role === "tenant" ? undefined : p.balanceArrears,
      commissionAmount:
        identity.role === "admin" || identity.role === "landlord"
          ? p.commissionAmount
          : undefined,
      netLandlordPayable:
        identity.role === "admin" || identity.role === "landlord"
          ? p.netLandlordPayable
          : undefined,
      commissionDueToAgency:
        identity.role === "admin" || identity.role === "landlord"
          ? p.commissionReceivable
          : undefined,
    })),
    tenants: ws.tenants.slice(0, 25).map((t) => ({
      plotName: t.plotName,
      unitNumber: t.unitNumber,
      fullName: t.fullName,
      phone: t.phone,
      monthlyRent: t.monthlyRent,
      paidForPeriod: t.paidForPeriod,
      balanceForPeriod: t.balanceForPeriod,
      rentDueDate: t.rentDueDate,
      payRentTo: tenantPayTo(t, ws.agency),
      status: t.status,
      lockoutActive: t.lockoutActive,
      lastMpesaCode: t.lastMpesaCode,
    })),
    policies: {
      rentDue: `${ordinal(ws.agency.terms.rentDueDay)} of every month by default; each tenant row has its own rentDueDate`,
      lockoutPenalty: "KES 1,000 + full outstanding arrears before unlocking",
      tenancyAgreementFee: "KES 1,000",
      vacateNotice: "30 days formal written notice",
      automatedReminders: "Before and after the due date until paid",
    },
  };

  try {
    const model = process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini";
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 380,
        messages: [
          {
            role: "system",
            content: `You are the official WhatsApp Property Management AI Assistant for ${ws.agency.name}.
STRICT PRIVACY & RBAC RULES:
1. Answer ONLY using the verified SCOPED_DATA below. NEVER invent numbers or mention data outside SCOPED_DATA.
2. Verified caller role is "${identity.role}".
   - If tenant: discuss ONLY their own unit/balance/receipts/policies. Refuse any request about other tenants, units, or landlord financials.
   - If caretaker: NEVER reveal management commission or landlord payout totals, and refuse plot editing requests.
   - If landlord: discuss ONLY their own plots, collections, tenant phones, commission, and net payout. Refuse plot editing or other landlords' data.
   - If guest: provide ONLY public contact/Paybill info.
3. Keep replies concise, WhatsApp-friendly (clear bullet points, KES formatting).
SCOPED_DATA: ${JSON.stringify(scopedContext)}`,
          },
          { role: "user", content: userMessage },
        ],
      }),
    });

    if (!res.ok) {
      return { reply: fallbackReply, provider: "rule_engine" };
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = json.choices?.[0]?.message?.content?.trim();
    if (!content) {
      return { reply: fallbackReply, provider: "rule_engine" };
    }
    return { reply: content, provider: "openai" };
  } catch {
    return { reply: fallbackReply, provider: "rule_engine" };
  }
}

export async function processWhatsAppAiChat(
  req: WhatsAppAiRequest
): Promise<WhatsAppAiResult> {
  const identity = await resolveVerifiedIdentity(req);
  const billingPeriod =
    req.billingPeriod && /^\d{4}-\d{2}$/.test(req.billingPeriod)
      ? req.billingPeriod
      : getCurrentPeriod();

  // Load STRICTLY role-scoped & agency-isolated workspace snapshot
  const scopedWs = await getWorkspacePayload(
    billingPeriod,
    identity.agencyId,
    identity.role === "guest"
      ? { role: "tenant", tenantId: "__guest_no_data__" }
      : {
          role: identity.role,
          landlordName: identity.landlordName,
          caretakerName: identity.caretakerName,
          tenantId: identity.tenantId,
        }
  );

  const ruleResult = buildRuleBasedReply(identity, scopedWs, req.message);

  // If privacy guard tripped, never even invoke LLM — respond deterministically with hard block
  const finalOutput = ruleResult.privacyBlocked
    ? { reply: ruleResult.reply, provider: "rule_engine" as const }
    : await tryOpenAiScopedReply(
        identity,
        scopedWs,
        req.message,
        ruleResult.reply
      );

  const logId = `wai-${crypto.randomUUID().slice(0, 12)}`;
  await db.insert(whatsappAiLogs).values({
    id: logId,
    agencyId: identity.agencyId,
    senderPhone: req.senderPhone || "",
    verifiedRole: identity.role,
    verifiedActorName: identity.actorName,
    scopeSummary: identity.scopeSummary,
    inboundMessage: req.message,
    aiReply: finalOutput.reply,
    intent: ruleResult.intent,
    handoffRequired: ruleResult.handoffRequired,
    privacyBlocked: ruleResult.privacyBlocked,
    channel: req.channel,
    provider: finalOutput.provider,
    whatsappMessageId: req.whatsappMessageId || "",
  });

  if (ruleResult.handoffRequired) {
    await db.insert(systemNotifications).values({
      id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
      agencyId: identity.agencyId,
      recipientRole: "agent",
      category: "whatsapp_ai_handoff",
      title: `WhatsApp AI Handoff (${identity.role.toUpperCase()}: ${identity.actorName})`,
      message: `Inbound: "${req.message.slice(0, 180)}" · Scope: ${identity.scopeSummary}`,
      relatedId: logId,
    });
  }

  await logAuditEntry({
    agencyId: identity.agencyId,
    actorRole: identity.role,
    actorName: identity.actorName,
    action: ruleResult.privacyBlocked
      ? "whatsapp_ai_privacy_blocked"
      : ruleResult.handoffRequired
      ? "whatsapp_ai_handoff"
      : "whatsapp_ai_replied",
    entityType: "whatsapp_ai",
    entityId: logId,
    summary: `WhatsApp AI [${req.channel}/${finalOutput.provider}] (${identity.role}: ${identity.actorName}) intent=${ruleResult.intent}${ruleResult.privacyBlocked ? " [PRIVACY BLOCKED]" : ""}${ruleResult.handoffRequired ? " [HANDOFF]" : ""}`,
  });

  return {
    logId,
    agencyId: identity.agencyId,
    verifiedRole: identity.role,
    verifiedActorName: identity.actorName,
    scopeSummary: identity.scopeSummary,
    reply: finalOutput.reply,
    intent: ruleResult.intent,
    handoffRequired: ruleResult.handoffRequired,
    privacyBlocked: ruleResult.privacyBlocked,
    provider: finalOutput.provider,
  };
}
