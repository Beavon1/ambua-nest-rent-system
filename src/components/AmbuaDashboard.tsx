"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LayoutDashboard,
  Building2,
  CreditCard,
  Users,
  FileText,
  FileSignature,
  BellRing,
  Landmark,
  DatabaseBackup,
  Settings,
  Plus,
  Search,
  Pencil,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Phone,
  MapPin,
  Printer,
  X,
  CloudOff,
  Percent,
  Receipt,
  MessageSquare,
  MessageCircle,
  Wallet,
  Video,
  Stamp,
  ShieldCheck,
  KeyRound,
  Wrench,
  Bell,
  Sparkles,
  Camera,
  Lock,
  FileEdit,
  Bot,
  ShieldAlert,
  History,
  Gavel,
  Droplets,
  Link2,
  DoorOpen,
  ClipboardCheck,
  BadgeCheck,
  Send,
} from "lucide-react";
import type {
  Agency,
  AgreementItem,
  PaymentItem,
  PlotSummary,
  QueuedOfflinePayment,
  RemittanceItem,
  TenantLedgerItem,
  ViewRole,
  SessionInfo,
  WorkspacePayload,
} from "@/lib/types";
import {
  formatKES,
  formatKESDecimal,
  formatPeriodLabel,
  formatPlotName,
  formatShortDate,
  getCurrentPeriod,
} from "@/lib/format";
import { collectionModeLabel, commissionLabel, ordinal, settlementLabel } from "@/lib/plot-terms";
import { FieldWork } from "./FieldWork";
import { KpiStrip } from "./KpiStrip";
import { MobileNav } from "./MobileNav";
import { PaymentCards } from "./PaymentCards";
import { MoveOutPanel } from "./MoveOutPanel";
import { SharedCodeBanner } from "./SharedCodeBanner";
import { UnitDrawer, thermalReceiptHref } from "./UnitDrawer";
import {
  currentUnits,
  ledgerKpis,
  matchesFilter,
  type LedgerFilter,
} from "@/lib/ledger-filter";
import { DashboardSidebar, type NavItem, type NavSection } from "./DashboardSidebar";
import { DashboardTopBar, signOut, type SyncState } from "./DashboardTopBar";
import { LedgerBoard } from "./LedgerBoard";
import { LedgerDialog } from "./LedgerDialog";
import {
  RecordPaymentModal,
  type PaymentChargeType,
} from "./RecordPaymentModal";
import { WaterLedgerTable } from "./WaterLedgerTable";
import { PlotModal } from "./PlotModal";
import { TenantModal, type TenantSavePayload } from "./TenantModal";
import {
  AgreementModal,
  type AgreementSavePayload,
} from "./AgreementModal";
import { AgreementPrintModal } from "./AgreementPrintModal";
import { InspectionSection } from "./InspectionSection";
import { ManagementLetterSection } from "./ManagementLetterSection";
import { WhatsAppAiSection } from "./WhatsAppAiSection";
import { PayoutStatements } from "./PayoutStatements";
import { buildApiHeaders } from "@/lib/role-headers";
import { BackupRestoreSection } from "./BackupRestoreSection";
import { ReceiptModal } from "./ReceiptModal";
import {
  DuplicatePaymentsCheck,
  EditPaymentModal,
  VoidPaymentModal,
  VoidedPaymentsList,
  type EditPaymentTab,
} from "./PaymentLedgerTools";
import { DuplicateUnitsBanner, UnitCleanupModal, findDuplicateUnits } from "./UnitCleanupModal";
import { PortalDeliveryBadge } from "./PortalLinkSecurityControls";
import { chargeLabel } from "@/lib/payment-allocation";
import { TenantMessagingModal } from "./TenantMessagingModal";
import { SettingsSection } from "./SettingsSection";
import ReconciliationSection from "./ReconciliationSection";
import AuditTrailSection from "./AuditTrailSection";
import { LandlordPortalView } from "./LandlordPortalView";
import { TenantPortalView } from "./TenantPortalView";
import { CaretakerPortalView } from "./CaretakerPortalView";
import { NoticesSection } from "./NoticesSection";
import { RemindersSection } from "./RemindersSection";
import { MpesaPasteCard } from "./MpesaPasteCard";
import { BankMessagesSection } from "./BankMessagesSection";
import { WorkspaceSaasModal } from "./WorkspaceSaasModal";
import { PortalLinksManager } from "./PortalLinksManager";
import { RepairsAndVendorsSection } from "./RepairsAndVendorsSection";
import { WorkspaceRepairRoutingCard } from "./WorkspaceRepairRoutingCard";
import { SplitRailsCard } from "./SplitRailsCard";
import { CaretakerSubmissionsSection } from "./CaretakerSubmissionsSection";
import { Phase2OpsSection } from "./Phase2OpsSection";
import { TrialHeaderPill, TrialStatusBanner } from "./TrialStatusBanner";
import { BrandLogo } from "./BrandLogo";
import { PoweredByCredit } from "./ComplianceFooter";
import { ApprovalQueueSection } from "./ApprovalQueueSection";
import { EvictionNoticesTab } from "./EvictionNoticesTab";
import {
  BulkWaterRemindersPanel,
  WaterBillButton,
  WaterBillingModal,
  type WaterTenantSummary,
} from "./WaterBillingQuickActions";
import {
  WaterPaybillModal,
  WaterPaybillSettingsStrip,
  WaterPaybillSummary,
  type WaterPaybillPlot,
} from "./WaterPaybillSettings";
import { OfficialStamp } from "./OfficialStamp";
import { ManagedByBadge } from "@/components/marketplace/trust-ui";

type ActiveTab =
  | "overview"
  | "plots"
  | "payments"
  | "payouts"
  | "tenants"
  | "agreements"
  | "inspections"
  | "notices"
  | "moveouts"
  | "evictions"
  | "water"
  | "reminders"
  | "bank"
  | "letters"
  | "ai"
  | "review"
  | "approvals"
  | "audit"
  | "backup"
  | "portallinks"
  | "submissions"
  | "repairs"
  | "phase2"
  | "settings";

const CACHE_KEY_PREFIX = "ambua-nest-v3-workspace-";
const OFFLINE_QUEUE_KEY = "ambua-nest-v3-offline-queue";

interface ToastMessage {
  id: string;
  type: "success" | "error" | "info";
  text: string;
}

interface AmbuaDashboardProps {
  initialWorkspace: WorkspacePayload | null;
  session: SessionInfo;
}

export function AmbuaDashboard({
  initialWorkspace,
  session,
}: AmbuaDashboardProps) {
  const [viewRole, setViewRole] = useState<ViewRole>("admin");
  const [activeTab, setActiveTab] = useState<ActiveTab>("overview");
  const [activeAgencyId, setActiveAgencyId] = useState<string>(
    initialWorkspace?.agency.id ?? ""
  );
  const [billingPeriod, setBillingPeriod] = useState<string>(
    initialWorkspace?.billingPeriod ?? getCurrentPeriod()
  );
  const [workspace, setWorkspace] = useState<WorkspacePayload | null>(
    initialWorkspace
  );

  // Filters
  const [selectedPlotId, setSelectedPlotId] = useState<string>("all");
  const ledgerRef = useRef<HTMLDivElement>(null);
  const [selectedLandlordFilter, setSelectedLandlordFilter] =
    useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<LedgerFilter>("all");
  const [paymentSearch, setPaymentSearch] = useState<string>("");
  const [paymentPeriodScope, setPaymentPeriodScope] = useState<
    "selected" | "all"
  >("selected");
  const [agreementSearch, setAgreementSearch] = useState<string>("");
  const [agreementStatusFilter, setAgreementStatusFilter] =
    useState<string>("all");

  // Connectivity & Sync state
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [syncState, setSyncState] = useState<SyncState>(
    initialWorkspace ? "synced" : "syncing"
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(
    initialWorkspace?.syncedAt ?? null
  );
  const [offlineQueue, setOfflineQueue] = useState<QueuedOfflinePayment[]>([]);

  // Modals & Popovers
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [paymentTargetTenantId, setPaymentTargetTenantId] = useState<
    string | undefined
  >(undefined);
  const [plotModalOpen, setPlotModalOpen] = useState(false);
  const [editingPlot, setEditingPlot] = useState<PlotSummary | null>(null);
  const [tenantModalOpen, setTenantModalOpen] = useState(false);
  const [tenantModalVacant, setTenantModalVacant] = useState(false);
  const [editingTenant, setEditingTenant] = useState<TenantLedgerItem | null>(
    null
  );
  const [agreementModalOpen, setAgreementModalOpen] = useState(false);
  const [editingAgreement, setEditingAgreement] =
    useState<AgreementItem | null>(null);
  const [printAgreementTargetId, setPrintAgreementTargetId] = useState<
    string | null
  >(null);
  const [payoutPlotId, setPayoutPlotId] = useState("");
  /** Landlord settlements that are due or overdue today. */
  const [settlementAlerts, setSettlementAlerts] = useState(0);
  const officeStaff = Boolean(workspace) && workspace?.staffRole !== "field_agent";
  useEffect(() => {
    if (!officeStaff) return;
    void fetch("/api/payouts", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { alerts?: unknown[] } | null) => setSettlementAlerts(data?.alerts?.length ?? 0))
      .catch(() => undefined);
  }, [officeStaff, workspace]);
  const [editPayment, setEditPayment] = useState<PaymentItem | null>(null);
  const [editPaymentTab, setEditPaymentTab] = useState<EditPaymentTab>("split");
  const openEditPayment = (payment: PaymentItem, tab: EditPaymentTab = "split") => {
    setEditPaymentTab(tab);
    setEditPayment(payment);
  };
  const [voidTarget, setVoidTarget] = useState<PaymentItem | null>(null);
  const [cleanupUnit, setCleanupUnit] = useState<TenantLedgerItem | null>(null);
  const [sendingLinkId, setSendingLinkId] = useState("");
  const [bulkSending, setBulkSending] = useState(false);
  const [photoTenantId, setPhotoTenantId] = useState("");
  const [drawerTenantId, setDrawerTenantId] = useState("");
  const [moveOutTenantId, setMoveOutTenantId] = useState("");
  const [receiptPayment, setReceiptPayment] = useState<PaymentItem | null>(
    null
  );
  const [saasModalOpen, setSaasModalOpen] = useState(false);
  /**
   * Why the workspace could not be loaded. Until now a failed bootstrap (e.g.
   * a PostgreSQL 25P02) left the splash screen up forever, which looks like a
   * hung deploy; this lets the operator see the failure and retry.
   */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notificationsOpen, setNotificationsOpen] = useState(false);

  // Tenant Messaging & Reminders Drawer
  const [waterTarget, setWaterTarget] = useState<WaterTenantSummary | null>(null);
  const [paybillPlot, setPaybillPlot] = useState<WaterPaybillPlot | null>(null);
  const [messagingTarget, setMessagingTarget] = useState<{
    tenant: TenantLedgerItem;
    mode: "reminder" | "thank_you" | "custom";
    payment?: PaymentItem | null;
  } | null>(null);

  // Toast notifications
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const pushToast = useCallback(
    (type: ToastMessage["type"], text: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, type, text }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      if (typeof navigator !== "undefined") {
        setIsOnline(navigator.onLine);
      }
      try {
        const storedQueue = localStorage.getItem(OFFLINE_QUEUE_KEY);
        if (storedQueue) {
          const parsed = JSON.parse(storedQueue);
          if (Array.isArray(parsed)) setOfflineQueue(parsed);
        }
        if (initialWorkspace) {
          localStorage.setItem(
            `${CACHE_KEY_PREFIX}${initialWorkspace.agency.id}-${initialWorkspace.billingPeriod}`,
            JSON.stringify(initialWorkspace)
          );
        }
      } catch {
        // Ignore storage quota errors
      }
    });
    return () => {
      active = false;
    };
  }, [initialWorkspace]);

  const persistQueue = useCallback((nextQueue: QueuedOfflinePayment[]) => {
    setOfflineQueue(nextQueue);
    try {
      localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(nextQueue));
    } catch {
      // Ignore
    }
  }, []);

  const fetchWorkspace = useCallback(
    async (
      periodToLoad: string,
      agencyIdOverride?: string,
      quiet = false
    ): Promise<WorkspacePayload | null> => {
      const targetAgency = agencyIdOverride ?? activeAgencyId;
      if (!quiet) setSyncState("syncing");
      try {
        const qs = new URLSearchParams({ period: periodToLoad });
        if (targetAgency) qs.set("agencyId", targetAgency);
        const res = await fetch(`/api/workspace?${qs.toString()}`, {
          cache: "no-store",
        });
        if (res.status === 401 || res.status === 403) {
          // Session expired or the workspace scope was revoked: force a re-auth
          // instead of silently showing stale data.
          window.location.assign("/login");
          return null;
        }
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          const detail =
            body && typeof body.error === "string" ? body.error : "";
          throw new Error(
            detail
              ? `Workspace error (${res.status}): ${detail}`
              : `Workspace error (${res.status})`
          );
        }
        const data: WorkspacePayload = await res.json();
        setWorkspace(data);
        setActiveAgencyId(data.agency.id);
        setLastSyncedAt(data.syncedAt);
        setSyncState("synced");
        setIsOnline(true);
        setLoadError(null);
        try {
          localStorage.setItem(
            `${CACHE_KEY_PREFIX}${data.agency.id}-${periodToLoad}`,
            JSON.stringify(data)
          );
        } catch {
          // Ignore
        }
        return data;
      } catch (error) {
        setLoadError(
          error instanceof Error && error.message
            ? error.message
            : "The workspace could not be loaded."
        );
        try {
          const cached = localStorage.getItem(
            `${CACHE_KEY_PREFIX}${targetAgency}-${periodToLoad}`
          );
          if (cached) {
            const parsed: WorkspacePayload = JSON.parse(cached);
            setWorkspace(parsed);
            setLastSyncedAt(parsed.syncedAt);
          }
        } catch {
          // Ignore
        }
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          setIsOnline(false);
          setSyncState("offline");
        } else {
          setSyncState("error");
        }
        return null;
      }
    },
    [activeAgencyId]
  );

  const flushOfflineQueue = useCallback(async () => {
    let queueSnapshot: QueuedOfflinePayment[] = [];
    try {
      const stored = localStorage.getItem(OFFLINE_QUEUE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) queueSnapshot = parsed;
      }
    } catch {
      return;
    }

    if (queueSnapshot.length === 0) return;

    setSyncState("syncing");
    const remaining: QueuedOfflinePayment[] = [];
    let syncedCount = 0;

    for (const item of queueSnapshot) {
      try {
        const res = await fetch("/api/payments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: item.tenantId,
            amount: item.amount,
            mpesaCode: item.mpesaCode,
            paymentMethod: item.paymentMethod,
            paymentDate: item.paymentDate,
            billingPeriod: item.billingPeriod,
            notes: item.notes,
            rawMessage: item.rawMessage ?? "",
            transactionTime: item.transactionTime ?? "",
            transactionAt: item.transactionAt ?? "",
            payerName: item.payerName ?? "",
            payerPhone: item.payerPhone ?? "",
            // Charge split queued offline (Rent | Security Deposit | Water Bill).
            chargeType: item.chargeType,
            rentAmount: item.rentAmount,
            waterAmount: item.waterAmount,
            depositAmount: item.depositAmount,
          }),
        });
        if (res.ok || res.status === 409) {
          syncedCount += 1;
        } else {
          remaining.push(item);
        }
      } catch {
        remaining.push(item);
      }
    }

    persistQueue(remaining);
    if (syncedCount > 0) {
      pushToast(
        "success",
        `Synced ${syncedCount} offline queued payment${
          syncedCount === 1 ? "" : "s"
        } to PostgreSQL.`
      );
      await fetchWorkspace(billingPeriod, undefined, true);
    }
  }, [billingPeriod, fetchWorkspace, persistQueue, pushToast]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      void flushOfflineQueue().then(() => fetchWorkspace(billingPeriod));
    };
    const handleOffline = () => {
      setIsOnline(false);
      setSyncState("offline");
      pushToast(
        "info",
        "Connection lost — Offline Mode active using cached snapshot."
      );
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [billingPeriod, fetchWorkspace, flushOfflineQueue, pushToast]);

  // If SSR workspace was deferred, load once on mount asynchronously
  useEffect(() => {
    if (initialWorkspace) return;
    let active = true;
    (async () => {
      if (active) {
        await fetchWorkspace(billingPeriod);
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePeriodChange = (nextPeriod: string) => {
    setBillingPeriod(nextPeriod);
    void fetchWorkspace(nextPeriod);
  };

  const handleManualSync = async () => {
    await flushOfflineQueue();
    await fetchWorkspace(billingPeriod);
  };

  const handleSwitchAgency = async (nextAgencyId: string) => {
    if (!nextAgencyId || nextAgencyId === (workspace?.agency.id ?? "")) return;
    setSelectedPlotId("all");
    try {
      // The active workspace lives in the session, so switching re-issues it
      // server-side instead of trusting a client-supplied agency id.
      const res = await fetch("/api/auth/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agencyId: nextAgencyId }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        pushToast("error", json.error || "Unable to switch workspace.");
        return;
      }
      window.location.assign("/dashboard");
    } catch {
      pushToast("error", "Network error while switching workspace.");
    }
  };

  /** M-Pesa codes per tenant, so the ledger search finds any payment. */
  const codesByTenant = useMemo(() => {
    const codes = new Map<string, string>();
    for (const payment of workspace?.payments ?? []) {
      if (!payment.mpesaCode) continue;
      codes.set(payment.tenantId, `${codes.get(payment.tenantId) ?? ""} ${payment.mpesaCode}`);
    }
    return codes;
  }, [workspace]);

  const plotTenants = useMemo(
    () =>
      (workspace?.tenants ?? []).filter((t) => selectedPlotId === "all" || t.plotId === selectedPlotId),
    [workspace, selectedPlotId]
  );
  const selectedPlots = useMemo(
    () => (workspace?.plots ?? []).filter((p) => selectedPlotId === "all" || p.id === selectedPlotId),
    [workspace, selectedPlotId]
  );
  const ledgerUnits = useMemo(() => currentUnits(plotTenants), [plotTenants]);
  const kpis = useMemo(
    () =>
      ledgerKpis(ledgerUnits, plotTenants, selectedPlots),
    [ledgerUnits, plotTenants, selectedPlots]
  );

  // Filtered tenant ledger rows (already naturally sorted per plot!)
  const filteredTenants = useMemo(() => {
    const words = searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    // A search also reaches former tenants, whose payments stay on file.
    return (words.length > 0 ? plotTenants : ledgerUnits).filter((t) => {
      if (!matchesFilter(t, statusFilter)) return false;
      if (words.length === 0) return true;
      const hay =
        `${t.fullName} ${t.unitNumber} ${t.phone} ${t.phone.replace(/\D/g, "").replace(/^254/, "0")} ${t.plotName} ${codesByTenant.get(t.id) ?? ""} ${t.landlordName}`.toLowerCase();
      return words.every((word) => hay.includes(word));
    });
  }, [plotTenants, ledgerUnits, statusFilter, searchQuery, codesByTenant]);

  /** Each unit's payment for this month, or its newest one. */
  const latestPayment = useMemo(() => {
    const latest = new Map<string, PaymentItem>();
    for (const payment of workspace?.payments ?? []) {
      const known = latest.get(payment.tenantId);
      if (!known || (known.billingPeriod !== billingPeriod && payment.billingPeriod === billingPeriod)) {
        latest.set(payment.tenantId, payment);
      }
    }
    return latest;
  }, [workspace, billingPeriod]);

  /** Deposits stay apart from rent, so they are listed on their own. */
  const depositsByPlot = selectedPlots.map((plot) => ({
    plotId: plot.id,
    plotName: plot.name,
    amount: ledgerUnits
      .filter((t) => t.plotId === plot.id && (t.status === "active" || t.status === "notice"))
      .reduce((sum, t) => sum + t.depositOnFile, 0),
    withLandlord: plot.terms.collectionMode === "direct_to_landlord",
  }));

  const showLedger = (filter: LedgerFilter) => {
    setStatusFilter(filter);
    ledgerRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  const canManageLedger = Boolean(workspace) && workspace?.staffRole !== "field_agent";
  const duplicateUnits = useMemo(
    () => findDuplicateUnits(workspace?.tenants ?? []),
    [workspace]
  );
  const unnotifiedTenants = useMemo(
    () =>
      (workspace?.tenants ?? []).filter(
        (t) => t.status === "active" && t.portalLinkStatus !== "sent"
      ),
    [workspace]
  );

  const filteredPayments = useMemo(() => {
    if (!workspace) return [];
    const q = paymentSearch.trim().toLowerCase();
    return workspace.payments.filter((p) => {
      if (selectedPlotId !== "all" && p.plotId !== selectedPlotId) return false;
      if (
        paymentPeriodScope === "selected" &&
        p.billingPeriod !== billingPeriod
      ) {
        return false;
      }
      if (q) {
        const hay =
          `${p.mpesaCode} ${p.tenantName} ${p.unitNumber} ${p.plotName} ${p.paymentMethod} ${p.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    workspace,
    selectedPlotId,
    paymentPeriodScope,
    billingPeriod,
    paymentSearch,
  ]);

  const filteredAgreements = useMemo(() => {
    if (!workspace) return [];
    const q = agreementSearch.trim().toLowerCase();
    return workspace.agreements.filter((a) => {
      if (selectedPlotId !== "all" && a.plotId !== selectedPlotId) return false;
      if (
        agreementStatusFilter !== "all" &&
        a.status !== agreementStatusFilter
      ) {
        return false;
      }
      if (q) {
        const hay =
          `${a.tenantName} ${a.unitNumber} ${a.plotName} ${a.terms} ${a.workflowStage}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [workspace, selectedPlotId, agreementStatusFilter, agreementSearch]);

  const roleNotifications = useMemo(() => {
    if (!workspace) return [];
    const targetRole = viewRole === "admin" ? "agent" : viewRole;
    return workspace.notifications.filter((n) => n.recipientRole === targetRole);
  }, [workspace, viewRole]);

  const unreadNotifCount = roleNotifications.filter((n) => !n.isRead).length;

  const closeDrawer = useCallback(() => setDrawerTenantId(""), []);
  const closeNotifications = useCallback(() => setNotificationsOpen(false), []);

  const startMoveOut = (tenant: TenantLedgerItem) => {
    setDrawerTenantId("");
    setMoveOutTenantId(tenant.id);
    setActiveTab("moveouts");
    window.scrollTo({ top: 0 });
  };

  // Actions
  const handleRecordPaymentOnline = async (payload: {
    tenantId: string;
    amount: number;
    mpesaCode: string;
    paymentMethod: "M-Pesa" | "Bank Transfer" | "Cash" | "Cheque";
    paymentDate: string;
    billingPeriod: string;
    notes: string;
    chargeType?: PaymentChargeType;
    rentAmount?: number;
    waterAmount?: number;
    depositAmount?: number;
  }) => {
    const res = await fetch("/api/payments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json.error || "Failed to record payment");
    }
    const waterBalance: number | undefined =
      typeof json.waterBalance === "number" ? json.waterBalance : undefined;
    pushToast(
      "success",
      `Payment of ${formatKES(payload.amount)} ${
        payload.mpesaCode ? `(${payload.mpesaCode})` : ""
      } recorded — Official Stamped Receipt generated!${
        payload.chargeType === "water" && waterBalance !== undefined
          ? waterBalance > 0
            ? ` Water balance remaining: ${formatKES(waterBalance)}.`
            : " Water account fully settled."
          : ""
      }`
    );
    const refreshed = await fetchWorkspace(billingPeriod);
    const createdId: string | undefined = json.payment?.id;
    if (refreshed && createdId) {
      const createdPayment = refreshed.payments.find((p) => p.id === createdId);
      if (createdPayment) {
        setReceiptPayment(createdPayment);
      }
    }
  };

  const handleQueueOfflinePayment = (payload: {
    tenant: TenantLedgerItem;
    amount: number;
    mpesaCode: string;
    paymentMethod: string;
    paymentDate: string;
    billingPeriod: string;
    notes: string;
    rawMessage: string;
    transactionTime: string;
    transactionAt: string;
    payerName: string;
    payerPhone: string;
    chargeType?: PaymentChargeType;
    rentAmount?: number;
    waterAmount?: number;
    depositAmount?: number;
  }) => {
    const entry: QueuedOfflinePayment = {
      localId: `offline-${Date.now()}`,
      tenantId: payload.tenant.id,
      tenantName: payload.tenant.fullName,
      plotId: payload.tenant.plotId,
      plotName: payload.tenant.plotName,
      unitNumber: payload.tenant.unitNumber,
      amount: payload.amount,
      mpesaCode: payload.mpesaCode,
      paymentMethod: payload.paymentMethod,
      paymentDate: payload.paymentDate,
      billingPeriod: payload.billingPeriod,
      notes: payload.notes,
      rawMessage: payload.rawMessage,
      transactionTime: payload.transactionTime,
      transactionAt: payload.transactionAt,
      payerName: payload.payerName,
      payerPhone: payload.payerPhone,
      chargeType: payload.chargeType,
      rentAmount: payload.rentAmount,
      waterAmount: payload.waterAmount,
      depositAmount: payload.depositAmount,
      queuedAt: new Date().toISOString(),
    };
    persistQueue([...offlineQueue, entry]);
    pushToast(
      "info",
      `Queued ${formatKES(payload.amount)} offline — will auto-sync on reconnect.`
    );
  };

  /** Balances, arrears and landlord totals all come from the workspace reload. */
  const handleLedgerChanged = async (message: string) => {
    pushToast("success", message);
    await fetchWorkspace(billingPeriod);
  };

  const handleSavePlot = async (payload: {
    id?: string;
    name: string;
    code: string;
    location: string;
    landlordName: string;
    landlordPhone: string;
    caretakerName: string;
    caretakerPhone: string;
    totalUnits: number;
    notes: string;
    houseRules: string;
    announcements: string;
    restrictedAgentIds: string[];
    managedBy?: "AGENT" | "LANDLORD";
    waterBillingMode?: "direct" | "metered";
    rentCollectionMode?: string;
    repairSettlementMode?: string;
    autoApproveRepairLimitKes?: number | null;
    defaultVendorId?: string | null;
    autoDispatchAssignedVendor?: boolean;
    rentPaybill?: string;
    rentTill?: string;
    rentAccountName?: string;
    penaltyTill?: string;
    penaltyPaybill?: string;
    penaltyAccountName?: string;
  }) => {
    const isEdit = Boolean(payload.id);
    const res = await fetch(
      isEdit ? `/api/plots/${encodeURIComponent(payload.id!)}` : "/api/plots",
      {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payload,
          agencyId: workspace?.agency.id,
        }),
      }
    );
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Failed to save plot");
    pushToast(
      "success",
      isEdit
        ? `Updated plot "${payload.name}".`
        : `Created plot "${payload.name}".`
    );
    await fetchWorkspace(billingPeriod);
  };

  const handleDeletePlot = async (plot: PlotSummary) => {
    if (
      !window.confirm(
        `Delete plot "${plot.name}" and its ${plot.totalTenants} linked tenants?`
      )
    ) {
      return;
    }
    const res = await fetch(`/api/plots/${encodeURIComponent(plot.id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      if (selectedPlotId === plot.id) setSelectedPlotId("all");
      pushToast("success", `Deleted plot "${plot.name}".`);
      await fetchWorkspace(billingPeriod);
    } else {
      pushToast("error", "Failed to delete plot.");
    }
  };

  const handleSaveTenant = async (payload: TenantSavePayload) => {
    const isEdit = Boolean(payload.id);
    const res = await fetch(
      isEdit
        ? `/api/tenants/${encodeURIComponent(payload.id!)}`
        : "/api/tenants",
      {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );
    const json = await res.json();
    if (!res.ok) {
      // The unit list may be stale (someone else filled or removed the unit).
      if (res.status === 409) void fetchWorkspace(billingPeriod);
      throw new Error(json.error || "Failed to save tenant");
    }
    pushToast(
      "success",
      isEdit
        ? `Updated unit ${payload.unitNumber} (${payload.fullName}).`
        : payload.status === "vacant"
        ? `Added vacant unit ${payload.unitNumber}.`
        : `Added ${payload.fullName} (Unit ${payload.unitNumber}).`
    );
    if (json.portalLink) {
      pushToast(
        json.portalLink.status === "sent" ? "success" : "info",
        json.portalLink.status === "sent"
          ? `Portal link sent to ${payload.fullName} on WhatsApp.`
          : `Portal link not sent: ${json.portalLink.error}`
      );
    }
    await fetchWorkspace(billingPeriod);
  };

  const handleToggleLockout = async (tenant: TenantLedgerItem) => {
    const nextLocked = !tenant.lockoutActive;
    const msg = nextLocked
      ? `Apply Lockout on Unit ${tenant.unitNumber} (${tenant.fullName}) and add KES 1,000 lockout/unlock penalty to arrears balance?`
      : `Unlock Unit ${tenant.unitNumber} (${tenant.fullName}) and clear KES ${tenant.lockoutPenaltyDue || 1000} lockout penalty?`;
    if (!window.confirm(msg)) return;
    const res = await fetch(`/api/tenants/${encodeURIComponent(tenant.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lockoutActive: nextLocked,
        lockoutPenaltyDue: nextLocked ? 1000 : 0,
      }),
    });
    if (res.ok) {
      pushToast(
        nextLocked ? "info" : "success",
        nextLocked
          ? `Unit ${tenant.unitNumber} locked out (+KES 1,000 penalty added to ledger).`
          : `Unit ${tenant.unitNumber} unlocked & penalty cleared.`
      );
      await fetchWorkspace(billingPeriod);
    } else {
      pushToast("error", "Could not update lockout state.");
    }
  };

  const handleDeleteTenant = async (tenant: TenantLedgerItem) => {
    if (
      !window.confirm(
        `Remove tenant ${tenant.fullName} (Unit ${tenant.unitNumber})?`
      )
    ) {
      return;
    }
    const res = await fetch(`/api/tenants/${encodeURIComponent(tenant.id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      pushToast("success", `Removed tenant ${tenant.fullName}.`);
      await fetchWorkspace(billingPeriod);
    } else {
      const json = await res.json().catch(() => null);
      if (json?.code === "PAYMENTS_LEFT" && canManageLedger) {
        setCleanupUnit(tenant);
        return;
      }
      pushToast("error", json?.error || "Failed to remove tenant.");
    }
  };

  /** (Re)sends the tenant's private portal link on WhatsApp. */
  const handleResendPortalLink = async (tenant: TenantLedgerItem) => {
    setSendingLinkId(tenant.id);
    try {
      const res = await fetch(`/api/tenants/${encodeURIComponent(tenant.id)}/portal-link`, {
        method: "POST",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not send the portal link.");
      const sent = json.delivery?.status === "sent";
      pushToast(
        sent ? "success" : "error",
        sent
          ? `Portal link sent to ${tenant.fullName} on WhatsApp.`
          : `Portal link not sent: ${json.delivery?.error || "WhatsApp is not available."}`
      );
      await fetchWorkspace(billingPeriod);
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Could not send the portal link.");
    } finally {
      setSendingLinkId("");
    }
  };

  /** Bulk send; the server skips everyone who already received their link. */
  const handleSendUnnotifiedLinks = async () => {
    if (
      !window.confirm(
        `Send a private portal link on WhatsApp to ${unnotifiedTenants.length} active tenant(s) who have not received one?`
      )
    ) {
      return;
    }
    setBulkSending(true);
    const total = { sent: 0, failed: 0, noPhone: 0, revoked: 0 };
    try {
      let runStartedAt: string | undefined;
      let remaining = 1;
      while (remaining > 0) {
        const res = await fetch("/api/tenants/portal-links-send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runStartedAt }),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json) throw new Error(json?.error || "Could not send the portal links.");
        total.sent += json.sent;
        total.failed += json.failed;
        total.noPhone += json.noPhone;
        total.revoked = json.revoked;
        runStartedAt = json.runStartedAt;
        // A batch that touched nobody means another run is handling them.
        if (json.sent + json.failed + json.noPhone === 0) break;
        remaining = json.remaining;
      }
      pushToast(
        total.failed > 0 ? "error" : "success",
        [
          `Sent ${total.sent} portal link(s).`,
          total.failed > 0 ? `${total.failed} failed.` : "",
          total.noPhone > 0 ? `${total.noPhone} without a valid phone.` : "",
          total.revoked > 0 ? `${total.revoked} skipped (access revoked).` : "",
        ]
          .filter(Boolean)
          .join(" ")
      );
    } catch (err) {
      pushToast(
        "error",
        `${err instanceof Error ? err.message : "Could not send the portal links."}${
          total.sent > 0 ? ` ${total.sent} were sent before this.` : ""
        }`
      );
    } finally {
      setBulkSending(false);
      await fetchWorkspace(billingPeriod);
    }
  };

  const openUnitPhotos = (tenant: TenantLedgerItem) => {
    setTenantModalOpen(false);
    setPhotoTenantId(tenant.id);
    setActiveTab("inspections");
  };

  // Copy / send the tenant's personal app-access link (/app/<code>).
  const handleTenantAppLink = async (tenant: TenantLedgerItem) => {
    try {
      const res = await fetch(
        `/api/tenants/${encodeURIComponent(tenant.id)}/app-link`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ send: true }),
        }
      );
      const json = (await res.json().catch(() => null)) as {
        url?: string;
        sent?: boolean;
        outcome?: string;
        error?: string;
      };
      if (!res.ok || !json.url) {
        throw new Error(json?.error || "Could not create the app link.");
      }
      try {
        await navigator.clipboard.writeText(json.url);
      } catch {
        // Clipboard blocked — the link still went out on WhatsApp.
      }
      if (json.sent) {
        pushToast(
          "success",
          `App link copied & sent to ${tenant.fullName} on WhatsApp.`
        );
      } else {
        pushToast(
          "info",
          `App link copied for ${tenant.fullName}.${
            json.outcome ? ` WhatsApp: ${json.outcome}` : ""
          }`
        );
      }
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Could not create the app link."
      );
    }
  };

  // Broadcast every active tenant their own link on WhatsApp.

  const handleSaveAgreement = async (payload: AgreementSavePayload) => {
    const isEdit = Boolean(payload.id);
    const res = await fetch(
      isEdit
        ? `/api/agreements/${encodeURIComponent(payload.id!)}`
        : "/api/agreements",
      {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          isEdit
            ? { action: "edit", ...payload }
            : { startWorkflow: true, ...payload }
        ),
      }
    );
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Failed to save agreement");
    pushToast(
      "success",
      isEdit
        ? "Draft tenancy agreement updated (version bumped)."
        : "Tenancy agreement drafted with full policy terms & entered approval workflow!"
    );
    await fetchWorkspace(billingPeriod);
  };

  const handleAgreementWorkflowAction = async (
    agreementId: string,
    payload: {
      action:
        | "caretaker_approve"
        | "agent_stamp"
        | "landlord_stamp"
        | "tenant_sign_online"
        | "tenant_upload_signed";
      actorName?: string;
      notes?: string;
      landlordStampLabel?: string;
      tenantSignatureName?: string;
      signedFileName?: string;
      signedFileUrl?: string;
    }
  ) => {
    const targetAgr = workspace?.agreements.find((a) => a.id === agreementId);
    const res = await fetch(
      `/api/agreements/${encodeURIComponent(agreementId)}`,
      {
        method: "PATCH",
        headers: buildApiHeaders({
          role: viewRole,
          agencyId: workspace?.agency.id ?? activeAgencyId,
          landlordName:
            viewRole === "landlord" ? targetAgr?.landlordName : undefined,
          caretakerName:
            viewRole === "caretaker" ? targetAgr?.caretakerName : undefined,
          tenantId: viewRole === "tenant" ? targetAgr?.tenantId : undefined,
        }),
        body: JSON.stringify(payload),
      }
    );
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json.error || "Workflow transition failed");
    }
    pushToast(
      "success",
      `Agreement updated: ${payload.action.replace(/_/g, " ")}.`
    );
    await fetchWorkspace(billingPeriod);
  };

  const handleDeleteAgreement = async (id: string) => {
    if (!window.confirm("Delete this draft tenancy agreement?")) return;
    const res = await fetch(`/api/agreements/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      pushToast("success", "Draft agreement deleted.");
      await fetchWorkspace(billingPeriod);
    } else {
      const json = await res.json().catch(() => ({}));
      pushToast(
        "error",
        json.error || "Signed & Locked agreements are immutable and cannot be deleted."
      );
    }
  };

  const handleDeleteRemittance = async (id: string) => {
    if (!window.confirm("Remove this stamped remittance record?")) return;
    const res = await fetch(`/api/remittances/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      pushToast("success", "Remittance record deleted.");
      await fetchWorkspace(billingPeriod);
    }
  };

  const handleLogTenantMessage = async (payload: {
    tenantId: string;
    messageType: "reminder" | "thank_you" | "custom";
    channel: "whatsapp" | "sms" | "copy" | "log";
    billingPeriod: string;
    subject: string;
    body: string;
    recipientPhone: string;
  }) => {
    const res = await fetch("/api/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      pushToast(
        "success",
        `Logged ${payload.messageType.replace("_", " ")} via ${payload.channel}.`
      );
      await fetchWorkspace(billingPeriod, undefined, true);
    }
  };

  const handleDeleteTenantMessage = async (id: string) => {
    const res = await fetch(`/api/messages/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      pushToast("success", "Message log deleted.");
      await fetchWorkspace(billingPeriod, undefined, true);
    }
  };

  const handleSaveAgencySettings = async (updates: Partial<Agency>) => {
    const res = await fetch("/api/agency", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...updates,
        agencyId: workspace?.agency.id,
      }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Failed to save agency settings");
    pushToast("success", "Agency branding, stamp & SaaS settings saved!");
    await fetchWorkspace(billingPeriod);
  };

  const handleMarkNotificationsRead = async () => {
    if (!workspace) return;
    const role = viewRole === "admin" ? "agent" : viewRole;
    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agencyId: workspace.agency.id,
        recipientRole: role,
        markAll: true,
      }),
    });
    await fetchWorkspace(billingPeriod, undefined, true);
  };

  const [paymentDefaultChargeType, setPaymentDefaultChargeType] =
    useState<PaymentChargeType>("rent");
  const [paymentModalKey, setPaymentModalKey] = useState(0);

  const openQuickPaymentForTenant = (
    tenantId: string,
    chargeType: PaymentChargeType = "rent"
  ) => {
    setPaymentTargetTenantId(tenantId);
    setPaymentDefaultChargeType(chargeType);
    // Remount the modal so the charge type/tenant defaults take effect.
    setPaymentModalKey((key) => key + 1);
    setPaymentModalOpen(true);
  };

  const pendingMpesaCount =
    workspace?.mpesaSubmissions.filter((s) => s.status === "pending_approval")
      .length ?? 0;

  /** Tenants shaped for the water module (row badges, drawer, bulk panel). */
  const waterTenants = useMemo<WaterTenantSummary[]>(
    () =>
      (workspace?.tenants ?? []).map((t) => ({
        id: t.id,
        fullName: t.fullName,
        unitNumber: t.unitNumber,
        plotId: t.plotId,
        plotName: t.plotName,
        phone: t.phone,
        status: t.status,
        currentWaterBill: t.currentWaterBill,
        waterArrears: t.waterArrears,
        waterAccountNo: t.waterAccountNo,
        plotWaterPaybillBusinessNo: t.plotWaterPaybillBusinessNo,
        plotWaterPaybillAccountNo: t.plotWaterPaybillAccountNo,
      })),
    [workspace?.tenants]
  );

  const navItems: {
    id: ActiveTab;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
    alert?: boolean;
  }[] = [
    {
      id: "overview",
      label: "Overview & Ledger",
      shortLabel: "Ledger",
      icon: LayoutDashboard,
    },
    {
      id: "plots",
      label: "Plots & Landlords",
      shortLabel: "Plots",
      icon: Building2,
      badge: workspace?.plots.length,
    },
    {
      id: "payments",
      label: "M-Pesa Payments",
      shortLabel: "M-Pesa",
      icon: CreditCard,
      badge:
        pendingMpesaCount > 0
          ? pendingMpesaCount
          : workspace?.payments.filter((p) => p.billingPeriod === billingPeriod)
              .length,
      alert: pendingMpesaCount > 0,
    },
    {
      id: "payouts",
      label: "Landlord Payouts",
      shortLabel: "Payouts",
      icon: Landmark,
      badge: settlementAlerts || undefined,
      alert: settlementAlerts > 0,
    },
    {
      id: "review",
      label: "M-Pesa Reconciliation",
      shortLabel: "Review",
      icon: ShieldAlert,
      badge: workspace?.suspenseCount || undefined,
      alert: Boolean(workspace?.suspenseCount),
    },
    {
      id: "approvals",
      label: "CEO Approval Queue",
      shortLabel: "Approvals",
      icon: ClipboardCheck,
      badge: workspace?.pendingApprovalCount,
      alert: Boolean(workspace?.pendingApprovalCount),
    },
    {
      id: "tenants",
      label: "Tenants & Contacts",
      shortLabel: "Tenants",
      icon: Users,
      badge: workspace?.tenants.length,
    },
    {
      id: "agreements",
      label: "Agreements",
      shortLabel: "Leases",
      icon: FileText,
      badge: workspace?.agreements.length,
    },
    {
      id: "inspections",
      label: "Inspections",
      shortLabel: "Photos",
      icon: Camera,
      badge:
        workspace?.inspections.reduce((s, i) => s + i.photos.length, 0) ||
        undefined,
    },
    {
      id: "notices",
      label: "30-Day Notices",
      shortLabel: "Notices",
      icon: FileSignature,
      badge: workspace?.notices.length || undefined,
    },
    {
      id: "moveouts",
      label: "Move-Outs & Deposits",
      shortLabel: "Move-out",
      icon: DoorOpen,
    },
    {
      id: "evictions",
      label: "Eviction / Notice to Vacate",
      shortLabel: "Evictions",
      icon: Gavel,
    },
    {
      id: "water",
      label: "Water Bills & Arrears",
      shortLabel: "Water",
      icon: Droplets,
      badge: waterTenants.filter((t) => t.waterArrears + t.currentWaterBill > 0)
        .length || undefined,
    },
    {
      id: "reminders",
      label: "Rent Reminders",
      shortLabel: "Remind",
      icon: BellRing,
      badge: workspace?.kpis.arrearsTenantsCount || undefined,
    },
    {
      id: "bank",
      label: "Bank Messages",
      shortLabel: "Bank",
      icon: Landmark,
      badge: workspace?.bankMessages.length || undefined,
    },
    {
      id: "letters",
      label: "Mgmt Request Letter",
      shortLabel: "Letter",
      icon: FileEdit,
      badge: workspace?.managementLetters.length || undefined,
    },
    {
      id: "ai",
      label: "WhatsApp AI Agent",
      shortLabel: "AI Bot",
      icon: Bot,
      badge:
        workspace?.whatsappAiLogs.filter((l) => l.handoffRequired).length ||
        undefined,
    },
    {
      id: "audit",
      label: "Audit Trail",
      shortLabel: "Audit",
      icon: History,
    },
    {
      id: "backup",
      label: "Backup & Restore",
      shortLabel: "Backup",
      icon: DatabaseBackup,
    },
    {
      id: "portallinks",
      label: "Caretaker & Landlord Links",
      shortLabel: "Links",
      icon: Link2,
    },
    {
      id: "submissions",
      label: "Caretaker Submissions",
      shortLabel: "Field",
      icon: ClipboardCheck,
    },
    {
      id: "repairs",
      label: "Repairs & Fundis",
      shortLabel: "Repairs",
      icon: Wrench,
    },
    {
      id: "phase2",
      label: "Commissions, Agreements & Health",
      shortLabel: "Phase 2",
      icon: BadgeCheck,
    },
    {
      id: "settings",
      label: "Settings & Stamp",
      shortLabel: "Settings",
      icon: Settings,
    },
  ];

  const openRecordPayment = () => {
    setPaymentTargetTenantId(undefined);
    setPaymentDefaultChargeType("rent");
    setPaymentModalKey((key) => key + 1);
    setPaymentModalOpen(true);
  };
  const selectNav = (id: string) => {
    if (id === "new-agency") return setSaasModalOpen(true);
    setActiveTab(id as ActiveTab);
    window.scrollTo({ top: 0 });
  };
  const pickNav = (...ids: ActiveTab[]): NavItem[] =>
    ids
      // Field agents cannot change agency settings or settle a move-out.
      .filter((id) => canManageLedger || (id !== "settings" && id !== "moveouts"))
      .flatMap((id) => navItems.filter((item) => item.id === id));
  const managerLink = (item: NavItem): NavItem[] => (canManageLedger ? [item] : []);
  const platformOwner = Boolean(workspace?.agency.isPrimary);

  /** `extra` holds the less used screens, which fold behind "More". */
  const navSections: NavSection[] = [
    {
      id: "core",
      label: "Core",
      items: pickNav("overview", "payments", "review", "approvals"),
      extra: pickNav("payouts", "reminders", "bank", "phase2"),
    },
    {
      id: "tenancy",
      label: "Tenancy",
      items: pickNav("plots", "tenants", "agreements", "inspections", "water"),
      extra: pickNav("notices", "moveouts", "evictions", "submissions", "repairs", "letters"),
    },
    {
      id: "documents",
      label: "Documents",
      items: [
        // Eldoret video marketplace: every agency can list; the platform owner moderates.
        ...managerLink({ id: "marketplace", label: "Video Marketplace", icon: Video, href: "/marketplace" }),
        ...(platformOwner
          ? [{ id: "marketplace-admin", label: "Agent Verification Queue", icon: BadgeCheck, href: "/marketplace/admin" }]
          : []),
        ...managerLink({ id: "rails", label: "Payments & Rails", icon: Wallet, href: "/settings/payments" }),
        ...managerLink({
          id: "signatures",
          label: "Signatures & Agreements",
          icon: FileSignature,
          href: "/settings/signatures",
        }),
        {
          id: "tick-print",
          label: "Thermal / Tick Print",
          icon: Printer,
          href: `/print/tick-sheet?${new URLSearchParams({
            period: billingPeriod,
            ...(selectedPlotId === "all" ? {} : { plotId: selectedPlotId }),
          })}`,
        },
      ],
      extra: [],
    },
    {
      id: "settings",
      label: "Settings",
      items: [
        // WhatsApp is owner/office-manager only, never a field agent.
        ...managerLink({ id: "whatsapp", label: "WhatsApp Connection", icon: MessageCircle, href: "/settings/whatsapp" }),
        ...managerLink({ id: "billing", label: "Platform Billing", icon: CreditCard, href: "/settings/billing" }),
        { id: "team", label: "Office Team & Roles", icon: Users, href: "/settings/team" },
        { id: "account", label: "Account & Password", icon: KeyRound, href: "/settings/account" },
        // Platform-owner-only: partner agencies never see these.
        ...(platformOwner
          ? [{ id: "partners", label: "Partner Agencies", icon: Building2, href: "/super-admin" }]
          : []),
      ],
      extra: [
        ...pickNav("settings", "portallinks", "ai", "audit", "backup"),
        ...(platformOwner ? [{ id: "new-agency", label: "New Agency", icon: Plus }] : []),
      ],
    },
  ];

  if (!workspace) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#F8FAFC] p-6">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/brand/ambua-nest-realty-logo.png"
          alt="Ambua Nest Realty"
          className="h-24 w-auto"
        />
        <h1 className="mt-4 text-lg font-bold text-slate-900">Agency workspace</h1>
        {loadError ? (
          <div className="mt-3 w-full max-w-md rounded-2xl border border-rose-200 bg-white p-4 text-center shadow-sm">
            <p className="text-sm font-extrabold text-rose-700">
              The workspace could not load
            </p>
            <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-600">
              {loadError}
            </p>
            <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
              The database is being prepared on the server. Retry in a moment — if it
              keeps failing, contact your platform administrator.
            </p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setLoadError(null);
                  setSyncState("syncing");
                  void fetchWorkspace(billingPeriod);
                }}
                className="rounded-xl bg-forest px-3 py-2 text-xs font-bold text-white transition hover:bg-forest-deep"
              >
                Retry now
              </button>
              <a
                href="/api/health"
                target="_blank"
                rel="noreferrer"
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700"
              >
                Database health
              </a>
              <a
                href="/login"
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700"
              >
                Sign in again
              </a>
            </div>
          </div>
        ) : (
          <p className="mt-1 text-sm text-slate-500">
            Bootstrapping PostgreSQL tables &amp; loading workspace…
          </p>
        )}
      </div>
    );
  }

  const drawerTenant = drawerTenantId
    ? workspace.tenants.find((t) => t.id === drawerTenantId) ?? null
    : null;
  const receiptTenant = receiptPayment
    ? workspace.tenants.find((t) => t.id === receiptPayment.tenantId) ?? null
    : null;
  const receiptTenantPeriodPayments = receiptPayment
    ? workspace.payments.filter(
        (p) =>
          p.tenantId === receiptPayment.tenantId &&
          p.billingPeriod === receiptPayment.billingPeriod
      )
    : [];

  const printAgreementTarget = printAgreementTargetId
    ? workspace.agreements.find((a) => a.id === printAgreementTargetId) ?? null
    : null;
  const printAgreementTenant = printAgreementTarget
    ? workspace.tenants.find((t) => t.id === printAgreementTarget.tenantId) ??
      null
    : null;
  const printAgreementPlot = printAgreementTarget
    ? workspace.plots.find((p) => p.id === printAgreementTarget.plotId) ?? null
    : null;

  return (
    <>
      <div className="app-shell-root min-h-screen bg-canvas pb-36 md:flex md:pb-0">
        <DashboardSidebar
          sections={viewRole === "admin" ? navSections : []}
          active={activeTab}
          onSelect={selectNav}
          header={(rail) => (
            <>
              <button
                type="button"
                onClick={() => {
                  setViewRole("admin");
                  selectNav("overview");
                }}
                aria-label={rail ? `${workspace.agency.name}, back to the ledger` : undefined}
                className={`flex w-full items-center gap-2.5 rounded-lg text-left hover:bg-white/10 ${rail ? "justify-center py-1" : "p-1"}`}
              >
                <BrandLogo agency={workspace.agency} baseSizePx={rail ? 32 : 36} className="bg-white/10 ring-white/25" />
                {rail ? null : (
                  <span className="min-w-0 text-sm leading-snug font-bold break-words text-white">
                    {workspace.agency.name}
                  </span>
                )}
              </button>
              {!rail && workspace.agenciesList.length > 1 ? (
                <select
                  value={workspace.agency.id}
                  onChange={(e) => void handleSwitchAgency(e.target.value)}
                  aria-label="Switch agency"
                  className="mt-2.5 min-h-9 w-full rounded-lg border border-white/20 bg-forest-deep px-2 text-xs font-semibold text-white"
                >
                  {workspace.agenciesList.map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      {ag.name}
                    </option>
                  ))}
                </select>
              ) : null}
            </>
          )}
          footer={
            <>
              {viewRole === "admin" ? <TrialHeaderPill className="mb-2" /> : null}
              <div className="flex items-center justify-between gap-2 px-3 pb-1 text-xs text-emerald-100/90">
                <span>Paybill</span>
                <span className="num font-semibold text-white">{workspace.agency.paybillNumber || "Not set"}</span>
              </div>
              <button
                type="button"
                onClick={() => setNotificationsOpen(true)}
                className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-xs font-semibold text-emerald-100/90 hover:bg-white/10 hover:text-white"
              >
                <Bell className="h-[18px] w-[18px]" aria-hidden />
                <span className="flex-1">Notifications</span>
                {unreadNotifCount > 0 ? (
                  <span className="num rounded-full bg-amber-400 px-1.5 text-[11px] font-bold text-forest-deep">
                    {unreadNotifCount}
                  </span>
                ) : null}
              </button>
              <PoweredByCredit tone="dark" className="px-3 py-1 text-[10px]" />
            </>
          }
          railFooter={
            <button
              type="button"
              onClick={() => setNotificationsOpen(true)}
              aria-label={`Notifications (${unreadNotifCount} new)`}
              title="Notifications"
              className="relative flex min-h-10 w-full items-center justify-center rounded-lg text-emerald-100/90 hover:bg-white/10 hover:text-white"
            >
              <Bell className="h-[18px] w-[18px]" aria-hidden />
              {unreadNotifCount > 0 ? (
                <span className="absolute top-1.5 right-2.5 h-2 w-2 rounded-full bg-amber-400" aria-hidden />
              ) : null}
            </button>
          }
        >
          <div className="space-y-3 p-3 text-sm text-emerald-100">
            <p>
              You are looking at the workspace as a <strong className="text-white">{viewRole}</strong>.
            </p>
            <button
              type="button"
              onClick={() => {
                setViewRole("admin");
                selectNav("overview");
              }}
              className="min-h-10 w-full rounded-lg bg-white px-3 font-semibold text-forest hover:bg-emerald-50"
            >
              Back to Admin
            </button>
          </div>
        </DashboardSidebar>

        {/* Main Content Area */}
        <div className="flex min-w-0 flex-1 flex-col">
          <DashboardTopBar
            period={billingPeriod}
            periods={workspace.availablePeriods}
            onPeriod={handlePeriodChange}
            session={session}
            viewRole={viewRole}
            onViewRole={setViewRole}
            syncState={syncState}
            isOnline={isOnline}
            lastSyncedAt={lastSyncedAt}
            pendingOffline={offlineQueue.length}
            onSync={() => void handleManualSync()}
            pendingMpesa={pendingMpesaCount}
            onAddPlot={() => {
              setEditingPlot(null);
              setPlotModalOpen(true);
            }}
            onAddTenant={() => {
              setEditingTenant(null);
              setTenantModalVacant(false);
              setTenantModalOpen(true);
            }}
            onAddVacantUnit={() => {
              setEditingTenant(null);
              setTenantModalVacant(true);
              setTenantModalOpen(true);
            }}
            onPasteMpesa={() => selectNav("payments")}
            onRecordPayment={openRecordPayment}
          />

          {/* Main Workspace Container */}
          <main className="mx-auto w-full max-w-[110rem] flex-1 space-y-5 px-4 py-5 sm:px-6">
            {offlineQueue.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
                <div className="flex items-center gap-2.5">
                  <CloudOff className="h-4 w-4 shrink-0 text-amber-700" />
                  <p>
                    <strong>{offlineQueue.length}</strong> rent payment
                    {offlineQueue.length === 1 ? "" : "s"} queued locally while
                    offline.
                  </p>
                </div>
                {isOnline && (
                  <button
                    type="button"
                    onClick={() => void handleManualSync()}
                    className="rounded-lg bg-amber-700 px-3 py-1.5 font-bold text-white transition hover:bg-amber-800"
                  >
                    Sync Now
                  </button>
                )}
              </div>
            )}

            {/* ==================== ROLE VIEW: CARETAKER ==================== */}
            {viewRole === "caretaker" && (
              <CaretakerPortalView
                workspace={workspace}
                billingPeriod={billingPeriod}
                onRefresh={async () => {
                  await fetchWorkspace(billingPeriod);
                }}
                onOpenAgreement={(agr) => setPrintAgreementTargetId(agr.id)}
                onMessageTenant={(t) =>
                  setMessagingTarget({
                    tenant: t,
                    mode: t.balanceForPeriod <= 0 ? "thank_you" : "reminder",
                  })
                }
                onToast={pushToast}
              />
            )}

            {/* ==================== ROLE VIEW: LANDLORD ==================== */}
            {viewRole === "landlord" && (
              <LandlordPortalView
                workspace={workspace}
                billingPeriod={billingPeriod}
                onOpenAgreement={(agr) => setPrintAgreementTargetId(agr.id)}
                onOpenReceipt={(payment) => setReceiptPayment(payment)}
                onRefresh={async () => {
                  await fetchWorkspace(billingPeriod);
                }}
                onToast={pushToast}
              />
            )}

            {/* ==================== ROLE VIEW: TENANT ==================== */}
            {viewRole === "tenant" && (
              <TenantPortalView
                workspace={workspace}
                billingPeriod={billingPeriod}
                onOpenReceipt={(payment) => setReceiptPayment(payment)}
                onOpenAgreement={(agr) => setPrintAgreementTargetId(agr.id)}
                onRefresh={async () => {
                  await fetchWorkspace(billingPeriod);
                }}
                onToast={pushToast}
              />
            )}

            {/* ==================== ROLE VIEW: ADMIN ==================== */}
            {viewRole === "admin" && (
              <>
                <TrialStatusBanner variant="compact" className="mb-3" />
                {session.sharedCode && <SharedCodeBanner ownerView />}

                {/* Temporary password prompt (set by the CEO in Office Team) */}
                {workspace.staffMustChangePassword && (
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3">
                    <div className="flex items-start gap-2">
                      <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                      <div>
                        <p className="text-[12px] font-extrabold text-amber-950">
                          Set a private password
                        </p>
                        <p className="text-[11px] leading-relaxed text-amber-800">
                          You are still using the temporary password the agency owner issued.
                          Replace it so only you know your login.
                        </p>
                      </div>
                    </div>
                    <a
                      href="/settings/account"
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-amber-900 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-amber-800"
                    >
                      <KeyRound className="h-3 w-3" />
                      Change password
                    </a>
                  </div>
                )}

                {/* ---------- TAB 1: OVERVIEW & LEDGER ---------- */}
                {activeTab === "overview" && (
                  <>
                    <KpiStrip
                      kpis={kpis}
                      period={billingPeriod}
                      currency={workspace.agency.currency}
                      commissionEarned={selectedPlots.reduce((sum, plot) => sum + plot.commissionAmount, 0)}
                      deposits={depositsByPlot}
                      onShowPayments={() => selectNav("payments")}
                      onShowArrears={() => showLedger("arrears")}
                      onShowVacant={() => showLedger("vacant")}
                    />
                    <div ref={ledgerRef} className="scroll-mt-14">
                      <LedgerBoard
                        plots={workspace.plots}
                        selectedPlotId={selectedPlotId}
                        onSelectPlot={setSelectedPlotId}
                        units={ledgerUnits}
                        rows={filteredTenants}
                        filter={statusFilter}
                        onFilter={setStatusFilter}
                        search={searchQuery}
                        onSearch={setSearchQuery}
                        period={formatPeriodLabel(billingPeriod)}
                        currency={workspace.agency.currency}
                        latestPayment={latestPayment}
                        onOpenUnit={setDrawerTenantId}
                        onRecordPayment={openQuickPaymentForTenant}
                        onReceipt={setReceiptPayment}
                      />
                    </div>
                  </>
                )}

                {/* ---------- TAB 2: PLOTS & LANDLORDS ---------- */}
                {activeTab === "plots" && (
                  <div className="space-y-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-xl font-extrabold tracking-tight text-slate-900">
                          Plots and landlords
                        </h2>
                        <p className="text-xs text-slate-500">
                          Monitor occupancy, commission, caretakers, and
                          print stamped statements for{" "}
                          <strong>{formatPeriodLabel(billingPeriod)}</strong>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPlot(null);
                          setPlotModalOpen(true);
                        }}
                        className="inline-flex items-center gap-2 rounded-xl bg-forest px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-collected"
                      >
                        <Plus className="h-4 w-4" />
                        Add Rental Plot
                      </button>
                    </div>

                    {/* Multi-Plot Landlord Portfolio Rollup & Filter (Supports Unlimited Landlords) */}
                    {workspace.landlordsSummary.length > 0 && (
                      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 className="text-sm font-bold text-slate-900">
                              Landlords Portfolio Rollup (
                              {workspace.landlordsSummary.length} Landlord
                              {workspace.landlordsSummary.length === 1
                                ? ""
                                : "s"}
                              )
                            </h3>
                            <p className="text-xs text-slate-500">
                              Combined multi-plot collections, commission & net
                              payout per landlord — click a landlord to filter
                              their plots
                            </p>
                          </div>
                          {selectedLandlordFilter !== "all" && (
                            <button
                              type="button"
                              onClick={() => setSelectedLandlordFilter("all")}
                              className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-600 hover:bg-slate-50"
                            >
                              Show All Landlords
                            </button>
                          )}
                        </div>

                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                          {workspace.landlordsSummary.map((l) => {
                            const active =
                              selectedLandlordFilter === l.landlordName;
                            return (
                              <button
                                key={l.landlordName}
                                type="button"
                                onClick={() =>
                                  setSelectedLandlordFilter(
                                    active ? "all" : l.landlordName
                                  )
                                }
                                className={`rounded-xl border p-3.5 text-left transition ${
                                  active
                                    ? "border-forest bg-forest text-white shadow-xs"
                                    : "border-slate-200 bg-slate-50/70 text-slate-800 hover:border-emerald-300 hover:bg-emerald-50/40"
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="truncate text-xs font-extrabold">
                                    {l.landlordName}
                                  </span>
                                  <span
                                    className={`font-numeric rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                      active
                                        ? "bg-white/20 text-white"
                                        : "bg-emerald-100 text-emerald-900"
                                    }`}
                                  >
                                    {l.plotCount} plot
                                    {l.plotCount === 1 ? "" : "s"} ·{" "}
                                    {l.collectionRate}%
                                  </span>
                                </div>
                                <p
                                  className={`mt-1 truncate text-[11px] ${
                                    active
                                      ? "text-emerald-100"
                                      : "text-slate-500"
                                  }`}
                                >
                                  {l.plotNames.map((name) => formatPlotName(name)).join(" · ")}
                                </p>
                                <div className="mt-2.5 flex items-center justify-between text-[11px]">
                                  <span
                                    className={
                                      active
                                        ? "text-emerald-200"
                                        : "text-slate-500"
                                    }
                                  >
                                    Collected:{" "}
                                    <strong className="font-numeric">
                                      {formatKES(l.collectedRent)}
                                    </strong>
                                  </span>
                                  <span
                                    className={`font-numeric font-extrabold ${
                                      active
                                        ? "text-amber-300"
                                        : "text-emerald-800"
                                    }`}
                                  >
                                    {l.commissionReceivable > 0 && l.netLandlordPayable === 0
                                      ? `Owes: ${formatKESDecimal(l.commissionReceivable)}`
                                      : `Net: ${formatKESDecimal(l.netLandlordPayable)}`}
                                  </span>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
                      {workspace.plots
                        .filter(
                          (p) =>
                            selectedLandlordFilter === "all" ||
                            p.landlordName === selectedLandlordFilter
                        )
                        .map((plot) => {
                        const periodRemittance = workspace.remittances.find(
                          (r) =>
                            r.plotId === plot.id &&
                            r.billingPeriod === billingPeriod
                        );
                        return (
                          <div
                            key={plot.id}
                            className="flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs transition hover:border-emerald-300"
                          >
                            <div>
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-numeric rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-900">
                                      {plot.code || "PLOT"}
                                    </span>
                                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                                      <Percent className="h-3 w-3" />
                                      {commissionLabel(plot.terms)} fee
                                    </span>
                                    {periodRemittance && (
                                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2 py-0.5 text-[10px] font-bold text-white uppercase">
                                        <Stamp className="h-2.5 w-2.5" />
                                        {plot.terms.collectionMode === "direct_to_landlord" ? "Commission paid" : "Remitted"}
                                      </span>
                                    )}
                                    <ManagedByBadge value={plot.managedBy} />
                                  </div>
                                  <h3 className="mt-2 text-lg font-extrabold text-slate-900">
                                    {formatPlotName(plot.name)}
                                  </h3>
                                </div>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingPlot(plot);
                                      setPlotModalOpen(true);
                                    }}
                                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                                    aria-label={`Edit ${plot.name}`}
                                  >
                                    <Pencil className="h-4 w-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeletePlot(plot)}
                                    className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                                    aria-label={`Delete ${plot.name}`}
                                  >
                                    <Trash2 className="h-4 w-4" />
                                  </button>
                                </div>
                              </div>

                              <div className="mt-3 space-y-1 text-xs text-slate-500">
                                <p className="flex items-center gap-1.5 font-medium text-slate-700">
                                  <Users className="h-3.5 w-3.5 text-emerald-700" />
                                  Landlord: <strong>{plot.landlordName}</strong>
                                </p>
                                {plot.caretakerName ? (
                                  <p className="flex items-center gap-1.5 font-medium text-slate-600">
                                    <Wrench className="h-3.5 w-3.5 text-amber-600" />
                                    Plot Caretaker: {plot.caretakerName}
                                    {plot.caretakerPhone
                                      ? ` (${plot.caretakerPhone})`
                                      : ""}
                                  </p>
                                ) : (
                                  <p className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
                                    <ShieldCheck className="h-3.5 w-3.5 text-slate-400" />
                                    Direct Agency Management (No Caretaker)
                                  </p>
                                )}
                                {plot.location && (
                                  <p className="flex items-center gap-1.5">
                                    <MapPin className="h-3.5 w-3.5 text-slate-400" />
                                    {plot.location}
                                  </p>
                                )}
                                <p>
                                  {collectionModeLabel(plot.terms.collectionMode)}. Rent due on the{" "}
                                  {ordinal(plot.terms.rentDueDay)}, settled {settlementLabel(plot.terms)}.
                                </p>
                              </div>

                              <div className="mt-4 grid grid-cols-2 gap-2.5 rounded-xl bg-slate-50 p-3 text-xs">
                                <div>
                                  <p className="text-[10px] font-semibold text-slate-500 uppercase">
                                    Expected
                                  </p>
                                  <p className="font-numeric mt-0.5 font-bold text-slate-900">
                                    {formatKES(plot.expectedRent)}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[10px] font-semibold text-slate-500 uppercase">
                                    Collected
                                  </p>
                                  <p className="font-numeric mt-0.5 font-bold text-emerald-700">
                                    {formatKES(plot.collectedRent)}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[10px] font-semibold text-slate-500 uppercase">
                                    {commissionLabel(plot.terms)} commission
                                  </p>
                                  <p className="font-numeric mt-0.5 font-bold text-amber-800">
                                    {formatKESDecimal(plot.commissionAmount)}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[10px] font-semibold text-slate-500 uppercase">
                                    {plot.terms.collectionMode === "direct_to_landlord"
                                      ? "Due from landlord"
                                      : "Net to landlord"}
                                  </p>
                                  <p className="font-numeric mt-0.5 font-bold text-slate-900">
                                    {formatKESDecimal(
                                      plot.terms.collectionMode === "direct_to_landlord"
                                        ? plot.commissionReceivable
                                        : plot.netLandlordPayable
                                    )}
                                  </p>
                                </div>
                              </div>
                            </div>

                            <WaterPaybillSummary
                              plot={{
                                id: plot.id,
                                name: plot.name,
                                waterPaybillBusinessNo: plot.waterPaybillBusinessNo,
                                waterPaybillAccountNo: plot.waterPaybillAccountNo,
                              }}
                              agencyPaybillNumber={workspace.agency.paybillNumber}
                              onEdit={setPaybillPlot}
                              readOnly={viewRole !== "admin"}
                            />

                            <div className="mt-4 flex items-center gap-2 border-t border-slate-100 pt-4">
                              <button
                                type="button"
                                onClick={() => {
                                  setPayoutPlotId(plot.id);
                                  setActiveTab("payouts");
                                }}
                                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white transition hover:bg-slate-800"
                              >
                                <Printer className="h-3.5 w-3.5" />
                                Payout statement
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedPlotId(plot.id);
                                  setActiveTab("overview");
                                }}
                                className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                              >
                                Ledger
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Stamped Landlord Remittance Records Ledger */}
                    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
                      <div className="border-b border-slate-200 px-5 py-4">
                        <h3 className="text-base font-bold text-slate-900">
                          Stamped Landlord Remittances & Payouts (
                          {workspace.remittances.length})
                        </h3>
                      </div>

                      {workspace.remittances.length === 0 ? (
                        <p className="p-8 text-center text-xs text-slate-400">
                          No stamped landlord remittance records logged yet.
                        </p>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {workspace.remittances.map((rem: RemittanceItem) => (
                            <div
                              key={rem.id}
                              className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center"
                            >
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="rounded-md bg-emerald-100 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-900">
                                    {formatPlotName(rem.plotName)}
                                  </span>
                                  <span className="text-xs font-bold text-slate-900">
                                    {rem.landlordName}
                                  </span>
                                  <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                                    {formatPeriodLabel(rem.billingPeriod)}
                                  </span>
                                  {rem.referenceCode && (
                                    <span className="font-numeric rounded bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                                      Ref: {rem.referenceCode}
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-slate-600">
                                  Gross:{" "}
                                  <strong className="font-numeric">
                                    {formatKES(rem.grossCollected)}
                                  </strong>{" "}
                                  · {rem.commissionRate > 0 ? `${rem.commissionRate}% fee` : "Fee"}:{" "}
                                  <strong className="font-numeric text-amber-800">
                                    {formatKESDecimal(rem.commissionAmount)}
                                  </strong>{" "}
                                  {rem.netRemitted > 0 ? (
                                    <>
                                      · Net sent:{" "}
                                      <strong className="font-numeric text-emerald-800">
                                        {formatKESDecimal(rem.netRemitted)}
                                      </strong>{" "}
                                    </>
                                  ) : (
                                    "received from landlord "
                                  )}
                                  on{" "}
                                  <strong>
                                    {formatShortDate(rem.remittanceDate)}
                                  </strong>
                                </p>
                              </div>

                              <div className="flex items-center gap-3 self-end sm:self-center">
                                <OfficialStamp
                                  config={workspace.agency}
                                  overrideFooter={
                                    rem.stampLabel ||
                                    "COLLECTED & REMITTED TO LANDLORD"
                                  }
                                  dateText={formatShortDate(rem.remittanceDate)}
                                  compact
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleDeleteRemittance(rem.id)
                                  }
                                  className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"
                                  aria-label="Delete remittance"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                )}

                {/* ---------- TAB 3: M-PESA PAYMENTS + STRICT DEDUP PASTER ---------- */}
                {activeTab === "payments" && (
                  <div className="space-y-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-xl font-extrabold tracking-tight text-slate-900">
                          M-Pesa Payments, SMS Pasting & Stamped Receipts
                        </h2>
                        <p className="text-xs text-slate-500">
                          Totaling{" "}
                          <strong className="font-numeric text-emerald-800">
                            {formatKES(
                              filteredPayments.reduce((s, p) => s + p.amount, 0)
                            )}
                          </strong>{" "}
                          across {filteredPayments.length} verified receipts
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setPaymentTargetTenantId(undefined);
                          setPaymentModalOpen(true);
                        }}
                        className="inline-flex items-center gap-2 rounded-xl bg-forest px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-collected"
                      >
                        <Plus className="h-4 w-4" />
                        Manual Payment Entry
                      </button>
                    </div>

                    {canManageLedger && (
                      <DuplicatePaymentsCheck
                        refreshKey={workspace.payments.map((p) => p.id).join()}
                        onChanged={handleLedgerChanged}
                      />
                    )}

                    {/* Strict Deduplicated M-Pesa Paste & Caretaker Approval Queue */}
                    <MpesaPasteCard
                      role="admin"
                      tenants={workspace.tenants}
                      submissions={workspace.mpesaSubmissions}
                      billingPeriod={billingPeriod}
                      currency={workspace.agency.currency}
                      onRefresh={async () => {
                        await fetchWorkspace(billingPeriod);
                      }}
                      onDirectPosted={async (paymentId) => {
                        const refreshed = await fetchWorkspace(billingPeriod);
                        const match = refreshed?.payments.find(
                          (p) => p.id === paymentId
                        );
                        if (match) setReceiptPayment(match);
                      }}
                      onToast={pushToast}
                    />

                    {/* Payments Table */}
                    <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="relative">
                            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                            <input
                              type="search"
                              value={paymentSearch}
                              onChange={(e) => setPaymentSearch(e.target.value)}
                              placeholder="Search M-Pesa code, tenant, unit…"
                              className="w-64 rounded-xl border border-slate-200 bg-slate-50 py-2 pr-3 pl-9 text-xs font-medium text-slate-800 focus:border-emerald-600 focus:bg-white focus:outline-none"
                            />
                          </div>
                          <select
                            value={selectedPlotId}
                            onChange={(e) => setSelectedPlotId(e.target.value)}
                            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700"
                          >
                            <option value="all">All Plots</option>
                            {workspace.plots.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-semibold">
                          <button
                            type="button"
                            onClick={() => setPaymentPeriodScope("selected")}
                            className={`rounded-lg px-3 py-1.5 transition ${
                              paymentPeriodScope === "selected"
                                ? "bg-white text-slate-900 shadow-xs"
                                : "text-slate-500"
                            }`}
                          >
                            {formatPeriodLabel(billingPeriod)}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPaymentPeriodScope("all")}
                            className={`rounded-lg px-3 py-1.5 transition ${
                              paymentPeriodScope === "all"
                                ? "bg-white text-slate-900 shadow-xs"
                                : "text-slate-500"
                            }`}
                          >
                            All Months
                          </button>
                        </div>
                      </div>

                      <PaymentCards
                        payments={filteredPayments}
                        onReceipt={setReceiptPayment}
                        onSplit={canManageLedger ? (payment) => openEditPayment(payment) : undefined}
                        onVoid={canManageLedger ? setVoidTarget : undefined}
                      />
                      <div className="hidden overflow-x-auto md:block">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                            <tr>
                              <th className="px-5 py-3">Date & Period</th>
                              <th className="px-4 py-3">M-Pesa Code</th>
                              <th className="px-4 py-3">Tenant & Unit</th>
                              <th className="px-4 py-3">Plot</th>
                              <th className="px-4 py-3">Bank Check</th>
                              <th className="px-4 py-3 text-right">Amount</th>
                              <th className="px-5 py-3 text-right">
                                Receipt / Action
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {filteredPayments.length === 0 ? (
                              <tr>
                                <td
                                  colSpan={7}
                                  className="px-6 py-12 text-center text-slate-400"
                                >
                                  No payments recorded for this filter.
                                </td>
                              </tr>
                            ) : (
                              filteredPayments.map((pay) => (
                                <tr
                                  key={pay.id}
                                  className="hover:bg-slate-50/70"
                                >
                                  <td className="px-5 py-3">
                                    <p className="font-semibold text-slate-900">
                                      {formatShortDate(pay.paymentDate)}
                                    </p>
                                    <p className="text-[11px] text-slate-500">
                                      {chargeLabel(pay)} ·{" "}
                                      {formatPeriodLabel(pay.billingPeriod)}
                                    </p>
                                  </td>
                                  <td className="px-4 py-3">
                                    {pay.mpesaCode ? (
                                      <span className="font-numeric rounded-md bg-emerald-50 px-2.5 py-1 font-bold text-emerald-900 ring-1 ring-emerald-200/70">
                                        {pay.mpesaCode}
                                      </span>
                                    ) : (
                                      <span className="text-slate-400">
                                        No ref
                                      </span>
                                    )}
                                    {pay.splitGroupId && (
                                      <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                                        Split
                                      </span>
                                    )}
                                    {(pay.createdByName || pay.approvedByName) && (
                                      <p className="mt-1 max-w-[13rem] text-[9.5px] leading-tight text-slate-400">
                                        {pay.createdByName
                                          ? `Created by ${pay.createdByName}`
                                          : ""}
                                        {pay.createdByName && pay.approvedByName
                                          ? " · "
                                          : ""}
                                        {pay.approvedByName
                                          ? `Approved by ${pay.approvedByName}`
                                          : ""}
                                      </p>
                                    )}
                                  </td>
                                  <td className="px-4 py-3">
                                    <p className="font-semibold text-slate-900">
                                      {pay.tenantName}
                                    </p>
                                    <p className="font-numeric text-[11px] text-slate-500">
                                      Unit {pay.unitNumber}
                                    </p>
                                  </td>
                                  <td className="px-4 py-3 font-medium text-slate-700">
                                    {formatPlotName(pay.plotName)}
                                  </td>
                                  <td className="px-4 py-3">
                                    {pay.bankVerified ? (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900">
                                        <CheckCircle2 className="h-3 w-3" />
                                        Bank Match
                                      </span>
                                    ) : (
                                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                                        {pay.paymentMethod}
                                      </span>
                                    )}
                                  </td>
                                  <td className="font-numeric px-4 whitespace-nowrap py-3 text-right text-sm font-bold text-emerald-700">
                                    {formatKES(pay.amount)}
                                  </td>
                                  <td className="px-5 py-3 text-right">
                                    <div className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => setReceiptPayment(pay)}
                                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-[11px] font-bold text-emerald-900 ring-1 ring-emerald-200 transition hover:bg-emerald-100"
                                      >
                                        <Receipt className="h-3.5 w-3.5" />
                                        A4 Receipt
                                      </button>
                                      <a
                                        href={thermalReceiptHref(pay.id)}
                                        target="_blank"
                                        rel="noopener"
                                        className="inline-flex items-center gap-1 rounded-lg border border-hairline-strong px-2.5 py-1.5 text-[11px] font-bold whitespace-nowrap text-forest hover:bg-group"
                                      >
                                        <Printer className="h-3.5 w-3.5" />
                                        80mm Thermal Receipt
                                      </a>
                                      {canManageLedger && (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => openEditPayment(pay)}
                                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-bold text-slate-700 whitespace-nowrap transition hover:bg-slate-100"
                                          >
                                            <Pencil className="h-3.5 w-3.5" />
                                            Edit / Split
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setVoidTarget(pay)}
                                            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-red-50 hover:text-red-600"
                                            title="Void / delete duplicate payment"
                                            aria-label={`Void payment ${pay.mpesaCode || formatKES(pay.amount)}`}
                                          >
                                            <Trash2 className="h-4 w-4" />
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    <VoidedPaymentsList payments={workspace.voidedPayments ?? []} />
                  </div>
                )}

                {/* ---------- TAB 4: TENANTS & CONTACTS ---------- */}
                {activeTab === "tenants" && (
                  <div className="space-y-6">
                    {canManageLedger && (
                      <DuplicateUnitsBanner groups={duplicateUnits} onClean={setCleanupUnit} />
                    )}
                    <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-5">
                        <div>
                          <h2 className="text-base font-bold text-slate-900">
                            Tenants & Contacts ({workspace.tenants.length} —
                            Natural Room Order)
                          </h2>
                          <p className="text-xs text-slate-500">
                            Direct tenant phone numbers, reminders, Thank You
                            notes & unit assignments
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {canManageLedger && unnotifiedTenants.length > 0 && (
                            <button
                              type="button"
                              disabled={bulkSending}
                              onClick={() => void handleSendUnnotifiedLinks()}
                              className="inline-flex items-center gap-2 rounded-xl border border-emerald-700 bg-white px-4 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-50 disabled:opacity-50"
                            >
                              <Send className="h-4 w-4" />
                              {bulkSending
                                ? "Sending…"
                                : `Send Links to All Unnotified Active Tenants (${unnotifiedTenants.length})`}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingTenant(null);
                              setTenantModalOpen(true);
                            }}
                            className="inline-flex items-center gap-2 rounded-xl bg-forest px-4 py-2 text-xs font-bold text-white hover:bg-collected"
                          >
                            <Plus className="h-4 w-4" />
                            Add Tenant
                          </button>
                        </div>
                      </div>

                      <ul className="divide-y divide-hairline md:hidden">
                        {workspace.tenants.map((t) => (
                          <li key={t.id} className="flex items-center gap-2 pr-3">
                            <button
                              type="button"
                              onClick={() => setDrawerTenantId(t.id)}
                              className="flex min-h-16 min-w-0 flex-1 items-center gap-3 px-4 py-2.5 text-left"
                            >
                              <span className="num w-11 shrink-0 font-bold text-forest">{t.unitNumber}</span>
                              <span className="min-w-0">
                                <span className="block font-semibold text-slate-900">{t.fullName}</span>
                                <span className="block text-sm text-slate-600">
                                  {formatPlotName(t.plotName)}
                                  {t.status === "active" ? "" : `, ${t.status}`}
                                </span>
                              </span>
                            </button>
                            {t.phone && (
                              <a
                                href={`tel:${t.phone.replace(/\s+/g, "")}`}
                                aria-label={`Call ${t.fullName}`}
                                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-hairline-strong text-forest"
                              >
                                <Phone className="h-4 w-4" />
                              </a>
                            )}
                          </li>
                        ))}
                      </ul>
                      <div className="hidden overflow-x-auto md:block">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                            <tr>
                              <th className="px-5 py-3">Unit</th>
                              <th className="px-4 py-3">Full Name</th>
                              <th className="px-4 py-3">Plot</th>
                              <th className="px-4 py-3">Phone / Contact</th>
                              <th className="px-4 py-3 text-right">
                                Monthly Rent
                              </th>
                              <th className="px-4 py-3">Status</th>
                              <th className="px-5 py-3 text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {workspace.tenants.map((t) => {
                              const msgCount = workspace.messages.filter(
                                (m) => m.tenantId === t.id
                              ).length;
                              return (
                                <tr key={t.id} className="hover:bg-slate-50/70">
                                  <td className="font-numeric px-5 py-3 font-bold text-slate-900">
                                    {t.unitNumber}
                                  </td>
                                  <td className="px-4 py-3 font-semibold text-slate-900">
                                    {t.fullName}
                                  </td>
                                  <td className="px-4 py-3 text-slate-600">
                                    {formatPlotName(t.plotName)}
                                  </td>
                                  <td className="px-4 py-3">
                                    {t.phone ? (
                                      <a
                                        href={`tel:${t.phone.replace(
                                          /\s+/g,
                                          ""
                                        )}`}
                                        className="font-numeric inline-flex items-center gap-1.5 font-semibold text-slate-800 hover:text-emerald-700"
                                      >
                                        <Phone className="h-3.5 w-3.5 text-emerald-600" />
                                        {t.phone}
                                      </a>
                                    ) : (
                                      <span className="text-slate-400">—</span>
                                    )}
                                    {canManageLedger &&
                                      (t.status === "active" || t.status === "notice") && (
                                        <div className="mt-1.5 flex items-center gap-1.5">
                                          <PortalDeliveryBadge
                                            status={t.portalLinkStatus ?? ""}
                                            title={t.portalLinkError}
                                          />
                                          <button
                                            type="button"
                                            disabled={sendingLinkId === t.id}
                                            onClick={() => void handleResendPortalLink(t)}
                                            className="text-[11px] font-bold whitespace-nowrap text-emerald-800 underline-offset-2 hover:underline disabled:opacity-50"
                                          >
                                            {sendingLinkId === t.id
                                              ? "Sending…"
                                              : t.portalLinkStatus === "sent"
                                                ? "Resend Link"
                                                : "Send Link"}
                                          </button>
                                        </div>
                                      )}
                                  </td>
                                  <td className="font-numeric px-4 py-3 text-right font-bold text-slate-900">
                                    {formatKES(t.monthlyRent)}
                                  </td>
                                  <td className="px-4 py-3">
                                    <span
                                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold capitalize ${
                                        t.status === "active"
                                          ? "bg-emerald-50 text-emerald-700"
                                          : t.status === "notice"
                                          ? "bg-amber-50 text-amber-800"
                                          : "bg-slate-100 text-slate-600"
                                      }`}
                                    >
                                      {t.status}
                                    </span>
                                  </td>
                                  <td className="px-5 py-3 text-right">
                                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                                      <WaterBillButton
                                        tenant={{
                                          id: t.id,
                                          fullName: t.fullName,
                                          unitNumber: t.unitNumber,
                                          plotId: t.plotId,
                                          plotName: t.plotName,
                                          phone: t.phone,
                                          status: t.status,
                                          currentWaterBill: t.currentWaterBill,
                                          waterArrears: t.waterArrears,
                                          waterAccountNo: t.waterAccountNo,
                                          plotWaterPaybillBusinessNo:
                                            t.plotWaterPaybillBusinessNo,
                                          plotWaterPaybillAccountNo:
                                            t.plotWaterPaybillAccountNo,
                                        }}
                                        onOpen={setWaterTarget}
                                      />
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setMessagingTarget({
                                            tenant: t,
                                            mode:
                                              t.balanceForPeriod <= 0
                                                ? "thank_you"
                                                : "reminder",
                                          })
                                        }
                                        className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                                      >
                                        <MessageSquare className="h-3.5 w-3.5" />
                                        Message
                                        {msgCount > 0 && (
                                          <span className="font-numeric rounded-full bg-amber-200 px-1.5 text-[10px]">
                                            {msgCount}
                                          </span>
                                        )}
                                      </button>
                                      {canManageLedger && (t.status === "active" || t.status === "notice") && (
                                        <button
                                          type="button"
                                          onClick={() => startMoveOut(t)}
                                          className="inline-flex items-center gap-1 rounded-lg border border-hairline-strong px-2.5 py-1.5 text-[11px] font-bold whitespace-nowrap text-slate-700 hover:bg-group"
                                        >
                                          <DoorOpen className="h-3.5 w-3.5" />
                                          Initiate Move-Out / Vacate
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => void handleTenantAppLink(t)}
                                        title="Copy / send this tenant's personal app link"
                                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-bold text-emerald-800 hover:bg-emerald-100"
                                      >
                                        <Link2 className="h-3.5 w-3.5" />
                                        App Link
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingTenant(t);
                                          setTenantModalOpen(true);
                                        }}
                                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                                      >
                                        <Pencil className="h-3.5 w-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleDeleteTenant(t)
                                        }
                                        className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}

                {/* ---------- TAB 5: TENANCY AGREEMENTS WORKFLOW ---------- */}
                {activeTab === "agreements" && (
                  <div className="space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-xl font-extrabold tracking-tight text-slate-900">
                          Tenancy Agreements Workflow (
                          {filteredAgreements.length})
                        </h2>
                        <p className="text-xs text-slate-500">
                          Caretaker Approval → Agent Official Stamp → Landlord
                          Approved Stamp → Tenant Online / Offline Sign · Full
                          version storage
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAgreement(null);
                          setAgreementModalOpen(true);
                        }}
                        className="inline-flex items-center gap-2 rounded-xl bg-forest px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-collected"
                      >
                        <Plus className="h-4 w-4" />
                        New Tenancy Agreement
                      </button>
                    </div>

                    <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="relative">
                            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                            <input
                              type="search"
                              value={agreementSearch}
                              onChange={(e) =>
                                setAgreementSearch(e.target.value)
                              }
                              placeholder="Search tenant, unit, plot, stage…"
                              className="w-64 rounded-xl border border-slate-200 bg-slate-50 py-2 pr-3 pl-9 text-xs font-medium text-slate-800 focus:border-emerald-600 focus:bg-white focus:outline-none"
                            />
                          </div>
                          <select
                            value={selectedPlotId}
                            onChange={(e) => setSelectedPlotId(e.target.value)}
                            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700"
                          >
                            <option value="all">All Plots</option>
                            {workspace.plots.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-bold">
                          {(
                            [
                              { id: "all", label: "All" },
                              { id: "active", label: "Active" },
                              { id: "expired", label: "Expired" },
                              { id: "terminated", label: "Terminated" },
                            ] as const
                          ).map((st) => (
                            <button
                              key={st.id}
                              type="button"
                              onClick={() => setAgreementStatusFilter(st.id)}
                              className={`rounded-lg px-3 py-1.5 transition ${
                                agreementStatusFilter === st.id
                                  ? "bg-white text-slate-900 shadow-xs"
                                  : "text-slate-500 hover:text-slate-800"
                              }`}
                            >
                              {st.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="divide-y divide-slate-100">
                        {filteredAgreements.length === 0 ? (
                          <p className="p-10 text-center text-xs text-slate-400">
                            No tenancy agreements match the current filter.
                          </p>
                        ) : (
                          filteredAgreements.map((agr) => {
                            const locked = Boolean(
                              agr.isLocked || agr.workflowStage === "executed"
                            );
                            return (
                              <div
                                key={agr.id}
                                className="flex flex-col justify-between gap-4 p-4 transition hover:bg-slate-50/70 sm:flex-row sm:items-center sm:px-5"
                              >
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-numeric rounded-md bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-800">
                                      {agr.unitNumber}
                                    </span>
                                    <span className="text-sm font-bold text-slate-900">
                                      {agr.tenantName}
                                    </span>
                                    <span className="text-xs font-semibold text-emerald-800">
                                      · {formatPlotName(agr.plotName)}
                                    </span>
                                    <span className="font-numeric rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                                      v{agr.version}
                                    </span>
                                    {locked ? (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-900 px-2.5 py-0.5 text-[10px] font-extrabold text-white uppercase">
                                        <Lock className="h-2.5 w-2.5" />
                                        Signed & Locked
                                      </span>
                                    ) : (
                                      <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-bold text-amber-900 uppercase">
                                        {agr.workflowStage.replace("_", " ")}
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-xs text-slate-500">
                                    Start:{" "}
                                    <strong>
                                      {formatShortDate(agr.startDate)}
                                    </strong>{" "}
                                    · Rent:{" "}
                                    <strong className="font-numeric text-slate-800">
                                      {formatKES(agr.monthlyRent)}
                                    </strong>{" "}
                                    (Due {agr.rentDueDay || 10}th{" "}
                                    {agr.rentDueTime || "5:00 PM"}) · Fee:{" "}
                                    <strong className="font-numeric text-slate-800">
                                      {formatKES(agr.agreementFee ?? 1000)}
                                    </strong>{" "}
                                    · Lockout:{" "}
                                    <strong className="font-numeric text-red-700">
                                      {formatKES(agr.lockoutPenalty ?? 1000)}
                                    </strong>
                                  </p>
                                </div>

                                <div className="flex shrink-0 items-center gap-1.5 self-end sm:self-center">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setPrintAgreementTargetId(agr.id)
                                    }
                                    className="inline-flex items-center gap-1.5 rounded-xl bg-forest px-3 py-1.5 text-xs font-bold text-white transition hover:bg-collected"
                                  >
                                    {locked ? (
                                      <Printer className="h-3.5 w-3.5" />
                                    ) : (
                                      <Stamp className="h-3.5 w-3.5" />
                                    )}
                                    {locked
                                      ? "View / Print / Photos"
                                      : "Stamp / Sign / Photos"}
                                  </button>
                                  {!locked ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingAgreement(agr);
                                          setAgreementModalOpen(true);
                                        }}
                                        className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                                        aria-label="Edit draft agreement"
                                      >
                                        <Pencil className="h-4 w-4" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleDeleteAgreement(agr.id)
                                        }
                                        className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                                        aria-label="Delete draft agreement"
                                      >
                                        <Trash2 className="h-4 w-4" />
                                      </button>
                                    </>
                                  ) : (
                                    <span
                                      title="Signed & Locked (Immutable)"
                                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-[10px] font-bold text-emerald-800"
                                    >
                                      <Lock className="h-3 w-3" />
                                      Immutable
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* ---------- TAB 5b: MOVE-IN / MOVE-OUT PHOTO INSPECTIONS ---------- */}
                {activeTab === "inspections" && (
                  <InspectionSection
                    key={photoTenantId}
                    initialTenantId={photoTenantId || undefined}
                    agency={workspace.agency}
                    tenants={workspace.tenants}
                    agreements={workspace.agreements}
                    inspections={workspace.inspections}
                    activeRole="admin"
                    onRefresh={async () => {
                      await fetchWorkspace(billingPeriod);
                    }}
                    onToast={pushToast}
                  />
                )}

                {/* ---------- TAB 6: 30-DAY VACATE NOTICES ---------- */}
                {activeTab === "notices" && (
                  <NoticesSection
                    agency={workspace.agency}
                    tenants={workspace.tenants}
                    notices={workspace.notices}
                    activeRole="admin"
                    onRefresh={async () => {
                      await fetchWorkspace(billingPeriod);
                    }}
                    onToast={pushToast}
                  />
                )}

                {activeTab === "moveouts" && canManageLedger && (
                  <MoveOutPanel
                    key={moveOutTenantId}
                    startTenantId={moveOutTenantId || undefined}
                    tenants={workspace.tenants}
                    staffName={session.actorName}
                    onChanged={() => void fetchWorkspace(billingPeriod)}
                  />
                )}

                {/* ---------- TAB 6b: EVICTION / NOTICE TO VACATE ---------- */}
                {activeTab === "evictions" && (
                  <EvictionNoticesTab
                    tenants={workspace.tenants.map((t) => ({
                      id: t.id,
                      fullName: t.fullName,
                      unitNumber: t.unitNumber,
                      plotId: t.plotId,
                      plotName: t.plotName,
                      phone: t.phone,
                      status: t.status,
                      monthlyRent: t.monthlyRent,
                      arrearsBroughtForward: t.arrearsBroughtForward,
                      balanceForPeriod: t.balanceForPeriod,
                      waterArrears: t.waterArrears,
                    }))}
                    agency={{
                      name: workspace.agency.name,
                      displayName: workspace.agency.displayName,
                      phone: workspace.agency.phone,
                      paybillNumber: workspace.agency.paybillNumber,
                    }}
                    onToast={pushToast}
                    onChanged={async () => {
                      await fetchWorkspace(billingPeriod);
                    }}
                  />
                )}

                {/* ---------- TAB 6c: WATER BILLS & ARREARS ---------- */}
                {activeTab === "water" && (
                  <div className="space-y-5">
                    <FieldWork
                      onChanged={() => {
                        void fetchWorkspace(billingPeriod);
                      }}
                    />
                    <WaterPaybillSettingsStrip
                      plots={workspace.plots.map((plot) => ({
                        id: plot.id,
                        name: plot.name,
                        waterPaybillBusinessNo: plot.waterPaybillBusinessNo,
                        waterPaybillAccountNo: plot.waterPaybillAccountNo,
                      }))}
                      agencyPaybillNumber={workspace.agency.paybillNumber}
                      onToast={pushToast}
                      readOnly={viewRole !== "admin"}
                      onChanged={async () => {
                        await fetchWorkspace(billingPeriod);
                      }}
                    />
                    <BulkWaterRemindersPanel
                      tenants={waterTenants}
                      plots={workspace.plots.map((plot) => ({
                        id: plot.id,
                        name: plot.name,
                        waterPaybillBusinessNo: plot.waterPaybillBusinessNo,
                        waterPaybillAccountNo: plot.waterPaybillAccountNo,
                      }))}
                      agency={{
                        name: workspace.agency.name,
                        displayName: workspace.agency.displayName,
                        phone: workspace.agency.phone,
                        paybillNumber: workspace.agency.paybillNumber,
                      }}
                      onToast={pushToast}
                      onChanged={async () => {
                        await fetchWorkspace(billingPeriod);
                      }}
                    />
                    <WaterLedgerTable
                      tenants={workspace.tenants}
                      payments={workspace.payments}
                      canEdit={canManageLedger}
                      onChanged={async () => {
                        await fetchWorkspace(billingPeriod);
                      }}
                      onPostWaterPayment={(tenantId) =>
                        openQuickPaymentForTenant(tenantId, "water")
                      }
                      onReceipt={(payment) => setReceiptPayment(payment)}
                      onToast={pushToast}
                    />
                  </div>
                )}

                {/* ---------- TAB 7: AUTOMATED RENT REMINDERS ---------- */}
                {activeTab === "reminders" && (
                  <RemindersSection
                    agency={workspace.agency}
                    billingPeriod={billingPeriod}
                    tenants={workspace.tenants}
                    schedule={workspace.reminderSchedule}
                    runs={workspace.reminderRuns}
                    canEditLadder={canManageLedger}
                    onRefresh={async () => {
                      await fetchWorkspace(billingPeriod);
                    }}
                    onToast={pushToast}
                  />
                )}

                {/* ---------- TAB 8: LANDLORD BANK MESSAGES ---------- */}
                {activeTab === "bank" && (
                  <BankMessagesSection
                    agency={workspace.agency}
                    plots={workspace.plots}
                    bankMessages={workspace.bankMessages}
                    billingPeriod={billingPeriod}
                    canDelete
                    onRefresh={async () => {
                      await fetchWorkspace(billingPeriod);
                    }}
                    onToast={pushToast}
                  />
                )}

                {/* ---------- TAB 8b: PROPERTY MANAGEMENT REQUEST LETTER GENERATOR ---------- */}
                {activeTab === "letters" && (
                  <ManagementLetterSection
                    agency={workspace.agency}
                    plots={workspace.plots}
                    letters={workspace.managementLetters}
                    onRefresh={async () => {
                      await fetchWorkspace(billingPeriod);
                    }}
                    onToast={pushToast}
                  />
                )}

                {/* ---------- TAB 8c: ROLE-SCOPED WHATSAPP AI AGENT ---------- */}
                {activeTab === "ai" && (
                  <WhatsAppAiSection
                    workspace={workspace}
                    billingPeriod={billingPeriod}
                    activeRole="admin"
                    onRefresh={async () => {
                      await fetchWorkspace(billingPeriod, undefined, true);
                    }}
                    onToast={pushToast}
                  />
                )}

                {activeTab === "payouts" &&
                  (workspace.staffRole === "field_agent" ? (
                    <p className="rounded-2xl border border-hairline bg-card p-6 text-sm text-slate-600">
                      Payout statements are for office staff.
                    </p>
                  ) : (
                    <PayoutStatements
                      key={`${payoutPlotId}-${billingPeriod}`}
                      plots={workspace.plots}
                      initialPlotId={payoutPlotId}
                      period={billingPeriod}
                      canApprove={workspace.staffRole === "agency_owner"}
                      units={workspace.tenants.map((t) => ({
                        id: t.id,
                        plotId: t.plotId,
                        label: `${t.unitNumber} · ${t.fullName}`,
                      }))}
                      onChanged={() => void fetchWorkspace(billingPeriod, undefined, true)}
                    />
                  ))}

                {/* ---------- TAB 8d: M-PESA RECONCILIATION / NEEDS REVIEW ---------- */}
                {activeTab === "review" && (
                  <ReconciliationSection
                    tenants={workspace.tenants.map((t) => ({
                      id: t.id,
                      fullName: t.fullName,
                      unitNumber: t.unitNumber,
                      plotName: t.plotName,
                    }))}
                    onToast={pushToast}
                    onChanged={async () => {
                      await fetchWorkspace(billingPeriod);
                    }}
                  />
                )}

                {/* ---------- TAB 8d: CEO APPROVAL QUEUE (Maker-Checker) ---------- */}
                {activeTab === "approvals" && workspace && (
                  <ApprovalQueueSection
                    initialApprovals={workspace.pendingApprovals}
                    canApprove={workspace.staffRole === "agency_owner"}
                    staffRoleLabel={workspace.staffRoleLabel}
                    onToast={pushToast}
                    onDecided={async () => {
                      await fetchWorkspace(billingPeriod);
                    }}
                  />
                )}

                {/* ---------- TAB 8e: AUDIT TRAIL ---------- */}
                {activeTab === "audit" && <AuditTrailSection onToast={pushToast} />}

                {/* ---------- TAB 9: BACKUP & RESTORE ---------- */}
                {activeTab === "backup" && (
                  <BackupRestoreSection
                    workspace={workspace}
                    onRestoreComplete={async (msg) => {
                      pushToast("success", msg);
                      await fetchWorkspace(billingPeriod);
                    }}
                  />
                )}

                {/* ---------- TAB 9b: CARETAKER & LANDLORD PORTAL LINKS ---------- */}
                {activeTab === "submissions" && (
                  <CaretakerSubmissionsSection onToast={pushToast} />
                )}

                {/* ---------- TAB 9c: REPAIRS & FUNDI DISPATCH ---------- */}
                {activeTab === "repairs" && (
                  <RepairsAndVendorsSection
                    onToast={pushToast}
                    canOverrideSettlement={workspace.staffRole === "agency_owner"}
                  />
                )}

                {/* ---------- TAB 8f: PHASE 2 — COMMISSIONS, AGREEMENTS, HEALTH ---------- */}
                {activeTab === "phase2" && (
                  <Phase2OpsSection
                    onToast={pushToast}
                    plots={workspace.plots.map((plot) => ({
                      id: plot.id,
                      name: plot.name,
                      code: plot.code,
                    }))}
                    tenants={workspace.tenants.map((tenant) => ({
                      id: tenant.id,
                      fullName: tenant.fullName,
                      unitNumber: tenant.unitNumber,
                      plotName: tenant.plotName,
                    }))}
                  />
                )}

                {/* ---------- TAB 9c: CARETAKER SUBMISSIONS REVIEW ---------- */}
                {activeTab === "portallinks" && (
                  <PortalLinksManager
                    onToast={pushToast}
                    plots={workspace.plots.map((plot) => ({
                      id: plot.id,
                      name: plot.name,
                      code: plot.code,
                    }))}
                  />
                )}

                {/* ---------- TAB 10: SETTINGS, STAMP & SAAS PLAN ---------- */}
                {activeTab === "settings" && (
                  <>
                    <SplitRailsCard
                      canEdit={workspace.staffRole === "agency_owner"}
                      initial={{
                        rentPaybill: workspace.agency.rentPaybill ?? "",
                        rentTill: workspace.agency.rentTill ?? "",
                        rentAccountName: workspace.agency.rentAccountName ?? "",
                        penaltyTill: workspace.agency.penaltyTill ?? "",
                        penaltyPaybill: workspace.agency.penaltyPaybill ?? "",
                        penaltyAccountName: workspace.agency.penaltyAccountName ?? "",
                      }}
                      onSaved={() => void fetchWorkspace(billingPeriod)}
                    />
                    <WorkspaceRepairRoutingCard
                      canEdit={workspace.staffRole === "agency_owner"}
                      onSaved={() => void fetchWorkspace(billingPeriod)}
                    />
                    <SettingsSection
                      agency={workspace.agency}
                      agenciesList={workspace.agenciesList}
                      onSwitchAgency={(id) => void handleSwitchAgency(id)}
                      onOpenNewAgencyModal={() => setSaasModalOpen(true)}
                      onSaveAgency={handleSaveAgencySettings}
                    />
                  </>
                )}
              </>
            )}

            {/* Persistent Multi-Tenant SaaS Attribution Footer */}
            {workspace.agency.showPoweredBy && (
              <footer className="no-print flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-4 pb-2 text-[11px] text-slate-400">
                <span>
                  {workspace.agency.name}
                  {workspace.agency.displayName
                    ? ` · ${workspace.agency.displayName}`
                    : ""}
                </span>
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-500">
                  <Sparkles className="h-3 w-3 text-emerald-700" />
                  Powered by Ambua Nest Realty
                </span>
              </footer>
            )}
          </main>
        </div>

        {viewRole === "admin" && (
          <MobileNav active={activeTab} groups={navSections} onSelect={selectNav} onRecordPayment={openRecordPayment}>
            {(close) => (
              <div className="mt-4 grid grid-cols-2 gap-2 border-t border-hairline pt-4">
                <button
                  type="button"
                  onClick={() => {
                    close();
                    setNotificationsOpen(true);
                  }}
                  className="flex min-h-12 items-center justify-between rounded-lg border border-hairline px-3 text-left text-sm font-semibold text-slate-800"
                >
                  Notifications
                  {unreadNotifCount > 0 ? <span className="num text-xs font-bold">{unreadNotifCount}</span> : null}
                </button>
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="min-h-12 rounded-lg border border-hairline px-3 text-left text-sm font-semibold text-rose-700"
                >
                  Sign out
                </button>
              </div>
            )}
          </MobileNav>
        )}
      </div>

      {/* ==================== MODALS (outside app-shell-root for crisp printing!) ==================== */}
      <RecordPaymentModal
        key={`${paymentTargetTenantId ?? "new"}-${paymentDefaultChargeType}-${paymentModalKey}`}
        open={paymentModalOpen}
        onClose={() => setPaymentModalOpen(false)}
        tenants={workspace.tenants}
        defaultTenantId={paymentTargetTenantId}
        defaultChargeType={paymentDefaultChargeType}
        defaultPeriod={billingPeriod}
        isOnline={isOnline}
        onSubmitOnline={handleRecordPaymentOnline}
        onQueueOffline={handleQueueOfflinePayment}
      />

      {drawerTenant && (
        <UnitDrawer
          key={drawerTenant.id}
          tenant={drawerTenant}
          payments={workspace.payments.filter((p) => p.tenantId === drawerTenant.id)}
          voidedPayments={workspace.voidedPayments.filter((p) => p.tenantId === drawerTenant.id)}
          inspection={workspace.inspections.find((i) => i.tenantId === drawerTenant.id) ?? null}
          agreement={workspace.agreements.find((a) => a.tenantId === drawerTenant.id) ?? null}
          period={billingPeriod}
          canManage={canManageLedger}
          sendingLink={sendingLinkId === drawerTenant.id}
          onClose={closeDrawer}
          onChanged={async () => {
            await fetchWorkspace(billingPeriod);
          }}
          onRecordPayment={() => openQuickPaymentForTenant(drawerTenant.id)}
          onRecordWaterPayment={() =>
            openQuickPaymentForTenant(drawerTenant.id, "water")
          }
          onEdit={() => {
            setEditingTenant(drawerTenant);
            setTenantModalVacant(false);
            setTenantModalOpen(true);
          }}
          onMessage={() =>
            setMessagingTarget({
              tenant: drawerTenant,
              mode: drawerTenant.balanceForPeriod <= 0 ? "thank_you" : "reminder",
            })
          }
          onMoveOut={() => startMoveOut(drawerTenant)}
          onLockout={() => void handleToggleLockout(drawerTenant)}
          onReceipt={setReceiptPayment}
          onSplit={(payment) => openEditPayment(payment)}
          onReassign={(payment) => openEditPayment(payment, "reassign")}
          onVoid={setVoidTarget}
          onOpenAgreement={setPrintAgreementTargetId}
          onShowAgreements={() => {
            setDrawerTenantId("");
            selectNav("agreements");
          }}
          onSendLink={() => void handleResendPortalLink(drawerTenant)}
          onManageLinks={() => {
            setDrawerTenantId("");
            setActiveTab("portallinks");
          }}
        />
      )}

      {notificationsOpen ? (
        <LedgerDialog title="Notifications" onClose={closeNotifications}>
          {unreadNotifCount > 0 ? (
            <button
              type="button"
              onClick={() => void handleMarkNotificationsRead()}
              className="tap-target text-sm font-semibold text-forest underline-offset-2 hover:underline"
            >
              Mark {unreadNotifCount} as read
            </button>
          ) : null}
          {roleNotifications.length === 0 ? (
            <p className="text-sm text-slate-600">Nothing new.</p>
          ) : (
            <ul className="divide-y divide-hairline">
              {roleNotifications.slice(0, 20).map((n) => (
                <li key={n.id} className="py-3 text-sm">
                  <p className={n.isRead ? "text-slate-700" : "font-semibold text-slate-900"}>{n.title}</p>
                  <p className="mt-0.5 text-slate-600">{n.message}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{formatShortDate(n.createdAt)}</p>
                </li>
              ))}
            </ul>
          )}
        </LedgerDialog>
      ) : null}

      <ReceiptModal
        open={Boolean(receiptPayment)}
        onClose={() => setReceiptPayment(null)}
        agency={workspace.agency}
        payment={receiptPayment}
        tenant={receiptTenant}
        allPaymentsForTenantPeriod={receiptTenantPeriodPayments}
        onOpenThankYou={(tenant, payment) => {
          setReceiptPayment(null);
          setMessagingTarget({ tenant, mode: "thank_you", payment });
        }}
      />

      {editPayment && (
        <EditPaymentModal
          key={editPayment.id}
          payment={editPayment}
          payments={workspace.payments}
          tenants={workspace.tenants}
          initialTab={editPaymentTab}
          onClose={() => setEditPayment(null)}
          onSaved={handleLedgerChanged}
        />
      )}
      {voidTarget && (
        <VoidPaymentModal
          key={voidTarget.id}
          payment={voidTarget}
          payments={workspace.payments}
          onClose={() => setVoidTarget(null)}
          onSaved={handleLedgerChanged}
        />
      )}
      {cleanupUnit && (
        <UnitCleanupModal
          key={cleanupUnit.id}
          unit={cleanupUnit}
          tenants={workspace.tenants}
          onClose={() => setCleanupUnit(null)}
          onDone={handleLedgerChanged}
        />
      )}

      <PlotModal
        open={plotModalOpen}
        onClose={() => setPlotModalOpen(false)}
        editingPlot={editingPlot}
        existingLandlords={workspace.landlordsSummary.map((l) => ({
          name: l.landlordName,
          phone: l.landlordPhone,
        }))}
        existingCaretakers={workspace.caretakersSummary.map((c) => ({
          name: c.caretakerName,
          phone: c.caretakerPhone,
        }))}
        agencyDefaults={workspace.agency.terms}
        workspaceRouting={{
          rentCollectionMode: workspace.agency.terms.collectionMode,
          repairSettlementMode: workspace.agency.defaultRepairSettlementMode ?? "landlord_direct",
          autoApproveRepairLimitKes: workspace.agency.autoApproveRepairLimitKes ?? 0,
        }}
        canEditTerms={workspace.staffRole === "agency_owner"}
        fieldAgents={workspace.staffUsers.filter(
          (member) => member.role === "field_agent" && member.status === "active"
        )}
        canRestrictAgents={workspace.staffRole === "agency_owner"}
        onSave={handleSavePlot}
      />

      <TenantModal
        open={tenantModalOpen}
        onClose={() => setTenantModalOpen(false)}
        plots={workspace.plots}
        editingTenant={editingTenant}
        tenants={workspace.tenants}
        onOpenPhotos={openUnitPhotos}
        defaultPlotId={selectedPlotId}
        defaultVacant={tenantModalVacant}
        onSave={handleSaveTenant}
      />

      <AgreementModal
        open={agreementModalOpen}
        onClose={() => {
          setAgreementModalOpen(false);
          setEditingAgreement(null);
        }}
        agency={workspace.agency}
        plots={workspace.plots}
        tenants={workspace.tenants}
        editingAgreement={editingAgreement}
        onSave={handleSaveAgreement}
      />

      <AgreementPrintModal
        open={Boolean(printAgreementTarget)}
        onClose={() => setPrintAgreementTargetId(null)}
        agency={workspace.agency}
        agreement={printAgreementTarget}
        tenant={printAgreementTenant}
        plot={printAgreementPlot}
        tenants={workspace.tenants}
        agreements={workspace.agreements}
        inspections={workspace.inspections}
        activeRole={viewRole}
        onRefresh={async () => {
          await fetchWorkspace(billingPeriod);
        }}
        onToast={pushToast}
        onWorkflowAction={handleAgreementWorkflowAction}
      />

      {paybillPlot && (
        <WaterPaybillModal
          plot={paybillPlot}
          agencyPaybillNumber={workspace.agency.paybillNumber}
          readOnly={viewRole !== "admin"}
          onClose={() => setPaybillPlot(null)}
          onSaved={async () => {
            await fetchWorkspace(billingPeriod);
          }}
          onToast={pushToast}
        />
      )}

      {waterTarget && (
        <WaterBillingModal
          key={waterTarget.id}
          tenant={waterTarget}
          agency={{
            name: workspace.agency.name,
            displayName: workspace.agency.displayName,
            phone: workspace.agency.phone,
            paybillNumber: workspace.agency.paybillNumber,
          }}
          onClose={() => setWaterTarget(null)}
          onSaved={async () => {
            await fetchWorkspace(billingPeriod);
          }}
          onToast={pushToast}
          canEditPlotPaybill={viewRole === "admin"}
        />
      )}

      <TenantMessagingModal
        open={Boolean(messagingTarget)}
        onClose={() => setMessagingTarget(null)}
        agency={workspace.agency}
        tenant={messagingTarget?.tenant ?? null}
        billingPeriod={billingPeriod}
        initialMode={messagingTarget?.mode ?? "reminder"}
        focusPayment={messagingTarget?.payment ?? null}
        tenantPayments={
          messagingTarget
            ? workspace.payments.filter(
                (p) => p.tenantId === messagingTarget.tenant.id
              )
            : []
        }
        tenantMessages={
          messagingTarget
            ? workspace.messages.filter(
                (m) => m.tenantId === messagingTarget.tenant.id
              )
            : []
        }
        onLogMessage={handleLogTenantMessage}
        onDeleteMessage={handleDeleteTenantMessage}
      />

      <WorkspaceSaasModal
        open={saasModalOpen}
        onClose={() => setSaasModalOpen(false)}
        onCreated={async (newAgencyId, agencyName) => {
          pushToast(
            "success",
            `Launched "${agencyName}" on 30-Day Free Trial (KES 1,000/mo Base Plan)!`
          );
          setSelectedPlotId("all");
          setActiveAgencyId(newAgencyId);
          setViewRole("admin");
          setActiveTab("settings");
          await fetchWorkspace(billingPeriod, newAgencyId);
        }}
      />

      {/* Toast Stack */}
      <div
        aria-live="polite"
        className="no-print fixed right-4 bottom-36 z-[60] flex flex-col gap-2 md:bottom-5"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`flex max-w-sm items-center gap-2.5 rounded-xl border px-4 py-3 text-xs font-semibold shadow-lg ${
              toast.type === "success"
                ? "border-emerald-200 bg-emerald-950 text-white"
                : toast.type === "error"
                ? "border-red-200 bg-red-600 text-white"
                : "border-amber-200 bg-amber-900 text-white"
            }`}
          >
            {toast.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-300" />
            )}
            <span className="flex-1">{toast.text}</span>
            <button
              type="button"
              onClick={() =>
                setToasts((prev) => prev.filter((t) => t.id !== toast.id))
              }
              className="opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}
