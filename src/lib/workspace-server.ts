import { buildTotalPayable } from "./total-payable";
import { waterBillDetails } from "./water-readings";
import { effectivePowerMode, isPrepaidPowerMode } from "./utility-billing";
import { loadWaterPaid, withNetWater } from "./water-balance";
import { computeWaterLedger, effectiveWaterEntryMode } from "./water-billing";
import { db } from "@/db";
import {
  agencies,
  agreements,
  auditLogs,
  backupLogs,
  bankMessages,
  houseInspections,
  inspectionPhotos,
  managementLetters,
  mpesaSubmissions,
  payments,
  plots,
  reminderRuns,
  reminderSchedules,
  remittances,
  systemNotifications,
  tenantMessages,
  tenants,
  vacateNotices,
  whatsappAiLogs,
} from "@/db/schema";
import { DEFAULT_AGENCY_ID, withDatabaseReady } from "@/db/bootstrap";
import {
  agencyTerms,
  commissionOn,
  rentIsOverdue,
  resolvePlotTerms,
  tenantRentDueDate,
} from "./plot-terms";
import {
  effectiveRepairRules,
  repairSettlementModeLabel,
  rentCollectionModeLabel,
} from "./repair-routing";
import {
  normalizeSocialLinks,
  resolvePenaltyRail,
  resolveRentRail,
  resolveWorkspaceRentRail,
} from "./split-rails";
import { payToLabel } from "./pay-to";
import { eatDateISO } from "./time-eat";
import { agencyUsers, mpesaIngestionEvents, pendingApprovals, portalAccessLinks } from "@/db/schema";
import {
  STAFF_ROLE_LABELS,
  normalizeStaffRole,
  staffCanSeePlot,
} from "./staff";
import {
  depositCredit,
  depositOnFile,
  isVoidedPayment,
  rentCredit,
  waterCredit,
} from "./payment-allocation";
import { APPROVAL_KIND_LABELS, buildPendingApprovalItem } from "./approvals";
import { describeRails, loadAgencyRails } from "./payment-rails";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  compareUnitsNatural,
  getCurrentPeriod,
  shiftPeriod,
} from "@/lib/format";
import type {
  AgencySummaryItem,
  AgreementItem,
  AgreementVersionEntry,
  AgreementWorkflowStage,
  AuditLogItem,
  BackupLogItem,
  BankMessageItem,
  CaretakerAssignmentSummary,
  HouseInspectionItem,
  InspectionPhase,
  InspectionPhotoCondition,
  InspectionPhotoItem,
  LandlordPortfolioSummary,
  ManagementLetterItem,
  MpesaSubmissionItem,
  WhatsAppAiLogItem,
  WhatsAppReceiptStatus,
  PaymentItem,
  PlotSummary,
  ViewRole,
  ReminderRunItem,
  ReminderScheduleItem,
  RemittanceItem,
  StampBorderStyle,
  StampMode,
  StampPosition,
  SystemNotificationItem,
  TenantLedgerItem,
  TenantMessageItem,
  TenantPaymentStatus,
  VacateNoticeItem,
  VacateNoticeStatus,
  WorkspaceKpis,
  WorkspacePayload,
} from "@/lib/types";

function normalizeStampMode(val: string | undefined): StampMode {
  return val === "image" ? "image" : "generated";
}

function normalizeBorderStyle(val: string | undefined): StampBorderStyle {
  if (
    val === "double-circle" ||
    val === "rectangle-double" ||
    val === "badge-oval" ||
    val === "dashed-rect"
  ) {
    return val;
  }
  return "double-circle";
}

function normalizeStampPosition(val: string | undefined): StampPosition {
  if (
    val === "bottom-right" ||
    val === "bottom-left" ||
    val === "top-right" ||
    val === "center-watermark"
  ) {
    return val;
  }
  return "bottom-right";
}

function normalizeWorkflowStage(val: string | undefined): AgreementWorkflowStage {
  if (
    val === "draft" ||
    val === "pending_caretaker" ||
    val === "pending_agent" ||
    val === "pending_landlord" ||
    val === "pending_tenant" ||
    val === "executed"
  ) {
    return val;
  }
  return "executed";
}

function normalizeNoticeStatus(val: string | undefined): VacateNoticeStatus {
  if (
    val === "draft" ||
    val === "requested" ||
    val === "dispatched" ||
    val === "signed" ||
    val === "completed" ||
    val === "cancelled"
  ) {
    return val;
  }
  return "requested";
}

function parseVersionHistory(raw: string | undefined): AgreementVersionEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export interface WorkspaceScopeOptions {
  role?: ViewRole;
  landlordName?: string;
  caretakerName?: string;
  tenantId?: string;
  /** Display name of the signed-in actor (used to match AI/audit channels). */
  actorName?: string;
  /** `agency_users.id` of the signed-in staff user ("" for legacy logins). */
  staffUserId?: string;
  /** `agency_owner` | `office_manager` | `field_agent`. */
  staffRole?: string;
}

export async function getWorkspacePayload(
  requestedPeriod?: string,
  requestedAgencyId?: string,
  scope?: WorkspaceScopeOptions
): Promise<WorkspacePayload> {
  const billingPeriod =
    requestedPeriod && /^\d{4}-\d{2}$/.test(requestedPeriod)
      ? requestedPeriod
      : getCurrentPeriod();

  return withDatabaseReady<WorkspacePayload>(async () => {
    const allAgencyRows = await db
      .select()
      .from(agencies)
      .orderBy(desc(agencies.isPrimary), asc(agencies.createdAt));

    const agencyRow =
      (requestedAgencyId
        ? allAgencyRows.find((a) => a.id === requestedAgencyId)
        : undefined) ??
      allAgencyRows.find((a) => a.id === DEFAULT_AGENCY_ID) ??
      allAgencyRows[0];

    const activeAgencyId = agencyRow?.id ?? DEFAULT_AGENCY_ID;

    const plotRows = await db
      .select()
      .from(plots)
      .where(eq(plots.agencyId, activeAgencyId))
      .orderBy(asc(plots.name));

    const plotIds = plotRows.map((p) => p.id);

    const [
      tenantRows,
      paymentRows,
      agreementRows,
      remittanceRows,
      messageRows,
      noticeRows,
      mpesaSubRows,
      bankMsgRows,
      scheduleRows,
      runRows,
      notifRows,
      inspectionRows,
      inspectionPhotoRows,
      mgmtLetterRows,
      auditLogRows,
      waAiLogRows,
      logRows,
      portalLinkRows,
    ] = await Promise.all([
      plotIds.length > 0
        ? db.select().from(tenants).where(inArray(tenants.plotId, plotIds))
        : Promise.resolve([]),
      plotIds.length > 0
        ? db
            .select()
            .from(payments)
            .where(inArray(payments.plotId, plotIds))
            .orderBy(desc(payments.paymentDate), desc(payments.createdAt))
        : Promise.resolve([]),
      plotIds.length > 0
        ? db
            .select()
            .from(agreements)
            .where(inArray(agreements.plotId, plotIds))
            .orderBy(desc(agreements.startDate), desc(agreements.createdAt))
        : Promise.resolve([]),
      plotIds.length > 0
        ? db
            .select()
            .from(remittances)
            .where(inArray(remittances.plotId, plotIds))
            .orderBy(
              desc(remittances.remittanceDate),
              desc(remittances.createdAt)
            )
        : Promise.resolve([]),
      plotIds.length > 0
        ? db
            .select()
            .from(tenantMessages)
            .where(inArray(tenantMessages.plotId, plotIds))
            .orderBy(desc(tenantMessages.createdAt))
            .limit(200)
        : Promise.resolve([]),
      db
        .select()
        .from(vacateNotices)
        .where(eq(vacateNotices.agencyId, activeAgencyId))
        .orderBy(desc(vacateNotices.createdAt)),
      db
        .select()
        .from(mpesaSubmissions)
        .where(eq(mpesaSubmissions.agencyId, activeAgencyId))
        .orderBy(desc(mpesaSubmissions.createdAt))
        .limit(120),
      db
        .select()
        .from(bankMessages)
        .where(eq(bankMessages.agencyId, activeAgencyId))
        .orderBy(desc(bankMessages.createdAt))
        .limit(120),
      db
        .select()
        .from(reminderSchedules)
        .where(eq(reminderSchedules.agencyId, activeAgencyId))
        .limit(1),
      db
        .select()
        .from(reminderRuns)
        .where(eq(reminderRuns.agencyId, activeAgencyId))
        .orderBy(desc(reminderRuns.createdAt))
        .limit(30),
      db
        .select()
        .from(systemNotifications)
        .where(eq(systemNotifications.agencyId, activeAgencyId))
        .orderBy(desc(systemNotifications.createdAt))
        .limit(80),
      db
        .select()
        .from(houseInspections)
        .where(eq(houseInspections.agencyId, activeAgencyId))
        .orderBy(desc(houseInspections.updatedAt)),
      db
        .select()
        .from(inspectionPhotos)
        .where(eq(inspectionPhotos.agencyId, activeAgencyId))
        .orderBy(asc(inspectionPhotos.areaLabel), desc(inspectionPhotos.createdAt)),
      db
        .select()
        .from(managementLetters)
        .where(eq(managementLetters.agencyId, activeAgencyId))
        .orderBy(desc(managementLetters.updatedAt)),
      db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.agencyId, activeAgencyId))
        .orderBy(desc(auditLogs.createdAt))
        .limit(100),
      db
        .select()
        .from(whatsappAiLogs)
        .where(eq(whatsappAiLogs.agencyId, activeAgencyId))
        .orderBy(desc(whatsappAiLogs.createdAt))
        .limit(100),
      db
        .select()
        .from(backupLogs)
        .where(eq(backupLogs.agencyId, activeAgencyId))
        .orderBy(desc(backupLogs.createdAt))
        .limit(12),
      db
        .select({
          id: portalAccessLinks.id,
          tenantId: portalAccessLinks.tenantId,
          deliveryStatus: portalAccessLinks.deliveryStatus,
          deliveryError: portalAccessLinks.deliveryError,
          deliveryAt: portalAccessLinks.deliveryAt,
        })
        .from(portalAccessLinks)
        .where(
          and(
            eq(portalAccessLinks.agencyId, activeAgencyId),
            eq(portalAccessLinks.role, "tenant"),
            eq(portalAccessLinks.isActive, true),
            eq(portalAccessLinks.revokedAt, "")
          )
        )
        .orderBy(asc(portalAccessLinks.createdAt)),
    ]);

    // Newest live link per tenant, preferring one that was actually delivered.
    const portalLinkByTenant = new Map<string, (typeof portalLinkRows)[number]>();
    // Delivery details are for the agency console only.
    for (const link of (scope?.role ?? "admin") === "admin" ? portalLinkRows : []) {
      const current = portalLinkByTenant.get(link.tenantId);
      if (!current || current.deliveryStatus !== "sent" || link.deliveryStatus === "sent") {
        portalLinkByTenant.set(link.tenantId, link);
      }
    }

    const resolvedAgency = agencyRow ?? {
      id: DEFAULT_AGENCY_ID,
      slug: "ambua-nest",
      name: "Ambua Nest Realty",
      displayName: "Ambua Nest Realty",
      defaultCommissionRate: 5,
      currency: "KES",
      phone: "+254 718 442 910",
      secondaryPhone: "",
      email: "management@ambuanestrealty.co.ke",
      address: "Eldoret CBD, Uasin Gishu County, Kenya",
      paybillNumber: "522533",
      accountPrefix: "AMBUA",
      paybillNotes:
        "Pay via M-Pesa Paybill 522533 · Account: Unit Number / Tenant Name.",
      receiptThankYouNote:
        "Thank you for your timely rent payment! We appreciate you as a valued tenant of Ambua Nest Realty.",
      logoUrl: "",
      logoScale: 100,
      stampMode: "generated",
      stampImageUrl: "",
      stampTitle: "AMBUA NEST REALTY",
      stampSubtitle: "ELDORET • OFFICIAL",
      stampFooter: "PAID & VERIFIED",
      stampColor: "#0F3D2E",
      stampBorderStyle: "double-circle",
      stampRotation: -8,
      stampOpacity: 0.88,
      stampPosition: "bottom-right",
      stampScale: 100,
      agentSignatureName: "Ambua Nest Managing Agent",
      agentSignatureTitle: "Authorized Managing Agent",
      agentSignatureUrl: "",
      whatsappAutoSend: true,
      planTier: "starter_1000",
      subscriptionStatus: "active",
      trialStartedAt: "",
      trialEndsAt: "",
      monthlyPlanPrice: 1000,
      showPoweredBy: true,
      isPrimary: true,
      ownerName: "Ambua Nest Admin",
      businessRegNo: "BN-P7SEBWY7",
      kraPin: "A017460595Z",
      contactEmail: "eldorethousefinder.helpdesk@gmail.com",
      registeredAddress: "Floor 001, Room 001, Langas Road, Eldoret",
      accountingYearEnd: "12-31",
    };

    /**
     * TRIAL ISOLATION: the workspace switcher must never expose other agencies
     * to a subscribing agency. Only the platform owner's own session sees the
     * full list; everyone else sees exactly one entry — theirs.
     */
    const requesterIsPlatformOwner = Boolean(
      agencyRow?.isPlatformOwner || agencyRow?.isPrimary
    );
    const visibleAgencyRows = requesterIsPlatformOwner
      ? allAgencyRows
      : allAgencyRows.filter((a) => a.id === activeAgencyId);

    const agenciesList: AgencySummaryItem[] = visibleAgencyRows.map((a) => ({
      id: a.id,
      slug: a.slug,
      name: a.name,
      displayName: a.displayName,
      planTier: a.planTier,
      subscriptionStatus: a.subscriptionStatus,
      trialEndsAt: a.trialEndsAt,
      monthlyPlanPrice: Number(a.monthlyPlanPrice) || 1000,
      isPrimary: Boolean(a.isPrimary),
    }));

    const plotMap = new Map(plotRows.map((p) => [p.id, p]));
    const tenantMap = new Map(tenantRows.map((t) => [t.id, t]));

    const periodPaymentsByTenant = new Map<
      string,
      { total: number; count: number; lastCode: string; lastDate: string }
    >();

    const periodSet = new Set<string>([
      getCurrentPeriod(),
      shiftPeriod(getCurrentPeriod(), -1),
      shiftPeriod(getCurrentPeriod(), -2),
      shiftPeriod(getCurrentPeriod(), 1),
      billingPeriod,
    ]);

    const depositReceiptedByTenant = new Map<string, number>();

    for (const p of paymentRows) {
      if (isVoidedPayment(p)) continue;
      const deposit = depositCredit(p);
      if (deposit > 0) {
        depositReceiptedByTenant.set(
          p.tenantId,
          (depositReceiptedByTenant.get(p.tenantId) ?? 0) + deposit
        );
      }
      if (p.billingPeriod) periodSet.add(p.billingPeriod);
      if (p.billingPeriod === billingPeriod) {
        const existing = periodPaymentsByTenant.get(p.tenantId) ?? {
          total: 0,
          count: 0,
          lastCode: "",
          lastDate: "",
        };
        existing.total += rentCredit(p);
        existing.count += 1;
        if (!existing.lastDate || p.paymentDate >= existing.lastDate) {
          existing.lastDate = p.paymentDate;
          existing.lastCode = p.mpesaCode || existing.lastCode;
        }
        periodPaymentsByTenant.set(p.tenantId, existing);
      }
    }

    for (const r of remittanceRows) {
      if (r.billingPeriod) periodSet.add(r.billingPeriod);
    }

    // Water ledger inputs: RAW billed columns (withNetWater nets payments off
    // its copies, so the gross B/F/current figures come from tenantRows) plus
    // each tenant's total water payments and latest water M-Pesa payment.
    const rawTenantById = new Map(tenantRows.map((row) => [row.id, row]));
    const waterPaidByTenant = await loadWaterPaid(
      activeAgencyId,
      tenantRows.map((row) => row.id)
    );
    const lastWaterByTenant = new Map<string, { code: string; date: string }>();
    for (const p of paymentRows) {
      if (waterCredit(p) <= 0 || lastWaterByTenant.has(p.tenantId)) continue;
      lastWaterByTenant.set(p.tenantId, {
        code: p.mpesaCode || "",
        date: p.paymentDate || "",
      });
    }
    const waterLedgerFor = (tenantId: string) => {
      const raw = rawTenantById.get(tenantId);
      return computeWaterLedger({
        currentWaterBill: Number(raw?.currentWaterBill) || 0,
        waterArrears: Number(raw?.waterArrears) || 0,
        waterPaidApplied: Number(raw?.waterPaidApplied) || 0,
        waterPaid: waterPaidByTenant.get(tenantId) ?? 0,
      });
    };

    // Build enriched tenants and apply natural room ordering grouped by plot name
    const netTenants = await withNetWater(activeAgencyId, tenantRows);
    const waterDetails = await waterBillDetails(activeAgencyId, netTenants);
    const today = eatDateISO();
    const enrichedTenants: TenantLedgerItem[] = netTenants
      .map((t) => {
        const plot = plotMap.get(t.plotId);
        const terms = resolvePlotTerms(plot, resolvedAgency);
        const rentDueDate = tenantRentDueDate(billingPeriod, terms, t.moveInDate);
        const tenantPaysWater = (plot?.waterResponsibility || "tenant") === "tenant";
        const powerDue =
          (plot?.powerResponsibility || "tenant") === "tenant" &&
          !isPrepaidPowerMode(effectivePowerMode(plot?.powerMode, t.powerModeOverride))
            ? (Number(t.currentPowerBill) || 0) + (Number(t.powerArrears) || 0)
            : 0;
        const payStats = periodPaymentsByTenant.get(t.id);
        const isActive = t.status === "active" || t.status === "notice";
        const lockoutActive = Boolean(t.lockoutActive);
        const lockoutPenaltyDue = lockoutActive
          ? Math.max(0, Number(t.lockoutPenaltyDue) || 1000)
          : 0;
        const expectedForPeriod = isActive
          ? (Number(t.monthlyRent) || 0) +
            Math.max(0, Number(t.arrearsBroughtForward) || 0) +
            lockoutPenaltyDue
          : 0;
        const paidForPeriod = payStats?.total ?? 0;
        const balanceForPeriod = expectedForPeriod - paidForPeriod;

        let paymentStatus: TenantPaymentStatus;
        if (t.status === "vacant") {
          paymentStatus = "vacant";
        } else if (!isActive) {
          paymentStatus = "vacated";
        } else if (expectedForPeriod > 0 && paidForPeriod > expectedForPeriod) {
          paymentStatus = "overpaid";
        } else if (balanceForPeriod <= 0) {
          paymentStatus = "paid";
        } else if (
          !rentIsOverdue(rentDueDate, terms, today) &&
          paidForPeriod >= expectedForPeriod - (Number(t.monthlyRent) || 0)
        ) {
          // Older arrears and penalties are covered; only this month's rent is open.
          paymentStatus = "due_soon";
        } else if (paidForPeriod > 0) {
          paymentStatus = "partial";
        } else {
          paymentStatus = "arrears";
        }

        return {
          id: t.id,
          plotId: t.plotId,
          plotName: plot?.name ?? "Unknown Plot",
          landlordName: plot?.landlordName ?? "Benedict Nyatangi",
          caretakerName: plot?.caretakerName ?? "",
          collectionMode: terms.collectionMode,
          rentDueDay: terms.rentDueDay,
          rentDueDate,
          payTo: agencyRow ? payToLabel(agencyRow, plot) : "",
          unitNumber: t.unitNumber,
          fullName: t.fullName,
          phone: t.phone,
          idNumber: t.idNumber,
          monthlyRent: Number(t.monthlyRent) || 0,
          depositAmount: Number(t.depositAmount) || 0,
          depositReceipted: depositReceiptedByTenant.get(t.id) ?? 0,
          depositOnFile: depositOnFile(
            t.depositAmount,
            depositReceiptedByTenant.get(t.id) ?? 0
          ),
          arrearsBroughtForward: Number(t.arrearsBroughtForward) || 0,
          status: t.status,
          lockoutActive,
          lockoutPenaltyDue,
          agreementFeePaid: Boolean(t.agreementFeePaid),
          moveInDate: t.moveInDate,
          notes: t.notes,
          expectedForPeriod,
          paidForPeriod,
          balanceForPeriod,
          paymentStatus,
          lastMpesaCode: payStats?.lastCode ?? "",
          lastPaymentDate: payStats?.lastDate ?? "",
          paymentCountForPeriod: payStats?.count ?? 0,
          currentWaterBill: Number(t.currentWaterBill) || 0,
          waterArrears: Number(t.waterArrears) || 0,
          waterTotalDue:
            (Number(t.currentWaterBill) || 0) + (Number(t.waterArrears) || 0),
          waterArrearsBf: waterLedgerFor(t.id).arrearsBf,
          waterCurrentGross: waterLedgerFor(t.id).currentBill,
          waterPaid: waterLedgerFor(t.id).paid,
          waterCredit: waterLedgerFor(t.id).credit,
          waterBalance: waterLedgerFor(t.id).balance,
          waterStatus: waterLedgerFor(t.id).status,
          lastWaterMpesaCode: lastWaterByTenant.get(t.id)?.code ?? "",
          lastWaterPaymentDate: lastWaterByTenant.get(t.id)?.date ?? "",
          waterBillingMode: effectiveWaterEntryMode(
            plot?.waterBillingMode,
            t.waterBillingModeOverride
          ),
          waterBillingModeOverride: t.waterBillingModeOverride || "",
          waterCurrentMode: t.waterCurrentMode || "",
          payable: isActive
            ? buildTotalPayable({
                monthlyRent: Number(t.monthlyRent) || 0,
                arrearsBroughtForward: Math.max(0, Number(t.arrearsBroughtForward) || 0),
                lockoutPenalty: lockoutPenaltyDue,
                rentPaid: paidForPeriod,
                waterCurrent: tenantPaysWater ? t.currentWaterBill : 0,
                waterArrears: tenantPaysWater ? t.waterArrears : 0,
                waterCredit: tenantPaysWater ? t.waterCredit : 0,
                waterBill: waterDetails.get(t.id),
                powerDue,
              })
            : { lines: [], total: 0, rentBalance: 0, waterBalance: 0, waterCredit: 0 },
          paymentPlanActive: t.paymentPlanActive,
          paymentPlanNote: t.paymentPlanNote,
          waterBillingMonth: t.waterBillingMonth,
          waterAccountNo: t.waterAccountNo,
          plotWaterPaybillBusinessNo: plot?.waterPaybillBusinessNo ?? "",
          plotWaterPaybillAccountNo: plot?.waterPaybillAccountNo ?? "",
          createdByName: t.createdByName || "",
          approvedByName: t.approvedByName || "",
          approvalStatus: t.approvalStatus || "approved",
          portalLinkStatus: portalLinkByTenant.get(t.id)?.deliveryStatus ?? "",
          portalLinkId: portalLinkByTenant.get(t.id)?.id ?? "",
          portalLinkSentAt:
            portalLinkByTenant.get(t.id)?.deliveryAt?.toISOString() ?? "",
          portalLinkError: portalLinkByTenant.get(t.id)?.deliveryError ?? "",
        };
      })
      .sort((a, b) => {
        const plotCmp = a.plotName.localeCompare(b.plotName, undefined, {
          sensitivity: "base",
        });
        if (plotCmp !== 0) return plotCmp;
        const unitCmp = compareUnitsNatural(a.unitNumber, b.unitNumber);
        if (unitCmp !== 0) return unitCmp;
        return a.fullName.localeCompare(b.fullName);
      });

    const enrichedPlots: PlotSummary[] = plotRows.map((plot) => {
      const plotTenants = enrichedTenants.filter((t) => t.plotId === plot.id);
      const activeTenantsList = plotTenants.filter(
        (t) => t.status === "active" || t.status === "notice"
      );
      const expectedRent = activeTenantsList.reduce(
        (sum, t) => sum + t.expectedForPeriod,
        0
      );
      const collectedRent = plotTenants.reduce(
        (sum, t) => sum + t.paidForPeriod,
        0
      );
      const balanceArrears = activeTenantsList
        .filter((t) => t.paymentStatus === "arrears" || t.paymentStatus === "partial")
        .reduce((sum, t) => sum + t.balanceForPeriod, 0);
      const terms = resolvePlotTerms(plot, resolvedAgency);
      const direct = terms.collectionMode === "direct_to_landlord";
      const commissionAmount = commissionOn(collectedRent, terms);
      const netLandlordPayable = direct
        ? 0
        : Number(Math.max(0, collectedRent - commissionAmount).toFixed(2));
      const collectionRate =
        expectedRent > 0
          ? Math.min(100, Math.round((collectedRent / expectedRent) * 100))
          : collectedRent > 0
          ? 100
          : 0;

      return {
        id: plot.id,
        agencyId: plot.agencyId,
        name: plot.name,
        code: plot.code,
        location: plot.location,
        landlordName: plot.landlordName,
        landlordPhone: plot.landlordPhone,
        caretakerName: plot.caretakerName || "",
        caretakerPhone: plot.caretakerPhone || "",
        terms,
        overrides: {
          collectionMode: plot.collectionMode,
          commissionType: plot.commissionType,
          commissionRate: plot.commissionRate,
          commissionFlat: plot.commissionFlat,
          rentDueDay: plot.rentDueDay,
          rentGraceDays: plot.rentGraceDays,
          settlementStartDay: plot.settlementStartDay,
          settlementEndDay: plot.settlementEndDay,
          settlementMonthOffset: plot.settlementMonthOffset,
        },
        landlordPaybill: plot.landlordPaybill,
        landlordTill: plot.landlordTill,
        landlordBankName: plot.landlordBankName,
        landlordBankAccount: plot.landlordBankAccount,
        remitUtilities: plot.remitUtilities,
        waterBillingMode: effectiveWaterEntryMode(plot.waterBillingMode, ""),
        waterRatePerUnit: Number(plot.waterRatePerUnit) || 0,
        serviceFeeAmount: Number(plot.serviceFeeAmount) || 0,
        serviceFeeLabel: plot.serviceFeeLabel,
        totalUnits: Math.max(plot.totalUnits, activeTenantsList.length),
        notes: plot.notes,
        houseRules: plot.houseRules || "",
        announcements: plot.announcements || "",
        restrictedAgentIds: plot.restrictedAgentIds || "",
        managedBy: plot.managedBy === "LANDLORD" ? "LANDLORD" : "AGENT",
        waterPaybillBusinessNo: plot.waterPaybillBusinessNo || "",
        waterPaybillAccountNo: plot.waterPaybillAccountNo || "",
        // Effective repair routing (property override → workspace default).
        repairRouting: (() => {
          const rules = effectiveRepairRules(plot, resolvedAgency);
          return {
            rentCollectionMode: rules.rentCollectionMode,
            rentCollectionLabel: rentCollectionModeLabel(rules.rentCollectionMode),
            repairSettlementMode: rules.repairSettlementMode,
            repairSettlementLabel: repairSettlementModeLabel(rules.repairSettlementMode),
            autoApproveRepairLimitKes: rules.autoApproveRepairLimitKes,
            defaultVendorId: rules.defaultVendorId,
            autoDispatchAssignedVendor: rules.autoDispatchAssignedVendor,
          };
        })(),
        rentCollectionModeOverride: plot.rentCollectionMode || "",
        repairSettlementModeOverride: plot.repairSettlementMode || "",
        autoApproveRepairLimitOverride:
          plot.autoApproveRepairLimitKes === null
            ? null
            : Number(plot.autoApproveRepairLimitKes),
        // Split payment rails (0033): where RENT goes vs where penalties and
        // agency fees go. Property override → landlord rail → workspace rail.
        rentRail: resolveRentRail(plot, resolvedAgency),
        penaltyRail: resolvePenaltyRail(plot, resolvedAgency),
        rentPaybillOverride: plot.rentPaybill || "",
        rentTillOverride: plot.rentTill || "",
        rentAccountNameOverride: plot.rentAccountName || "",
        penaltyTillOverride: plot.penaltyTill || "",
        penaltyPaybillOverride: plot.penaltyPaybill || "",
        penaltyAccountNameOverride: plot.penaltyAccountName || "",
        activeTenants: activeTenantsList.length,
        totalTenants: plotTenants.length,
        expectedRent,
        collectedRent,
        balanceArrears,
        commissionAmount,
        netLandlordPayable,
        commissionReceivable: direct ? commissionAmount : 0,
        collectionRate,
      };
    });

    const totalExpected = enrichedPlots.reduce(
      (sum, p) => sum + p.expectedRent,
      0
    );
    const totalCollected = enrichedPlots.reduce(
      (sum, p) => sum + p.collectedRent,
      0
    );
    const totalBalance = Math.max(0, totalExpected - totalCollected);
    const managementCommission = Number(
      enrichedPlots
        .reduce((sum, p) => sum + p.commissionAmount, 0)
        .toFixed(2)
    );
    const netLandlordPayable = Number(
      enrichedPlots.reduce((sum, p) => sum + p.netLandlordPayable, 0).toFixed(2)
    );
    const activeTenants = enrichedTenants.filter(
      (t) => t.status === "active" || t.status === "notice"
    );

    const kpis: WorkspaceKpis = {
      totalExpected,
      totalCollected,
      totalBalance,
      managementCommission,
      effectiveCommissionRate:
        totalCollected > 0
          ? Number(((managementCommission / totalCollected) * 100).toFixed(2))
          : agencyTerms(resolvedAgency).commissionRate,
      netLandlordPayable,
      commissionReceivable: Number(
        enrichedPlots.reduce((sum, p) => sum + p.commissionReceivable, 0).toFixed(2)
      ),
      collectionRate:
        totalExpected > 0
          ? Math.min(100, Math.round((totalCollected / totalExpected) * 100))
          : totalCollected > 0
          ? 100
          : 0,
      activeTenantsCount: activeTenants.length,
      paidTenantsCount: activeTenants.filter(
        (t) => t.paymentStatus === "paid" || t.paymentStatus === "overpaid"
      ).length,
      partialTenantsCount: activeTenants.filter(
        (t) => t.paymentStatus === "partial"
      ).length,
      arrearsTenantsCount: activeTenants.filter(
        (t) => t.paymentStatus === "arrears"
      ).length,
      totalPlotsCount: enrichedPlots.length,
    };

    const allPayments: PaymentItem[] = paymentRows.map((p) => {
      const tenant = tenantMap.get(p.tenantId);
      const plot = plotMap.get(p.plotId);
      return {
        id: p.id,
        plotId: p.plotId,
        plotName: plot?.name ?? "Unknown Plot",
        tenantId: p.tenantId,
        tenantName: tenant?.fullName ?? "Unknown Tenant",
        unitNumber: tenant?.unitNumber ?? "—",
        amount: Number(p.amount) || 0,
        mpesaCode: p.mpesaCode,
        paymentMethod: p.paymentMethod,
        paymentDate: p.paymentDate,
        billingPeriod: p.billingPeriod,
        notes: p.notes,
        paymentMode: p.paymentMode || "",
        receivingMode: p.receivingMode || "",
        chargeType: p.chargeType || "rent",
        rentAmount: Number(p.rentAmount) || 0,
        waterAmount: Number(p.waterAmount) || 0,
        powerAmount: Number(p.powerAmount) || 0,
        penaltyAmount: Number(p.penaltyAmount) || 0,
        depositAmount: Number(p.depositAmount) || 0,
        splitGroupId: p.splitGroupId,
        splitParentId: p.splitParentId,
        approvalStage: p.approvalStage,
        voidedAt: p.voidedAt,
        voidReason: p.voidReason,
        voidedByName: p.voidedByName,
        bankVerified: Boolean(p.bankVerified),
        bankVerifiedAt: p.bankVerifiedAt || "",
        whatsappReceiptStatus: (
          p.whatsappReceiptStatus === "sent" ||
          p.whatsappReceiptStatus === "pending" ||
          p.whatsappReceiptStatus === "failed"
            ? p.whatsappReceiptStatus
            : "manual_ready"
        ) as WhatsAppReceiptStatus,
        whatsappReceiptSentAt: p.whatsappReceiptSentAt || "",
        whatsappReceiptError: p.whatsappReceiptError || "",
        whatsappReceiptMessageId: p.whatsappReceiptMessageId || "",
        createdAt: p.createdAt.toISOString(),
        createdByName: p.createdByName || "",
        approvedAt: p.approvedAt || "",
        approvedByRole: p.approvedByRole || "",
        agencySignatureSnapshot: p.agencySignatureSnapshot || "",
        agencySignerName: p.agencySignerName || "",
        agencySignerTitle: p.agencySignerTitle || "",
        agencyStampJson: p.agencyStampJson || "{}",
        landlordSignatureSnapshot: p.landlordSignatureSnapshot || "",
        landlordStampJson: p.landlordStampJson || "{}",
        landlordSignedAt: p.landlordSignedAt || "",
        landlordSignedByName: p.landlordSignedByName || "",
        approvedByName: p.approvedByName || "",
        approvalStatus: p.approvalStatus || "approved",
      };
    });
    // Voided rows leave every list and total; admins still see them separately.
    const enrichedPayments = allPayments.filter((p) => !isVoidedPayment(p));
    const voidedPayments =
      (scope?.role ?? "admin") === "admin" ? allPayments.filter((p) => isVoidedPayment(p)) : [];

    const enrichedAgreements: AgreementItem[] = agreementRows.map((a) => {
      const tenant = tenantMap.get(a.tenantId);
      const plot = plotMap.get(a.plotId);
      return {
        id: a.id,
        plotId: a.plotId,
        plotName: plot?.name ?? "Unknown Plot",
        landlordName: plot?.landlordName ?? "Benedict Nyatangi",
        caretakerName: plot?.caretakerName ?? "",
        tenantId: a.tenantId,
        tenantName: tenant?.fullName ?? "Unknown Tenant",
        unitNumber: tenant?.unitNumber ?? "—",
        startDate: a.startDate,
        endDate: a.endDate,
        monthlyRent: Number(a.monthlyRent) || 0,
        depositAmount: Number(a.depositAmount) || 0,
        status: a.status,
        terms: a.terms,
        signedAt: a.signedAt,
        signToken: a.signToken || `tok-${a.id}`,
        workflowStage: normalizeWorkflowStage(a.workflowStage),
        requiresCaretakerApproval: Boolean(a.requiresCaretakerApproval),
        caretakerApprovedAt: a.caretakerApprovedAt || "",
        caretakerApprovedBy: a.caretakerApprovedBy || "",
        caretakerNotes: a.caretakerNotes || "",
        agentStampedAt: a.agentStampedAt || "",
        agentStampedBy: a.agentStampedBy || "",
        landlordStampedAt: a.landlordStampedAt || "",
        landlordStampedBy: a.landlordStampedBy || "",
        landlordStampLabel: a.landlordStampLabel || "LANDLORD APPROVED",
        tenantSignedAt: a.tenantSignedAt || "",
        tenantSignMethod: a.tenantSignMethod || "",
        tenantSignatureName: a.tenantSignatureName || "",
        tenantSignatureData: a.tenantSignatureData || "",
        signedFileName: a.signedFileName || "",
        signedFileUrl: a.signedFileUrl || "",
        agreementDate: a.agreementDate || a.signedAt || a.startDate,
        rentDueDay: Number(a.rentDueDay) || 10,
        rentDueTime: a.rentDueTime || "5:00 PM",
        lockoutPenalty:
          typeof a.lockoutPenalty === "number" ? a.lockoutPenalty : 1000,
        agreementFee:
          typeof a.agreementFee === "number" ? a.agreementFee : 1000,
        noticePeriodDays: Number(a.noticePeriodDays) || 30,
        isLocked: Boolean(a.isLocked),
        lockedAt: a.lockedAt || "",
        lockedReason: a.lockedReason || "",
        version: Number(a.version) || 1,
        versionHistory: parseVersionHistory(a.versionHistoryJson),
      };
    });

    const photosByInspection = new Map<string, InspectionPhotoItem[]>();
    for (const ph of inspectionPhotoRows) {
      const cond: InspectionPhotoCondition =
        ph.conditionStatus === "fair" ||
        ph.conditionStatus === "wear" ||
        ph.conditionStatus === "damage" ||
        ph.conditionStatus === "missing"
          ? ph.conditionStatus
          : "good";
      const phase: InspectionPhase =
        ph.phase === "move_out" ? "move_out" : "move_in";
      const item: InspectionPhotoItem = {
        id: ph.id,
        inspectionId: ph.inspectionId,
        agencyId: ph.agencyId,
        plotId: ph.plotId,
        tenantId: ph.tenantId,
        agreementId: ph.agreementId || "",
        phase,
        areaLabel: ph.areaLabel,
        photoUrl: ph.photoUrl,
        fileName: ph.fileName || "",
        conditionStatus: cond,
        notes: ph.notes || "",
        uploadedByRole: ph.uploadedByRole || "admin",
        uploadedByName: ph.uploadedByName || "",
        isLocked: Boolean(ph.isLocked),
        lockedAt: ph.lockedAt || "",
        addedPostSigning: Boolean(ph.addedPostSigning),
        capturedAt: ph.capturedAt || "",
        createdAt: ph.createdAt.toISOString(),
      };
      const arr = photosByInspection.get(ph.inspectionId) ?? [];
      arr.push(item);
      photosByInspection.set(ph.inspectionId, arr);
    }

    const enrichedInspections: HouseInspectionItem[] = inspectionRows.map(
      (ins) => {
        const tenant = tenantMap.get(ins.tenantId);
        const plot = plotMap.get(ins.plotId);
        return {
          id: ins.id,
          agencyId: ins.agencyId,
          plotId: ins.plotId,
          plotName: plot?.name ?? "Unknown Plot",
          landlordName: plot?.landlordName ?? "Benedict Nyatangi",
          tenantId: ins.tenantId,
          tenantName: tenant?.fullName ?? "Unknown Tenant",
          unitNumber: tenant?.unitNumber ?? "—",
          agreementId: ins.agreementId || "",
          moveInNotes: ins.moveInNotes || "",
          moveInSignedAt: ins.moveInSignedAt || "",
          moveInSignedBy: ins.moveInSignedBy || "",
          moveInLocked: Boolean(ins.moveInLocked),
          moveInLockedAt: ins.moveInLockedAt || "",
          moveOutNotes: ins.moveOutNotes || "",
          moveOutSignedAt: ins.moveOutSignedAt || "",
          moveOutSignedBy: ins.moveOutSignedBy || "",
          moveOutLocked: Boolean(ins.moveOutLocked),
          moveOutLockedAt: ins.moveOutLockedAt || "",
          comparisonSummary: ins.comparisonSummary || "",
          damageDeductionEstimate: Number(ins.damageDeductionEstimate) || 0,
          tenantAckRequestedAt: ins.tenantAckRequestedAt,
          tenantAckRequestedBy: ins.tenantAckRequestedBy,
          tenantAckAt: ins.tenantAckAt,
          tenantAckName: ins.tenantAckName,
          photos: photosByInspection.get(ins.id) ?? [],
          createdAt: ins.createdAt.toISOString(),
          updatedAt: ins.updatedAt.toISOString(),
        };
      }
    );

    const enrichedNotices: VacateNoticeItem[] = noticeRows.map((n) => {
      const tenant = tenantMap.get(n.tenantId);
      const plot = plotMap.get(n.plotId);
      return {
        id: n.id,
        agencyId: n.agencyId,
        plotId: n.plotId,
        plotName: plot?.name ?? "Unknown Plot",
        landlordName: plot?.landlordName ?? "Benedict Nyatangi",
        tenantId: n.tenantId,
        tenantName: tenant?.fullName ?? "Unknown Tenant",
        tenantPhone: tenant?.phone ?? "",
        unitNumber: tenant?.unitNumber ?? "—",
        signToken: n.signToken,
        noticeDate: n.noticeDate,
        vacateDate: n.vacateDate,
        reason: n.reason,
        depositNotes: n.depositNotes,
        arrearsSnapshot: Number(n.arrearsSnapshot) || 0,
        noticeBody: n.noticeBody,
        initiatedBy: n.initiatedBy,
        status: normalizeNoticeStatus(n.status),
        caretakerDispatchedAt: n.caretakerDispatchedAt || "",
        caretakerName: n.caretakerName || "",
        tenantSignedAt: n.tenantSignedAt || "",
        tenantSignatureName: n.tenantSignatureName || "",
        tenantSignatureData: n.tenantSignatureData || "",
        signedFileName: n.signedFileName || "",
        signedFileUrl: n.signedFileUrl || "",
        createdAt: n.createdAt.toISOString(),
      };
    });

    const enrichedMpesaSubs: MpesaSubmissionItem[] = mpesaSubRows.map((s) => {
      const tenant = tenantMap.get(s.tenantId);
      const plot = plotMap.get(s.plotId);
      const status =
        s.status === "approved" || s.status === "rejected"
          ? s.status
          : "pending_approval";
      return {
        id: s.id,
        agencyId: s.agencyId,
        plotId: s.plotId,
        plotName: plot?.name ?? "Unknown Plot",
        tenantId: s.tenantId,
        tenantName: tenant?.fullName ?? "Unknown Tenant",
        unitNumber: tenant?.unitNumber ?? "—",
        submittedByRole: s.submittedByRole,
        submittedByName: s.submittedByName,
        rawMessage: s.rawMessage,
        mpesaCode: s.mpesaCode,
        parsedAmount: Number(s.parsedAmount) || 0,
        parsedSender: s.parsedSender,
        parsedDate: s.parsedDate,
        billingPeriod: s.billingPeriod,
        status,
        reviewedBy: s.reviewedBy,
        reviewedAt: s.reviewedAt,
        rejectionReason: s.rejectionReason,
        paymentId: s.paymentId,
        createdAt: s.createdAt.toISOString(),
      };
    });

    const enrichedBankMsgs: BankMessageItem[] = bankMsgRows.map((b) => {
      const plot = b.plotId ? plotMap.get(b.plotId) : undefined;
      const matchStatus =
        b.matchStatus === "verified_match" || b.matchStatus === "partial_match"
          ? b.matchStatus
          : "unmatched";
      return {
        id: b.id,
        agencyId: b.agencyId,
        plotId: b.plotId,
        plotName: plot?.name ?? "All Plots",
        landlordName: b.landlordName,
        billingPeriod: b.billingPeriod,
        bankName: b.bankName,
        rawMessage: b.rawMessage,
        extractedAmount: Number(b.extractedAmount) || 0,
        extractedRef: b.extractedRef,
        extractedDate: b.extractedDate,
        extractedSender: b.extractedSender,
        matchStatus,
        matchedPaymentId: b.matchedPaymentId,
        matchedTenantId: b.matchedTenantId,
        matchedSummary: b.matchedSummary,
        caretakerNotified: Boolean(b.caretakerNotified),
        agentNotified: Boolean(b.agentNotified),
        createdAt: b.createdAt.toISOString(),
      };
    });

    const schedRow = scheduleRows[0];
    const ladder = {
      ladderEnabled: schedRow?.ladderEnabled ?? false,
      rentDueDay: agencyTerms(resolvedAgency).rentDueDay,
      preDueEnabled: schedRow?.preDueEnabled ?? true,
      preDueDays: schedRow?.preDueDays ?? 3,
      overdueEnabled: schedRow?.overdueEnabled ?? true,
      overdueDays: schedRow?.overdueDays ?? 3,
      autoLockoutEnabled: schedRow?.autoLockoutEnabled ?? false,
      lockoutDays: schedRow?.lockoutDays ?? 10,
      lockoutPenalty: schedRow?.lockoutPenalty ?? 1000,
    };
    const reminderSchedule: ReminderScheduleItem = schedRow
      ? {
          id: schedRow.id,
          agencyId: schedRow.agencyId,
          enabled: Boolean(schedRow.enabled),
          sendLastDay: Boolean(schedRow.sendLastDay),
          sendDay5: Boolean(schedRow.sendDay5),
          sendDay10: Boolean(schedRow.sendDay10),
          stopWhenPaid: Boolean(schedRow.stopWhenPaid),
          defaultChannel:
            schedRow.defaultChannel === "sms" ||
            schedRow.defaultChannel === "log"
              ? schedRow.defaultChannel
              : "whatsapp",
          templateLastDay: schedRow.templateLastDay,
          templateDay5: schedRow.templateDay5,
          templateDay10: schedRow.templateDay10,
          lastRunAt: schedRow.lastRunAt,
          lastRunSlot: schedRow.lastRunSlot,
          ladder,
        }
      : {
          id: `rem-sched-${activeAgencyId}`,
          agencyId: activeAgencyId,
          enabled: true,
          sendLastDay: true,
          sendDay5: true,
          sendDay10: true,
          stopWhenPaid: true,
          defaultChannel: "whatsapp",
          templateLastDay:
            "Hello {{tenantName}}, gentle end-of-month reminder from {{agencyName}}: rent for {{period}} ({{plotName}}, Unit {{unit}}) of {{amountDue}} is due. Pay via M-Pesa Paybill {{paybill}}, Account {{account}}.",
          templateDay5:
            "Hello {{tenantName}}, 5th-of-the-month rent reminder from {{agencyName}}: your balance for {{period}} ({{plotName}}, Unit {{unit}}) is {{amountDue}}. Kindly clear via Paybill {{paybill}} (Account {{account}}).",
          templateDay10:
            "Hello {{tenantName}}, final 10th-of-the-month rent reminder from {{agencyName}}: {{amountDue}} remains unpaid for {{period}} ({{plotName}}, Unit {{unit}}). Please settle urgently via Paybill {{paybill}} (Account {{account}}).",
          lastRunAt: "",
          lastRunSlot: "",
          ladder,
        };

    const enrichedRuns: ReminderRunItem[] = runRows.map((r) => ({
      id: r.id,
      agencyId: r.agencyId,
      billingPeriod: r.billingPeriod,
      scheduleSlot: r.scheduleSlot,
      triggerMode: r.triggerMode,
      tenantsEvaluated: r.tenantsEvaluated,
      tenantsDue: r.tenantsDue,
      tenantsSkippedPaid: r.tenantsSkippedPaid,
      messagesLogged: r.messagesLogged,
      summary: r.summary,
      createdAt: r.createdAt.toISOString(),
    }));

    const enrichedNotifs: SystemNotificationItem[] = notifRows.map((n) => ({
      id: n.id,
      agencyId: n.agencyId,
      recipientRole:
        n.recipientRole === "caretaker" ||
        n.recipientRole === "landlord" ||
        n.recipientRole === "tenant"
          ? n.recipientRole
          : "agent",
      category: n.category,
      title: n.title,
      message: n.message,
      relatedId: n.relatedId,
      isRead: Boolean(n.isRead),
      createdAt: n.createdAt.toISOString(),
    }));

    const enrichedRemittances: RemittanceItem[] = remittanceRows.map((r) => {
      const plot = plotMap.get(r.plotId);
      return {
        id: r.id,
        plotId: r.plotId,
        plotName: plot?.name ?? "Unknown Plot",
        landlordName: r.landlordName,
        billingPeriod: r.billingPeriod,
        grossCollected: Number(r.grossCollected) || 0,
        commissionRate: Number(r.commissionRate) || 0,
        commissionAmount: Number(r.commissionAmount) || 0,
        netRemitted: Number(r.netRemitted) || 0,
        remittanceDate: r.remittanceDate,
        referenceCode: r.referenceCode,
        paymentMethod: r.paymentMethod,
        status: r.status,
        stampLabel: r.stampLabel || "COLLECTED & REMITTED TO LANDLORD",
        notes: r.notes,
        createdAt: r.createdAt.toISOString(),
      };
    });

    const enrichedMessages: TenantMessageItem[] = messageRows.map((m) => {
      const tenant = tenantMap.get(m.tenantId);
      const plot = plotMap.get(m.plotId);
      const msgType =
        m.messageType === "thank_you" || m.messageType === "custom"
          ? m.messageType
          : "reminder";
      const channel =
        m.channel === "sms" || m.channel === "copy" || m.channel === "log"
          ? m.channel
          : "whatsapp";
      return {
        id: m.id,
        plotId: m.plotId,
        plotName: plot?.name ?? "Unknown Plot",
        tenantId: m.tenantId,
        tenantName: tenant?.fullName ?? "Unknown Tenant",
        unitNumber: tenant?.unitNumber ?? "—",
        messageType: msgType,
        channel,
        billingPeriod: m.billingPeriod,
        subject: m.subject,
        body: m.body,
        recipientPhone: m.recipientPhone,
        createdAt: m.createdAt.toISOString(),
      };
    });

    const enrichedLogs: BackupLogItem[] = logRows.map((l) => ({
      id: l.id,
      action: l.action,
      format: l.format,
      summary: l.summary,
      recordsProcessed: l.recordsProcessed,
      createdAt: l.createdAt.toISOString(),
    }));

    const availablePeriods = Array.from(periodSet).sort((a, b) =>
      b.localeCompare(a)
    );

    // Build Landlord Multi-Plot Rollups (supports unlimited landlords owning 1..N plots)
    const landlordRollupMap = new Map<string, LandlordPortfolioSummary>();
    for (const p of enrichedPlots) {
      const lKey = (p.landlordName || "Unassigned Landlord").trim().toLowerCase();
      const existing = landlordRollupMap.get(lKey) ?? {
        landlordName: p.landlordName || "Unassigned Landlord",
        landlordPhone: p.landlordPhone || "",
        plotIds: [],
        plotNames: [],
        plotCount: 0,
        totalUnits: 0,
        activeTenants: 0,
        expectedRent: 0,
        collectedRent: 0,
        balanceArrears: 0,
        commissionAmount: 0,
        netLandlordPayable: 0,
        commissionReceivable: 0,
        collectionRate: 0,
      };
      existing.plotIds.push(p.id);
      existing.plotNames.push(p.name);
      existing.plotCount += 1;
      if (!existing.landlordPhone && p.landlordPhone) {
        existing.landlordPhone = p.landlordPhone;
      }
      existing.totalUnits += p.totalUnits;
      existing.activeTenants += p.activeTenants;
      existing.expectedRent += p.expectedRent;
      existing.collectedRent += p.collectedRent;
      existing.balanceArrears += p.balanceArrears;
      existing.commissionAmount = Number(
        (existing.commissionAmount + p.commissionAmount).toFixed(2)
      );
      existing.netLandlordPayable = Number(
        (existing.netLandlordPayable + p.netLandlordPayable).toFixed(2)
      );
      existing.commissionReceivable = Number(
        (existing.commissionReceivable + p.commissionReceivable).toFixed(2)
      );
      existing.collectionRate =
        existing.expectedRent > 0
          ? Math.min(
              100,
              Math.round((existing.collectedRent / existing.expectedRent) * 100)
            )
          : existing.collectedRent > 0
          ? 100
          : 0;
      landlordRollupMap.set(lKey, existing);
    }
    const landlordsSummary = Array.from(landlordRollupMap.values()).sort((a, b) =>
      a.landlordName.localeCompare(b.landlordName)
    );

    // Build Plot-Level Caretaker Assignments Summary (plots without caretaker cleanly omitted from caretaker list)
    const caretakerMap = new Map<string, CaretakerAssignmentSummary>();
    for (const p of enrichedPlots) {
      const cName = (p.caretakerName || "").trim();
      if (!cName) continue;
      const cKey = cName.toLowerCase();
      const existing = caretakerMap.get(cKey) ?? {
        caretakerName: cName,
        caretakerPhone: p.caretakerPhone || "",
        plotIds: [],
        plotNames: [],
        plotCount: 0,
        activeTenants: 0,
      };
      existing.plotIds.push(p.id);
      existing.plotNames.push(p.name);
      existing.plotCount += 1;
      if (!existing.caretakerPhone && p.caretakerPhone) {
        existing.caretakerPhone = p.caretakerPhone;
      }
      existing.activeTenants += p.activeTenants;
      caretakerMap.set(cKey, existing);
    }
    const caretakersSummary = Array.from(caretakerMap.values()).sort((a, b) =>
      a.caretakerName.localeCompare(b.caretakerName)
    );

    const enrichedWaAiLogs: WhatsAppAiLogItem[] = waAiLogRows.map((row) => ({
      id: row.id,
      agencyId: row.agencyId,
      senderPhone: row.senderPhone,
      verifiedRole:
        row.verifiedRole === "admin" ||
        row.verifiedRole === "landlord" ||
        row.verifiedRole === "caretaker" ||
        row.verifiedRole === "tenant"
          ? row.verifiedRole
          : "guest",
      verifiedActorName: row.verifiedActorName,
      scopeSummary: row.scopeSummary,
      inboundMessage: row.inboundMessage,
      aiReply: row.aiReply,
      intent: row.intent,
      handoffRequired: Boolean(row.handoffRequired),
      privacyBlocked: Boolean(row.privacyBlocked),
      channel: row.channel === "webhook" ? "webhook" : "simulator",
      provider: row.provider === "openai" ? "openai" : "rule_engine",
      whatsappMessageId: row.whatsappMessageId,
      createdAt: row.createdAt.toISOString(),
    }));

    // Optional strict server-side role scoping when non-admin role is explicitly requested on /api/workspace
    const activeRole = scope?.role ?? "admin";

    /**
     * Staff scope (multi-staff offices). A field agent gets office-wide plot
     * visibility unless a plot names specific agents; the CEO and office
     * managers always see every plot.
     */
    const activeStaffRole = normalizeStaffRole(scope?.staffRole);
    const activeStaffUserId = (scope?.staffUserId ?? "").trim();
    const staffActor = {
      role: activeRole,
      staffRole: activeStaffRole,
      userId: activeStaffUserId,
      agencyId: activeAgencyId,
    };
    const visiblePlotsForStaff =
      activeRole === "admin"
        ? enrichedPlots.filter((plot) => staffCanSeePlot(staffActor, plot))
        : enrichedPlots;
    const visiblePlotIds = new Set(visiblePlotsForStaff.map((p) => p.id));

    let finalPlots = visiblePlotsForStaff;
    let finalTenants = enrichedTenants;
    let finalPayments = enrichedPayments;
    const finalVoidedPayments = voidedPayments.filter((p) => visiblePlotIds.has(p.plotId));
    let finalAgreements = enrichedAgreements;
    let finalInspections = enrichedInspections;
    let finalNotices = enrichedNotices;
    let finalMpesaSubs = enrichedMpesaSubs;
    let finalBankMsgs = enrichedBankMsgs;
    let finalRemittances = enrichedRemittances;
    let finalMessages = enrichedMessages;
    let finalNotifs = enrichedNotifs;
    let finalMgmtLetters = mgmtLetterRows.map(
      (m): ManagementLetterItem => ({
        id: m.id,
        agencyId: m.agencyId,
        plotId: m.plotId || "",
        landlordName: m.landlordName,
        landlordPhone: m.landlordPhone || "",
        landlordEmail: m.landlordEmail || "",
        propertyName: m.propertyName,
        propertyLocation: m.propertyLocation || "",
        unitCount: Number(m.unitCount) || 0,
        commissionRate: Number(m.commissionRate) || 0,
        customTerms: m.customTerms || "",
        letterSubject: m.letterSubject,
        letterBody: m.letterBody,
        status:
          m.status === "sent" || m.status === "accepted" ? m.status : "draft",
        sentChannel: m.sentChannel || "",
        sentAt: m.sentAt || "",
        createdAt: m.createdAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
      })
    );
    let finalAgenciesList = agenciesList;
    let finalAuditLogs = auditLogRows.map(
      (a): AuditLogItem => ({
        id: a.id,
        agencyId: a.agencyId,
        actorRole: a.actorRole,
        actorName: a.actorName,
        action: a.action,
        entityType: a.entityType,
        entityId: a.entityId,
        summary: a.summary,
        createdAt: a.createdAt.toISOString(),
      })
    );
    let finalBackupLogs = enrichedLogs;
    let finalWaAiLogs = enrichedWaAiLogs;

    /**
     * Portal sessions get exactly their own records. Two extra guards are
     * applied to "shared channel" collections (notifications, WhatsApp AI
     * logs): a record that names somebody else's plot/tenant is dropped, and
     * AI logs are matched on the signed-in actor, never on the role alone.
     */
    const normText = (value: string) => (value || "").trim().toLowerCase();

    if (activeRole === "landlord") {
      const targetLandlord = (scope?.landlordName || "").trim().toLowerCase();
      // Fail closed: a landlord session without a landlordName sees no plots.
      finalPlots = targetLandlord
        ? enrichedPlots.filter(
            (p) => p.landlordName.trim().toLowerCase() === targetLandlord
          )
        : [];
      const pSet = new Set(finalPlots.map((p) => p.id));
      finalTenants = enrichedTenants.filter((t) => pSet.has(t.plotId));
      finalPayments = enrichedPayments.filter((p) => pSet.has(p.plotId));
      finalAgreements = enrichedAgreements.filter((a) => pSet.has(a.plotId));
      finalInspections = enrichedInspections.filter((i) => pSet.has(i.plotId));
      finalNotices = enrichedNotices.filter((n) => pSet.has(n.plotId));
      finalRemittances = enrichedRemittances.filter((r) => pSet.has(r.plotId));
      finalBankMsgs = enrichedBankMsgs.filter(
        (b) => !b.plotId || pSet.has(b.plotId)
      );
      finalMpesaSubs = [];
      finalMessages = [];
      finalMgmtLetters = [];
      finalBackupLogs = [];
      finalAuditLogs = [];
      const ownPlotNames = new Set(
        finalPlots.map((p) => normText(p.name)).filter(Boolean)
      );
      const foreignPlotNames = enrichedPlots
        .filter((p) => !pSet.has(p.id))
        .map((p) => normText(p.name))
        .filter((n) => Boolean(n) && !ownPlotNames.has(n));
      const actorName = normText(scope?.actorName || "");
      finalNotifs = enrichedNotifs.filter((n) => {
        if (n.recipientRole !== "landlord") return false;
        const text = `${n.title} ${n.message}`.toLowerCase();
        return !foreignPlotNames.some((name) => text.includes(name));
      });
      finalWaAiLogs = enrichedWaAiLogs.filter((l) => {
        if (l.verifiedRole !== "landlord") return false;
        if (!actorName) return false;
        return normText(l.verifiedActorName) === actorName;
      });
      finalAgenciesList = agenciesList.filter((a) => a.id === activeAgencyId);
    } else if (activeRole === "caretaker") {
      const targetCaretaker = (scope?.caretakerName || "").trim().toLowerCase();
      finalPlots = enrichedPlots
        .filter((p) => {
          const c = p.caretakerName.trim().toLowerCase();
          if (!c) return false;
          // Fail closed: no caretaker in scope means no plots at all.
          if (!targetCaretaker) return false;
          return c === targetCaretaker;
        })
        .map((p) => ({
          ...p,
          commissionAmount: 0,
          netLandlordPayable: 0,
        }));
      const pSet = new Set(finalPlots.map((p) => p.id));
      finalTenants = enrichedTenants.filter((t) => pSet.has(t.plotId));
      finalPayments = enrichedPayments.filter((p) => pSet.has(p.plotId));
      finalAgreements = enrichedAgreements.filter((a) => pSet.has(a.plotId));
      finalInspections = enrichedInspections.filter((i) => pSet.has(i.plotId));
      finalNotices = enrichedNotices.filter((n) => pSet.has(n.plotId));
      finalMpesaSubs = enrichedMpesaSubs.filter((s) => pSet.has(s.plotId));
      finalRemittances = [];
      finalBankMsgs = [];
      finalMgmtLetters = [];
      finalBackupLogs = [];
      finalAuditLogs = [];
      const scopedTenantIds = new Set(finalTenants.map((t) => t.id));
      // Tenant reminder/message bodies were previously unfiltered for
      // caretakers, exposing other plots' tenant phone numbers.
      finalMessages = enrichedMessages.filter((m) =>
        scopedTenantIds.has(m.tenantId)
      );

      const ownPlotNames = new Set(
        finalPlots.map((p) => normText(p.name)).filter(Boolean)
      );
      const foreignPlotNames = enrichedPlots
        .filter((p) => !pSet.has(p.id))
        .map((p) => normText(p.name))
        .filter((n) => Boolean(n) && !ownPlotNames.has(n));
      const actorName = normText(scope?.actorName || "");
      finalNotifs = enrichedNotifs.filter((n) => {
        if (n.recipientRole !== "caretaker") return false;
        const text = `${n.title} ${n.message}`.toLowerCase();
        return !foreignPlotNames.some((name) => text.includes(name));
      });
      finalWaAiLogs = enrichedWaAiLogs.filter((l) => {
        if (l.verifiedRole !== "caretaker") return false;
        if (!actorName) return false;
        return normText(l.verifiedActorName) === actorName;
      });
      finalAgenciesList = agenciesList.filter((a) => a.id === activeAgencyId);
    } else if (activeRole === "tenant") {
      const targetTenantId = (scope?.tenantId || "").trim();
      // Fail closed: a tenant session without its tenant id sees nothing.
      finalTenants = targetTenantId
        ? enrichedTenants.filter((t) => t.id === targetTenantId)
        : [];
      const tIds = new Set(finalTenants.map((t) => t.id));
      const pIds = new Set(finalTenants.map((t) => t.plotId));
      finalPlots = enrichedPlots
        .filter((p) => pIds.has(p.id))
        .map((p) => ({
          ...p,
          expectedRent: 0,
          collectedRent: 0,
          balanceArrears: 0,
          commissionAmount: 0,
          netLandlordPayable: 0,
        }));
      finalPayments = enrichedPayments.filter((p) => tIds.has(p.tenantId));
      finalAgreements = enrichedAgreements.filter((a) => tIds.has(a.tenantId));
      finalInspections = enrichedInspections.filter((i) =>
        tIds.has(i.tenantId)
      );
      finalNotices = enrichedNotices.filter((n) => tIds.has(n.tenantId));
      finalMessages = enrichedMessages.filter((m) => tIds.has(m.tenantId));
      finalMpesaSubs = [];
      finalBankMsgs = [];
      finalRemittances = [];
      finalMgmtLetters = [];
      finalBackupLogs = [];
      finalAuditLogs = [];
      const myPlotNames = new Set(
        finalPlots.map((p) => normText(p.name)).filter(Boolean)
      );
      const foreignPlotNames = enrichedPlots
        .filter((p) => !pIds.has(p.id))
        .map((p) => normText(p.name))
        .filter((n) => Boolean(n) && !myPlotNames.has(n));
      const myTenantNames = new Set(
        finalTenants.map((t) => normText(t.fullName)).filter(Boolean)
      );
      const foreignTenantNames = enrichedTenants
        .filter((t) => !tIds.has(t.id))
        .map((t) => normText(t.fullName))
        .filter((n) => Boolean(n) && !myTenantNames.has(n));
      const actorName = normText(scope?.actorName || "");
      finalNotifs = enrichedNotifs.filter((n) => {
        if (n.recipientRole !== "tenant") return false;
        const text = `${n.title} ${n.message}`.toLowerCase();
        if (foreignPlotNames.some((name) => text.includes(name))) return false;
        if (foreignTenantNames.some((name) => text.includes(name))) {
          return false;
        }
        return true;
      });
      finalWaAiLogs = enrichedWaAiLogs.filter((l) => {
        if (l.verifiedRole !== "tenant") return false;
        if (!actorName) return false;
        return normText(l.verifiedActorName) === actorName;
      });
      finalAgenciesList = agenciesList.filter((a) => a.id === activeAgencyId);
    }

    /**
     * Field-agent plot restriction is applied to every derived collection, so a
     * restricted plot never leaks through tenants, payments, notices or the
     * landlord rollups.
     */
    if (activeRole === "admin" && visiblePlotIds.size !== enrichedPlots.length) {
      finalPlots = visiblePlotsForStaff;
      finalTenants = enrichedTenants.filter((t) => visiblePlotIds.has(t.plotId));
      const visibleTenantIds = new Set(finalTenants.map((t) => t.id));
      finalPayments = enrichedPayments.filter((p) => visiblePlotIds.has(p.plotId));
      finalAgreements = enrichedAgreements.filter((a) => visiblePlotIds.has(a.plotId));
      finalInspections = enrichedInspections.filter((i) => visiblePlotIds.has(i.plotId));
      finalNotices = enrichedNotices.filter((n) => visiblePlotIds.has(n.plotId));
      finalMessages = enrichedMessages.filter((m) => visibleTenantIds.has(m.tenantId));
      finalMpesaSubs = enrichedMpesaSubs.filter(
        (m) => !m.plotId || visiblePlotIds.has(m.plotId)
      );
      finalRemittances = enrichedRemittances.filter(
        (r) => !r.plotId || visiblePlotIds.has(r.plotId)
      );
      finalMgmtLetters = finalMgmtLetters.filter(
        (l) => !l.plotId || visiblePlotIds.has(l.plotId)
      );
    }

    /**
     * KPIs are recomputed from the already-scoped collections for portal
     * sessions, so a landlord / caretaker / tenant never receives agency-wide
     * collection figures.
     */
    const scopedKpis: WorkspaceKpis =
      activeRole === "admin"
        ? kpis
        : (() => {
            const scopedPlots = finalPlots;
            const scopedTenants = finalTenants.filter(
              (t) => t.status === "active" || t.status === "notice"
            );
            const totalExpected = scopedPlots.reduce(
              (sum, p) => sum + p.expectedRent,
              0
            );
            const totalCollected = scopedPlots.reduce(
              (sum, p) => sum + p.collectedRent,
              0
            );
            const managementCommission = Number(
              scopedPlots
                .reduce((sum, p) => sum + p.commissionAmount, 0)
                .toFixed(2)
            );
            return {
              totalExpected,
              totalCollected,
              totalBalance: Math.max(0, totalExpected - totalCollected),
              managementCommission,
              effectiveCommissionRate:
                totalCollected > 0
                  ? Number(
                      ((managementCommission / totalCollected) * 100).toFixed(2)
                    )
                  : scopedPlots[0]?.terms.commissionRate ?? 0,
              netLandlordPayable: Number(
                scopedPlots.reduce((sum, p) => sum + p.netLandlordPayable, 0).toFixed(2)
              ),
              commissionReceivable: Number(
                scopedPlots.reduce((sum, p) => sum + p.commissionReceivable, 0).toFixed(2)
              ),
              collectionRate:
                totalExpected > 0
                  ? Math.min(
                      100,
                      Math.round((totalCollected / totalExpected) * 100)
                    )
                  : totalCollected > 0
                  ? 100
                  : 0,
              activeTenantsCount: scopedTenants.length,
              paidTenantsCount: scopedTenants.filter(
                (t) =>
                  t.paymentStatus === "paid" || t.paymentStatus === "overpaid"
              ).length,
              partialTenantsCount: scopedTenants.filter(
                (t) => t.paymentStatus === "partial"
              ).length,
              arrearsTenantsCount: scopedTenants.filter(
                (t) => t.paymentStatus === "arrears"
              ).length,
              totalPlotsCount: scopedPlots.length,
            };
          })();

    /**
     * Staff directory. The CEO and office managers see the whole team; a field
     * agent only ever receives their own row.
     */
    const staffRows =
      activeRole === "admin"
        ? await db
            .select()
            .from(agencyUsers)
            .where(eq(agencyUsers.agencyId, activeAgencyId))
            .orderBy(asc(agencyUsers.fullName))
        : [];
    const visibleStaffRows =
      activeStaffRole === "field_agent"
        ? staffRows.filter((u) => u.id === activeStaffUserId)
        : staffRows;
    /**
     * TRUE while the signed-in staff login still carries the temporary password
     * its CEO issued. The dashboard nudges the member to /settings/account.
     */
    const activeStaffMustChangePassword = Boolean(
      staffRows.find((u) => u.id === activeStaffUserId)?.mustChangePassword
    );
    const staffUsers = visibleStaffRows.map((u) => ({
      id: u.id,
      agencyId: u.agencyId,
      email: u.email,
      fullName: u.fullName,
      phone: u.phone || "",
      role: normalizeStaffRole(u.role),
      roleLabel: STAFF_ROLE_LABELS[normalizeStaffRole(u.role)],
      status: (u.status === "suspended" ? "suspended" : "active") as
        | "active"
        | "suspended",
      mustChangePassword: Boolean(u.mustChangePassword),
      createdByName: u.createdByName || "",
      createdAt: u.createdAt.toISOString(),
      lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : "",
      isSelf: Boolean(activeStaffUserId) && u.id === activeStaffUserId,
    }));

    /**
     * Maker-Checker register. Only the CEO (and office managers, read-only) see
     * the queue; a field agent sees just their own submissions so they know
     * what is still waiting.
     */
    const approvalRows =
      activeRole === "admin"
        ? await db
            .select()
            .from(pendingApprovals)
            .where(eq(pendingApprovals.agencyId, activeAgencyId))
            .orderBy(desc(pendingApprovals.createdAt))
            .limit(60)
        : [];
    const visibleApprovalRows =
      activeStaffRole === "field_agent"
        ? approvalRows.filter(
            (row) =>
              Boolean(activeStaffUserId) && row.submittedByUserId === activeStaffUserId
          )
        : approvalRows;
    const plotNameMap = new Map(enrichedPlots.map((p) => [p.id, p.name]));
    const tenantNameMap = new Map(enrichedTenants.map((t) => [t.id, t.fullName]));
    const approvalItems = visibleApprovalRows.map((row) =>
      buildPendingApprovalItem(row as never, {
        plotName: plotNameMap.get(row.plotId) ?? "",
        tenantName: tenantNameMap.get(row.tenantId) ?? "",
      })
    );
    const pendingApprovalCount = approvalItems.filter(
      (item) => item.status === "pending_approval"
    ).length;

    let suspenseCount = 0;
    if (scope?.role === "admin") {
      const [row] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(mpesaIngestionEvents)
        .where(
          and(
            eq(mpesaIngestionEvents.agencyId, activeAgencyId),
            inArray(mpesaIngestionEvents.status, ["needs_review", "refund_flagged"])
          )
        );
      suspenseCount = row?.total ?? 0;
    }

    // Receiving rails feed receipts, statements and prompts. A rails read is
    // never allowed to take the whole workspace down: fall back to the legacy
    // Paybill line from `paybillNotes` when the table read fails.
    let agencyRails: {
      receivingRails: string[];
      paymentModes: string[];
      stkEnabled: boolean;
      collectionModeDefault: string;
    } = { receivingRails: [], paymentModes: [], stkEnabled: false, collectionModeDefault: "agency_collected_remit" };
    try {
      const rails = await loadAgencyRails(activeAgencyId);
      agencyRails = {
        // The per-unit reference is printed separately (Prefix), so drop the
        // "<unit>" placeholder from the generic rail line on receipts.
        receivingRails: describeRails(rails.rails).map((line) =>
          line.replace(/ · Account: .*$/, "")
        ),
        paymentModes: rails.paymentModes,
        stkEnabled: rails.stkEnabled,
        collectionModeDefault: rails.collectionModeDefault,
      };
    } catch {
      // Older deployments without the rails table simply show the legacy text.
    }

    return {
      staffRole: activeStaffRole,
      staffRoleLabel: STAFF_ROLE_LABELS[activeStaffRole],
      staffUserId: activeStaffUserId,
      staffMustChangePassword: Boolean(activeStaffMustChangePassword),
      staffName:
        staffUsers.find((u) => u.id === activeStaffUserId)?.fullName ||
        (scope?.actorName ?? ""),
      staffUsers,
      pendingApprovals: approvalItems,
      pendingApprovalCount,
      suspenseCount,
      billingPeriod,
      agency: {
        id: resolvedAgency.id,
        slug: resolvedAgency.slug || "ambua-nest",
        name: resolvedAgency.name,
        displayName: resolvedAgency.displayName || "Ambua Nest Realty",
        defaultCommissionRate: resolvedAgency.defaultCommissionRate,
        terms: agencyTerms(resolvedAgency),
        currency: resolvedAgency.currency,
        phone: resolvedAgency.phone,
        secondaryPhone: resolvedAgency.secondaryPhone || "",
        email: resolvedAgency.email,
        address: resolvedAgency.address,
        paybillNumber: resolvedAgency.paybillNumber,
        accountPrefix: resolvedAgency.accountPrefix,
        paybillNotes: resolvedAgency.paybillNotes || "",
        // Active receiving rails, so receipts and statements print every
        // account a tenant may pay into (not just the legacy Paybill).
        receivingRails: agencyRails.receivingRails,
        paymentModes: agencyRails.paymentModes,
        stkEnabled: agencyRails.stkEnabled,
        collectionModeDefault: agencyRails.collectionModeDefault,
        // Workspace repair-routing defaults (migration 0032).
        defaultRentCollectionMode:
          resolvedAgency.defaultRentCollectionMode || "direct_to_landlord",
        defaultRepairSettlementMode:
          resolvedAgency.defaultRepairSettlementMode || "landlord_direct",
        autoApproveRepairLimitKes: Number(resolvedAgency.autoApproveRepairLimitKes) || 0,
        receiptThankYouNote:
          resolvedAgency.receiptThankYouNote ||
          "Thank you for your timely rent payment!",
        logoUrl: resolvedAgency.logoUrl || "",
        logoScale: Number(resolvedAgency.logoScale) || 100,
        stampMode: normalizeStampMode(resolvedAgency.stampMode),
        stampImageUrl: resolvedAgency.stampImageUrl || "",
        stampTitle: resolvedAgency.stampTitle || "AMBUA NEST REALTY",
        stampSubtitle: resolvedAgency.stampSubtitle || "ELDORET • OFFICIAL",
        stampFooter: resolvedAgency.stampFooter || "PAID & VERIFIED",
        stampColor: resolvedAgency.stampColor || "#0F3D2E",
        stampBorderStyle: normalizeBorderStyle(resolvedAgency.stampBorderStyle),
        stampRotation:
          typeof resolvedAgency.stampRotation === "number"
            ? resolvedAgency.stampRotation
            : -8,
        stampOpacity:
          typeof resolvedAgency.stampOpacity === "number"
            ? resolvedAgency.stampOpacity
            : 0.88,
        stampPosition: normalizeStampPosition(resolvedAgency.stampPosition),
        stampScale: Number(resolvedAgency.stampScale) || 100,
        agentSignatureName:
          resolvedAgency.agentSignatureName || "Ambua Nest Managing Agent",
        agentSignatureTitle:
          resolvedAgency.agentSignatureTitle || "Authorized Managing Agent",
        agentSignatureUrl: resolvedAgency.agentSignatureUrl || "",
        whatsappAutoSend: resolvedAgency.whatsappAutoSend !== false,
        showApprovalStampOnReceipts:
          resolvedAgency.showApprovalStampOnReceipts === true,
        planTier: resolvedAgency.planTier || "starter_1000",
        subscriptionStatus: resolvedAgency.subscriptionStatus || "active",
        trialStartedAt: resolvedAgency.trialStartedAt || "",
        trialEndsAt: resolvedAgency.trialEndsAt || "",
        monthlyPlanPrice: Number(resolvedAgency.monthlyPlanPrice) || 1000,
        showPoweredBy: true,
        isPrimary: Boolean(resolvedAgency.isPrimary),
        ownerName: resolvedAgency.ownerName || "Agency Admin",
        // Split payment rails + public founder profile (0033).
        rentPaybill: resolvedAgency.rentPaybill || "",
        rentTill: resolvedAgency.rentTill || "",
        rentAccountName: resolvedAgency.rentAccountName || "",
        penaltyTill: resolvedAgency.penaltyTill || "",
        penaltyPaybill: resolvedAgency.penaltyPaybill || "",
        penaltyAccountName: resolvedAgency.penaltyAccountName || "",
        rentRail: resolveWorkspaceRentRail(resolvedAgency),
        penaltyRail: resolvePenaltyRail(null, resolvedAgency),
        founderName: resolvedAgency.founderName || "",
        founderTitle: resolvedAgency.founderTitle || "",
        founderBio: resolvedAgency.founderBio || "",
        founderPhotoUrl: resolvedAgency.founderPhotoUrl || "",
        cityCounty: resolvedAgency.cityCounty || "",
        socialLinks: normalizeSocialLinks(resolvedAgency.socialLinks),
        businessRegNo: resolvedAgency.businessRegNo || "",
        kraPin: resolvedAgency.kraPin || "",
        contactEmail: resolvedAgency.contactEmail || "",
        registeredAddress: resolvedAgency.registeredAddress || "",
        accountingYearEnd: resolvedAgency.accountingYearEnd || "12-31",
      },
      agenciesList: finalAgenciesList,
      kpis: scopedKpis,
      plots: finalPlots,
      landlordsSummary:
        activeRole === "landlord"
          ? landlordsSummary.filter((l) =>
              finalPlots.some(
                (p) =>
                  p.landlordName.trim().toLowerCase() ===
                  l.landlordName.trim().toLowerCase()
              )
            )
          : activeRole === "admin"
          ? landlordsSummary
          : [],
      caretakersSummary:
        activeRole === "admin" || activeRole === "caretaker"
          ? caretakersSummary
          : [],
      tenants: finalTenants,
      payments: finalPayments,
      voidedPayments: finalVoidedPayments,
      agreements: finalAgreements,
      inspections: finalInspections,
      notices: finalNotices,
      mpesaSubmissions: finalMpesaSubs,
      bankMessages: finalBankMsgs,
      reminderSchedule,
      reminderRuns: activeRole === "admin" ? enrichedRuns : [],
      notifications: finalNotifs,
      remittances: finalRemittances,
      messages: finalMessages,
      managementLetters: finalMgmtLetters,
      whatsappAiLogs: finalWaAiLogs,
      auditLogs: finalAuditLogs,
      availablePeriods,
      backupLogs: finalBackupLogs,
      databaseTables: [
        "agencies",
        "plots",
        "tenants",
        "payments",
        "agreements",
        "house_inspections",
        "inspection_photos",
        "vacate_notices",
        "mpesa_submissions",
        "bank_messages",
        "reminder_schedules",
        "reminder_runs",
        "system_notifications",
        "remittances",
        "tenant_messages",
        "management_letters",
        "whatsapp_ai_logs",
        "audit_logs",
        "backup_logs",
      ],
      syncedAt: new Date().toISOString(),
    };
  });
}
