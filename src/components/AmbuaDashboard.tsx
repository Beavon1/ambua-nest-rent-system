"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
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
  ChevronLeft,
  ChevronRight,
  Smartphone,
  Pencil,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Download,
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
  Stamp,
  ShieldCheck,
  KeyRound,
  UserCheck,
  Home,
  Wrench,
  Bell,
  Sparkles,
  Camera,
  Lock,
  Unlock,
  FileEdit,
  Bot,
  ShieldAlert,
  History,
  Gavel,
  Droplets,
  Link2,
  ChevronDown,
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
  formatDateTimeKE,
  formatKES,
  formatKESDecimal,
  formatPeriodLabel,
  formatPhoneDisplay,
  formatPlotName,
  formatShortDate,
  getCurrentPeriod,
  shiftPeriod,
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
  LEDGER_FILTERS,
  currentUnits,
  ledgerKpis,
  matchesFilter,
  type LedgerFilter,
} from "@/lib/ledger-filter";
import { SyncStatusBadge, type SyncState } from "./SyncStatusBadge";
import { RecordPaymentModal } from "./RecordPaymentModal";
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
import { PortalMenu } from "./PortalMenu";
import { BackupRestoreSection } from "./BackupRestoreSection";
import { ReceiptModal, WhatsAppStatusBadge } from "./ReceiptModal";
import {
  DuplicatePaymentsCheck,
  EditPaymentModal,
  VoidPaymentModal,
  VoidedPaymentsList,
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
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [editPayment, setEditPayment] = useState<PaymentItem | null>(null);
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
  const [notifPopoverOpen, setNotifPopoverOpen] = useState(false);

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

  // Group filtered tenants cleanly by plot while preserving natural room order within each plot
  const groupedTenantsByPlot = useMemo(() => {
    const groups: {
      plotId: string;
      plotName: string;
      landlordName: string;
      caretakerName: string;
      tenants: TenantLedgerItem[];
    }[] = [];
    const map = new Map<string, (typeof groups)[number]>();
    for (const t of filteredTenants) {
      let grp = map.get(t.plotId);
      if (!grp) {
        grp = {
          plotId: t.plotId,
          plotName: t.plotName,
          landlordName: t.landlordName,
          caretakerName: t.caretakerName,
          tenants: [],
        };
        map.set(t.plotId, grp);
        groups.push(grp);
      }
      grp.tenants.push(t);
    }
    return groups;
  }, [filteredTenants]);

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

  const latestPaymentOf = (tenant: TenantLedgerItem) =>
    workspace?.payments.find(
      (p) => p.tenantId === tenant.id && p.billingPeriod === billingPeriod
    ) ?? workspace?.payments.find((p) => p.tenantId === tenant.id);

  const openLatestReceiptForTenant = (tenant: TenantLedgerItem) => {
    const match = latestPaymentOf(tenant);
    if (match) {
      setReceiptPayment(match);
    } else {
      pushToast("info", `No payment receipt found yet for ${tenant.fullName}.`);
    }
  };

  const closeDrawer = useCallback(() => setDrawerTenantId(""), []);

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
    pushToast(
      "success",
      `Payment of ${formatKES(payload.amount)} ${
        payload.mpesaCode ? `(${payload.mpesaCode})` : ""
      } recorded — Official Stamped Receipt generated!`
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

  const openQuickPaymentForTenant = (tenantId: string) => {
    setPaymentTargetTenantId(tenantId);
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
    },
    {
      id: "payouts",
      label: "Landlord Payouts",
      shortLabel: "Payouts",
      icon: Landmark,
      badge: settlementAlerts || undefined,
    },
    {
      id: "review",
      label: "M-Pesa Reconciliation",
      shortLabel: "Review",
      icon: ShieldAlert,
      badge: workspace?.suspenseCount || undefined,
    },
    {
      id: "approvals",
      label: "CEO Approval Queue",
      shortLabel: "Approvals",
      icon: ClipboardCheck,
      badge: workspace?.pendingApprovalCount,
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

  /**
   * Sidebar grouping. Keeps the 21 console tabs readable by giving them a
   * hierarchy instead of one flat list.
   */
  const navSections: { label: string; ids: ActiveTab[] }[] = [
    { label: "Operations", ids: ["overview", "plots", "tenants", "agreements", "inspections"] },
    { label: "Payments & Arrears", ids: ["payments", "review", "payouts", "approvals", "water", "reminders", "bank", "phase2"] },
    { label: "Notices & Field", ids: ["notices", "moveouts", "evictions", "letters", "submissions"] },
    { label: "Agency & System", ids: ["ai", "audit", "backup", "portallinks", "settings"] },
  ];

  const visibleSections = navSections.map((section) => ({
    label: section.label,
    items: section.ids
      .map((id) => navItems.find((item) => item.id === id))
      .filter((item): item is (typeof navItems)[number] => Boolean(item))
      // Field agents cannot change agency settings or settle a move-out.
      .filter((item) => canManageLedger || (item.id !== "settings" && item.id !== "moveouts")),
  }));

  const renderStatusPill = (tenant: TenantLedgerItem) => {
    switch (tenant.paymentStatus) {
      case "due_soon":
        return (
          <span
            title={`Rent is due on ${formatShortDate(tenant.rentDueDate)}`}
            className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap text-slate-700 ring-1 ring-slate-200"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            Due soon · {formatShortDate(tenant.rentDueDate).replace(/ \d{4}$/, "")}
          </span>
        );
      case "paid":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 ring-1 ring-emerald-200/80">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            Paid
          </span>
        );
      case "overpaid":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2.5 py-0.5 text-[11px] font-bold text-teal-800 ring-1 ring-teal-200">
            <span className="h-1.5 w-1.5 rounded-full bg-teal-500" />
            Credit
          </span>
        );
      case "partial":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800 ring-1 ring-amber-200">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            Partial
          </span>
        );
      case "arrears":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-0.5 text-[11px] font-bold text-red-700 ring-1 ring-red-200">
            <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
            Arrears
          </span>
        );
      case "vacant":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-bold text-blue-700 ring-1 ring-blue-200">
            Vacant Unit
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
            Vacated
          </span>
        );
    }
  };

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
      <div className="app-shell-root min-h-screen bg-canvas pb-36 lg:flex lg:pb-0">
        {/* Desktop Left Sidebar */}
        <aside className="no-print hidden w-64 shrink-0 flex-col border-r border-slate-200/90 bg-forest text-white lg:sticky lg:top-0 lg:flex lg:h-screen">
          {/* Primary Top-Left Brand + Overview Anchor */}
          <div className="border-b border-white/10 px-4 py-4">
            <button
              type="button"
              onClick={() => {
                setViewRole("admin");
                setActiveTab("overview");
              }}
              className="flex w-full items-center gap-3 rounded-xl p-1 text-left transition hover:bg-white/10"
            >
              <BrandLogo
                agency={workspace.agency}
                baseSizePx={40}
                className="bg-white/10 ring-white/25"
              />
              <div className="min-w-0">
                <h1 className="truncate text-sm font-extrabold tracking-tight text-white">
                  {workspace.agency.name}
                </h1>
                <p className="truncate text-[11px] font-medium text-amber-200/95">
                  {workspace.agency.displayName || "Ambua Nest Realty"}
                </p>
              </div>
            </button>

            {/* Multi-Tenant Agency Workspace Switcher */}
            {workspace.agenciesList.length > 1 && (
              <select
                value={workspace.agency.id}
                onChange={(e) => void handleSwitchAgency(e.target.value)}
                aria-label="Switch Agency Workspace"
                className="mt-2.5 w-full rounded-lg border border-white/15 bg-black/20 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-50 focus:outline-none"
              >
                {workspace.agenciesList.map((ag) => (
                  <option key={ag.id} value={ag.id} className="text-slate-900">
                    {ag.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {viewRole === "admin" ? (
            <nav
              className="flex-1 overflow-y-auto px-3 pt-1 pb-3"
              aria-label="Primary Navigation"
            >
              {visibleSections.map((section) => {
                const sectionItems = section.items;
                if (sectionItems.length === 0) return null;
                return (
                  <div key={section.label} className="mb-1">
                    <p className="nav-section-label">{section.label}</p>
                    <div className="space-y-0.5">
                      {sectionItems.map((item) => {
                        const Icon = item.icon;
                        const active = activeTab === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setActiveTab(item.id)}
                            aria-current={active ? "page" : undefined}
                            title={item.label}
                            className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-semibold transition ${
                              active
                                ? "bg-accent text-white shadow-sm"
                                : "text-emerald-100/85 hover:bg-white/10 hover:text-white"
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              <Icon
                                className={`h-4 w-4 shrink-0 ${
                                  active ? "text-white" : "text-emerald-200"
                                }`}
                              />
                              <span className="truncate">{item.label}</span>
                            </span>
                            {item.badge !== undefined && item.badge > 0 && (
                              <span
                                className={`num shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                                  active
                                    ? "bg-white/20 text-white"
                                    : "bg-white/15 text-emerald-100"
                                }`}
                              >
                                {item.badge}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </nav>
          ) : (
            <div className="flex-1 space-y-3 px-4 py-5 text-xs text-emerald-100">
              <div className="rounded-xl bg-white/10 p-3.5">
                <p className="font-bold text-white uppercase">
                  {viewRole === "caretaker"
                    ? "Caretaker Console"
                    : viewRole === "landlord"
                    ? "Landlord Portal"
                    : "Tenant Portal"}
                </p>
                <p className="mt-1 leading-relaxed text-emerald-100/85">
                  {viewRole === "caretaker"
                    ? "Natural room view, M-Pesa paste to Admin approval, 30-day notice dispatch & Step 1 lease approval (no payout exposure)."
                    : viewRole === "landlord"
                    ? "Portfolio collections, commission, bank message cross-checking, landlord lease stamping & remitted statements."
                    : "Tenant balance, watermarked stamped receipts, 30-day notice submission & online/offline lease signing."}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setViewRole("admin");
                  setActiveTab("overview");
                }}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-white px-3 py-2.5 text-xs font-bold text-forest shadow-xs transition hover:bg-accent-soft"
              >
                <ShieldCheck className="h-4 w-4" />
                Return to Admin View
              </button>
            </div>
          )}

          {/* Agency Quick Info & SaaS Footer */}
          <div className="border-t border-white/10 p-3.5">
            <div className="rounded-xl bg-black/20 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-emerald-200">Paybill</span>
                <span className="font-numeric font-bold text-white">
                  {workspace.agency.paybillNumber}
                </span>
              </div>
              <div className="mt-1.5 flex items-center justify-between">
                <span className="text-emerald-200/80">Commission</span>
                <span className="font-numeric rounded bg-amber-400/20 px-1.5 py-0.5 font-bold text-amber-200">
                  {commissionLabel(workspace.agency.terms)}
                </span>
              </div>
              {workspace.staffRole !== "field_agent" && (
                <a
                  href="/settings/payments"
                  className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-bold text-emerald-100 transition hover:bg-white/20"
                >
                  <Wallet className="h-3 w-3" />
                  Payments &amp; Rails
                </a>
              )}
              {workspace.staffRole !== "field_agent" && (
                <a
                  href="/settings/signatures"
                  className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-bold text-emerald-100 transition hover:bg-white/20"
                >
                  <FileSignature className="h-3 w-3" />
                  Signatures &amp; Agreements
                </a>
              )}
              <a
                href="/settings/team"
                className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-bold text-emerald-100 transition hover:bg-white/20"
              >
                <Users className="h-3 w-3" />
                Office Team &amp; Roles
              </a>
              {/* WhatsApp is owner/office-manager only — never a field agent. */}
              {workspace.staffRole !== "field_agent" && (
                <a
                  href="/settings/whatsapp"
                  className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-bold text-emerald-100 transition hover:bg-white/20"
                >
                  <MessageCircle className="h-3 w-3" />
                  WhatsApp Connection
                </a>
              )}
              <a
                href="/settings/account"
                className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-bold text-emerald-100 transition hover:bg-white/20"
              >
                <ShieldCheck className="h-3 w-3" />
                My Account &amp; Password
              </a>

              {/* Platform-owner-only controls: partner agencies never see these. */}
              {workspace.agency.isPrimary && (
                <>
                  <button
                    type="button"
                    onClick={() => setSaasModalOpen(true)}
                    className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-500/20 px-2.5 py-1.5 text-[11px] font-bold text-amber-200 transition hover:bg-amber-500/30"
                  >
                    <Sparkles className="h-3 w-3" />
                    New Agency (30-Day Free)
                  </button>
                  <a
                    href="/super-admin"
                    className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-bold text-emerald-100 transition hover:bg-white/20"
                  >
                    <ShieldCheck className="h-3 w-3" />
                    Partner Agencies &amp; Trials
                  </a>
                </>
              )}
            </div>
            {/* Locked white-label credit — subtle, non-editable, links to the platform. */}
            <PoweredByCredit tone="dark" className="mt-3 pb-0.5 text-center text-[9.5px]" />
          </div>
        </aside>

        {/* Main Content Area */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Top Sticky Header Bar — Anchored with "Overview & Ledger" at Very Top-Left */}
          <header className="no-print sticky top-0 z-30 border-b border-hairline bg-white/95 backdrop-blur-md">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 sm:px-6">
              {/* TOP-LEFT PRIMARY ANCHOR: Overview & Ledger + Quick Actions */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setViewRole("admin");
                    setActiveTab("overview");
                  }}
                  className={`hidden items-center gap-2 rounded-xl px-3 py-2 text-xs font-extrabold transition sm:text-sm lg:inline-flex ${
                    viewRole === "admin" && activeTab === "overview"
                      ? "bg-forest text-white shadow-xs"
                      : "border border-emerald-200 bg-emerald-50 text-forest hover:bg-emerald-100"
                  }`}
                >
                  <LayoutDashboard className="h-4 w-4" />
                  <span>Overview & Ledger</span>
                </button>

                {/* Period Picker */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      handlePeriodChange(shiftPeriod(billingPeriod, -1))
                    }
                    className="rounded-lg border border-slate-200 p-1 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
                    aria-label="Previous month"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <select
                    value={billingPeriod}
                    onChange={(e) => handlePeriodChange(e.target.value)}
                    aria-label="Select billing period"
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-bold text-slate-800 focus:border-emerald-600 focus:outline-none"
                  >
                    {workspace.availablePeriods.map((period) => (
                      <option key={period} value={period}>
                        {formatPeriodLabel(period)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      handlePeriodChange(shiftPeriod(billingPeriod, 1))
                    }
                    className="rounded-lg border border-slate-200 p-1 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
                    aria-label="Next month"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Secondary creation actions live in one compact menu so the
                    top bar keeps a single primary CTA: + Record Payment. */}
                {viewRole === "admin" && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setQuickAddOpen((open) => !open)}
                      aria-haspopup="menu"
                      aria-expanded={quickAddOpen}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-hairline bg-card px-2.5 py-2 text-xs font-bold text-slate-700 transition hover:bg-group"
                    >
                      <Plus className="h-3.5 w-3.5 text-accent" />
                      <span className="hidden sm:inline">Quick Add</span>
                      <ChevronDown
                        className={`h-3 w-3 text-slate-400 transition ${
                          quickAddOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>

                    {quickAddOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-40"
                          aria-hidden="true"
                          onClick={() => setQuickAddOpen(false)}
                        />
                        <div
                          role="menu"
                          aria-label="Quick add"
                          className="absolute left-0 z-50 mt-1.5 w-52 overflow-hidden rounded-xl border border-hairline bg-card py-1 shadow-xl"
                        >
                          {[
                            {
                              label: "Add Plot",
                              icon: Building2,
                              onSelect: () => {
                                setEditingPlot(null);
                                setPlotModalOpen(true);
                              },
                            },
                            {
                              label: "Add Tenant",
                              icon: Users,
                              onSelect: () => {
                                setEditingTenant(null);
                                setTenantModalVacant(false);
                                setTenantModalOpen(true);
                              },
                            },
                            {
                              label: "Add Vacant Unit",
                              icon: DoorOpen,
                              onSelect: () => {
                                setEditingTenant(null);
                                setTenantModalVacant(true);
                                setTenantModalOpen(true);
                              },
                            },
                            {
                              label: "Paste M-Pesa",
                              icon: Smartphone,
                              onSelect: () => setActiveTab("payments"),
                              badge: pendingMpesaCount,
                            },
                          ].map((action) => {
                            const Icon = action.icon;
                            return (
                              <button
                                key={action.label}
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setQuickAddOpen(false);
                                  action.onSelect();
                                }}
                                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-slate-700 transition hover:bg-accent-soft hover:text-forest"
                              >
                                <span className="inline-flex items-center gap-2">
                                  <Icon className="h-3.5 w-3.5 text-accent" />
                                  {action.label}
                                </span>
                                {action.badge !== undefined && action.badge > 0 && (
                                  <span className="num rounded-full bg-arrears-soft px-1.5 text-[10px] font-bold text-arrears">
                                    {action.badge}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Right Cluster: Portals + 4-Role Preview + Notifications + Sync + Record Payment */}
              <div className="flex flex-wrap items-center gap-2">
                <PortalMenu session={session} />
                {/* 4-Role View Switcher (Admin, Caretaker, Landlord, Tenant) */}
                <div
                  className={`items-center rounded-full border border-hairline bg-group p-0.5 text-[11px] font-bold lg:inline-flex ${
                    viewRole === "admin" ? "hidden" : "inline-flex"
                  }`}
                  role="tablist"
                  aria-label="Preview role view"
                  title="Preview a role's view inside this console"
                >
                  {(
                    [
                      { id: "admin", label: "Admin", icon: ShieldCheck },
                      { id: "caretaker", label: "Caretaker", icon: Wrench },
                      { id: "landlord", label: "Landlord", icon: Home },
                      { id: "tenant", label: "Tenant", icon: UserCheck },
                    ] as {
                      id: ViewRole;
                      label: string;
                      icon: React.ComponentType<{ className?: string }>;
                    }[]
                  ).map((role) => {
                    const Icon = role.icon;
                    const active = viewRole === role.id;
                    return (
                      <button
                        key={role.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setViewRole(role.id)}
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-1.5 transition sm:px-2.5 ${
                          active
                            ? "bg-forest text-white shadow-xs"
                            : "text-slate-600 hover:bg-white/70 hover:text-slate-900"
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">{role.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Notifications Bell (Caretaker & Agent Dual Alerts) */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setNotifPopoverOpen((v) => !v)}
                    className="relative rounded-xl border border-slate-200 bg-white p-2 text-slate-600 transition hover:bg-slate-50"
                    aria-label="Notifications"
                  >
                    <Bell className="h-4 w-4" />
                    {unreadNotifCount > 0 && (
                      <span className="font-numeric absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[9px] font-extrabold text-white">
                        {unreadNotifCount}
                      </span>
                    )}
                  </button>

                  {notifPopoverOpen && (
                    <div className="absolute right-0 mt-2 w-80 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
                      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
                        <span className="text-xs font-extrabold text-slate-900">
                          {viewRole === "admin"
                            ? "Agent / Admin Alerts"
                            : `${viewRole.toUpperCase()} Alerts`}{" "}
                          ({unreadNotifCount} new)
                        </span>
                        {unreadNotifCount > 0 && (
                          <button
                            type="button"
                            onClick={() => void handleMarkNotificationsRead()}
                            className="text-[11px] font-bold text-emerald-700 hover:underline"
                          >
                            Mark all read
                          </button>
                        )}
                      </div>
                      <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
                        {roleNotifications.length === 0 ? (
                          <p className="p-5 text-center text-xs text-slate-400">
                            All caught up — no alerts yet.
                          </p>
                        ) : (
                          roleNotifications.slice(0, 10).map((n) => (
                            <div
                              key={n.id}
                              className={`p-3 text-xs ${
                                n.isRead ? "bg-white" : "bg-emerald-50/50"
                              }`}
                            >
                              <p className="font-bold text-slate-900">
                                {n.title}
                              </p>
                              <p className="mt-0.5 text-[11px] text-slate-600">
                                {n.message}
                              </p>
                              <p className="mt-1 text-[10px] text-slate-400">
                                {formatShortDate(n.createdAt)}
                              </p>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {viewRole === "admin" && workspace.suspenseCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab("review")}
                    aria-label={`${workspace.suspenseCount} unmatched payments in suspense`}
                    className="tap-target inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-bold text-amber-900 hover:bg-amber-100"
                  >
                    <span className="hidden sm:inline">Suspense</span>
                    <ShieldAlert className="h-4 w-4 sm:hidden" aria-hidden />
                    <span className="num rounded-full bg-amber-700 px-1.5 text-white">
                      {workspace.suspenseCount}
                    </span>
                  </button>
                )}

                {viewRole === "admin" && <TrialHeaderPill />}

                <SyncStatusBadge
                  syncState={syncState}
                  isOnline={isOnline}
                  lastSyncedAt={lastSyncedAt}
                  pendingOfflineCount={offlineQueue.length}
                  onSyncNow={() => void handleManualSync()}
                />

                {viewRole === "admin" && (
                  <button
                    type="button"
                    onClick={() => {
                      setPaymentTargetTenantId(undefined);
                      setPaymentModalOpen(true);
                    }}
                    className="hidden items-center gap-1.5 rounded-xl bg-forest px-3.5 py-2 text-xs font-bold text-white transition hover:bg-accent lg:inline-flex"
                  >
                    <Plus className="h-4 w-4" />
                    Record Payment
                  </button>
                )}
              </div>
            </div>
          </header>

          {/* Main Workspace Container */}
          <main className="mx-auto w-full max-w-7xl flex-1 space-y-6 px-4 py-6 sm:px-6">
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
                      commission={{
                        earned: selectedPlots.reduce((sum, plot) => sum + plot.commissionAmount, 0),
                        fromLandlords: selectedPlots.reduce((sum, plot) => sum + plot.commissionReceivable, 0),
                      }}
                      onShowArrears={() => setStatusFilter("arrears")}
                      onShowVacant={() => setStatusFilter("vacant")}
                    />

                    {/* Plot Filter Pills Strip */}
                    <section
                      aria-label="Filter by Plot"
                      className="rounded-2xl border border-hairline bg-card p-4 shadow-card"
                    >
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h2 className="text-sm font-bold text-slate-900">
                            Plot Portfolio Filter (Rooms in Natural Order)
                          </h2>
                          <p className="text-xs text-slate-500">
                            Filter KPIs & plot-grouped rent ledger ·{" "}
                            <strong className="text-slate-700">
                              {workspace.agency.name}
                            </strong>
                          </p>
                        </div>
                        {/* Creation actions live in the header's Quick Add menu —
                            no duplicates here. */}
                        <button
                          type="button"
                          onClick={() => setActiveTab("plots")}
                          className="inline-flex items-center gap-1 self-start rounded-lg px-2 py-1 text-xs font-bold text-accent transition hover:bg-accent-soft"
                        >
                          Manage plots &amp; landlords
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="no-scrollbar flex gap-2.5 overflow-x-auto pb-1">
                        <button
                          type="button"
                          onClick={() => setSelectedPlotId("all")}
                          className={`group relative flex shrink-0 flex-col items-start overflow-hidden rounded-xl border px-4 pt-2.5 pb-3.5 text-left transition ${
                            selectedPlotId === "all"
                              ? "border-forest bg-forest text-white shadow-xs"
                              : "border-hairline bg-group/60 text-slate-700 hover:border-hairline-strong hover:bg-group"
                          }`}
                        >
                          <span className="text-xs font-bold">
                            All Plots ({workspace.plots.length})
                          </span>
                          <span
                            className={`num mt-0.5 text-[11px] ${
                              selectedPlotId === "all"
                                ? "text-emerald-200"
                                : "text-slate-500"
                            }`}
                          >
                            {formatKES(workspace.kpis.totalCollected)} /{" "}
                            {formatKES(workspace.kpis.totalExpected)}
                          </span>
                          {/* 4px collection progress rail along the bottom edge */}
                          <span
                            aria-hidden="true"
                            className={`absolute inset-x-0 bottom-0 h-1 ${
                              selectedPlotId === "all" ? "bg-white/20" : "bg-hairline"
                            }`}
                          >
                            <span
                              className={`block h-full ${
                                selectedPlotId === "all" ? "bg-gold" : "bg-collected"
                              }`}
                              style={{
                                width: `${Math.min(
                                  100,
                                  Math.max(
                                    0,
                                    workspace.kpis.totalExpected > 0
                                      ? Math.round(
                                          (workspace.kpis.totalCollected /
                                            workspace.kpis.totalExpected) *
                                            100
                                        )
                                      : 0
                                  )
                                )}%`,
                              }}
                            />
                          </span>
                        </button>

                        {workspace.plots.map((plot) => {
                          const active = selectedPlotId === plot.id;
                          return (
                            <button
                              key={plot.id}
                              type="button"
                              onClick={() => setSelectedPlotId(plot.id)}
                              title={plot.name}
                              className={`group relative flex min-w-[195px] shrink-0 flex-col items-start overflow-hidden rounded-xl border px-4 pt-2.5 pb-3.5 text-left transition ${
                                active
                                  ? "border-forest bg-forest text-white shadow-xs"
                                  : "border-hairline bg-card text-slate-800 hover:border-accent/50 hover:bg-accent-soft/40"
                              }`}
                            >
                              <div className="flex w-full items-center justify-between gap-2">
                                <span className="truncate text-xs font-bold">
                                  {formatPlotName(plot.name)}
                                </span>
                                <span
                                  className={`num shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                    active
                                      ? "bg-white/15 text-emerald-100"
                                      : "bg-collected-soft text-collected"
                                  }`}
                                >
                                  {plot.collectionRate}%
                                </span>
                              </div>
                              <span
                                className={`mt-0.5 truncate text-[11px] ${
                                  active
                                    ? "text-emerald-200/90"
                                    : "text-slate-500"
                                }`}
                              >
                                {formatPlotName(plot.landlordName)} ·{" "}
                                {commissionLabel(plot.terms)} fee
                              </span>
                              {/* 4px collection progress rail along the bottom edge */}
                              <span
                                aria-hidden="true"
                                className={`absolute inset-x-0 bottom-0 h-1 ${
                                  active ? "bg-white/20" : "bg-hairline"
                                }`}
                              >
                                <span
                                  className={`block h-full ${
                                    active ? "bg-gold" : "bg-collected"
                                  }`}
                                  style={{
                                    width: `${Math.min(
                                      100,
                                      Math.max(0, plot.collectionRate)
                                    )}%`,
                                  }}
                                />
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </section>

                    {/* Tenant Rent Ledger Card — Merged/Grouped Per Plot in Natural Room Order */}
                    <section className="overflow-hidden rounded-2xl border border-hairline bg-card shadow-card">
                      <div className="space-y-3 border-b border-hairline p-4 sm:px-5">
                        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                          <div>
                            <h2 className="text-base font-bold text-slate-900">
                              Rent Collection Ledger —{" "}
                              {formatPeriodLabel(billingPeriod)}
                            </h2>
                            <p className="text-xs text-slate-500">
                              Showing{" "}
                              <strong className="text-slate-700">
                                {filteredTenants.length}
                              </strong>{" "}
                              unit{filteredTenants.length === 1 ? "" : "s"}{" "}
                              grouped by plot in natural order (A1, A2, …, A10)
                            </p>
                          </div>

                          <div className="relative">
                            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                            <input
                              type="search"
                              value={searchQuery}
                              onChange={(e) => setSearchQuery(e.target.value)}
                              placeholder="Unit, tenant, phone or M-Pesa code"
                              aria-label="Search the ledger"
                              className="min-h-11 w-full rounded-xl border border-hairline-strong bg-white py-2 pr-3 pl-9 text-sm text-slate-900 focus:border-accent focus:outline-none sm:w-80"
                            />
                          </div>
                        </div>

                        {/* Quick Status Filter Pills */}
                        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
                          {LEDGER_FILTERS.map((pill) => {
                            const active = statusFilter === pill.id;
                            return (
                              <button
                                key={pill.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setStatusFilter(pill.id)}
                                className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold sm:min-h-9 ${
                                  active
                                    ? "border-forest bg-forest text-white"
                                    : "border-hairline-strong bg-white text-slate-700 hover:bg-group"
                                }`}
                              >
                                {pill.label}
                                <span className={`num ${active ? "text-emerald-100" : "text-slate-500"}`}>
                                  {ledgerUnits.filter((t) => matchesFilter(t, pill.id)).length}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Desktop Table Grouped Cleanly by Plot */}
                      <div className="hidden overflow-x-auto md:block">
                        <table className="w-full text-left text-sm">
                          <thead className="border-b border-hairline bg-group text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                            <tr>
                              <th className="px-5 py-3">Unit / Room</th>
                              <th className="px-4 py-3">Tenant & Contact</th>
                              <th className="px-4 py-3 text-right">
                                Monthly Rent
                              </th>
                              <th className="px-4 py-3 text-right">Paid</th>
                              <th className="px-4 py-3 text-right">Balance</th>
                              <th className="px-4 py-3">M-Pesa Ref</th>
                              <th className="px-4 py-3">Status</th>
                              <th className="px-5 py-3 text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {groupedTenantsByPlot.length === 0 ? (
                              <tr>
                                <td
                                  colSpan={8}
                                  className="px-6 py-12 text-center text-sm text-slate-400"
                                >
                                  No tenants match your search or filter.
                                </td>
                              </tr>
                            ) : (
                              groupedTenantsByPlot.map((group) => (
                                <React.Fragment key={group.plotId}>
                                  {/* Plot Group Divider Banner */}
                                  <tr className="ledger-group-row">
                                    <td
                                      colSpan={8}
                                      className="border-y border-hairline px-5 py-2.5 text-xs font-extrabold text-forest"
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="inline-flex items-center gap-2">
                                          <Building2 className="h-3.5 w-3.5 text-accent" />
                                          {formatPlotName(group.plotName)}
                                          <span className="font-medium text-slate-600">
                                            · Landlord:{" "}
                                            {formatPlotName(group.landlordName)}
                                            {group.caretakerName
                                              ? ` · ${formatPlotName(
                                                  group.caretakerName
                                                )}`
                                              : ""}
                                          </span>
                                        </span>
                                        <span className="num text-[11px] font-bold text-slate-600">
                                          {group.tenants.length} unit
                                          {group.tenants.length === 1
                                            ? ""
                                            : "s"}
                                        </span>
                                      </div>
                                    </td>
                                  </tr>
                                  {group.tenants.map((tenant) => (
                                    <tr
                                      key={tenant.id}
                                      onClick={(event) => {
                                        if (!(event.target as HTMLElement).closest("button, a")) {
                                          setDrawerTenantId(tenant.id);
                                        }
                                      }}
                                      className="cursor-pointer transition hover:bg-slate-50/80"
                                    >
                                      <td className="px-5 py-4">
                                        <button
                                          type="button"
                                          onClick={() => setDrawerTenantId(tenant.id)}
                                          aria-label={`Open unit ${tenant.unitNumber}`}
                                          className="num inline-flex rounded-lg bg-group px-2.5 py-1 text-xs font-extrabold text-forest hover:bg-emerald-100"
                                        >
                                          {tenant.unitNumber}
                                        </button>
                                      </td>
                                      <td className="px-4 py-4">
                                        <p className="font-semibold text-slate-900">
                                          {tenant.fullName}
                                        </p>
                                        {tenant.phone ? (
                                          <a
                                            href={`tel:${tenant.phone.replace(
                                              /\s+/g,
                                              ""
                                            )}`}
                                            className="font-numeric mt-0.5 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-emerald-700"
                                          >
                                            <Phone className="h-3 w-3 text-emerald-600" />
                                            {tenant.phone}
                                          </a>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setEditingTenant(tenant);
                                              setTenantModalVacant(false);
                                              setTenantModalOpen(true);
                                            }}
                                            className="mt-0.5 inline-flex items-center gap-0.5 rounded text-xs font-semibold text-accent underline-offset-2 hover:underline"
                                            title={`Add a phone number for ${tenant.fullName}`}
                                          >
                                            <Plus className="h-3 w-3" />
                                            Add phone
                                          </button>
                                        )}
                                      </td>
                                      <td className="num px-4 py-4 text-right text-xs font-semibold text-slate-700">
                                        {formatKES(tenant.monthlyRent)}
                                        {tenant.arrearsBroughtForward > 0 && (
                                          <span className="block text-[10px] font-medium text-red-600">
                                            +
                                            {formatKES(
                                              tenant.arrearsBroughtForward
                                            )}{" "}
                                            B/F
                                          </span>
                                        )}
                                        {tenant.lockoutActive && (
                                          <span className="mt-0.5 inline-flex items-center gap-0.5 rounded bg-red-100 px-1.5 py-0.5 text-[9px] font-extrabold text-red-800">
                                            <Lock className="h-2.5 w-2.5" />
                                            +{formatKES(tenant.lockoutPenaltyDue)}{" "}
                                            Lockout
                                          </span>
                                        )}
                                        <div className="mt-0.5 flex justify-end gap-1">
                                          {tenant.depositAmount > 0 && (
                                            <span className="rounded bg-slate-100 px-1 py-0.2 text-[9px] font-semibold text-slate-500">
                                              Dep {formatKES(tenant.depositAmount)}
                                            </span>
                                          )}
                                          {tenant.agreementFeePaid && (
                                            <span className="rounded bg-emerald-50 px-1 py-0.2 text-[9px] font-bold text-emerald-700">
                                              Fee ✓
                                            </span>
                                          )}
                                        </div>
                                      </td>
                                      <td className="num px-4 py-4 text-right text-xs font-bold text-collected">
                                        {formatKES(tenant.paidForPeriod)}
                                      </td>
                                      <td
                                        className={`num px-4 py-4 text-right text-xs font-bold ${
                                          tenant.balanceForPeriod > 0
                                            ? "text-arrears"
                                            : "text-collected"
                                        }`}
                                      >
                                        {tenant.balanceForPeriod > 0
                                          ? formatKES(tenant.balanceForPeriod)
                                          : tenant.balanceForPeriod < 0
                                          ? `CR ${formatKES(
                                              Math.abs(tenant.balanceForPeriod)
                                            )}`
                                          : "KES 0"}
                                      </td>
                                      <td className="px-4 py-4">
                                        {tenant.lastMpesaCode ? (
                                          <div>
                                            <span className="num rounded-md bg-collected-soft px-2 py-0.5 text-[11px] font-bold text-collected">
                                              {tenant.lastMpesaCode}
                                            </span>
                                            <p className="mt-0.5 text-[10px] text-slate-400">
                                              {formatShortDate(
                                                tenant.lastPaymentDate
                                              )}
                                            </p>
                                          </div>
                                        ) : (
                                          <span className="text-xs text-slate-400">
                                            —
                                          </span>
                                        )}
                                      </td>
                                      <td className="px-4 py-4">
                                        {renderStatusPill(tenant)}
                                      </td>
                                      <td className="px-5 py-4 text-right">
                                        <div className="inline-flex items-center gap-1">
                                          {tenant.balanceForPeriod > 0 ? (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                openQuickPaymentForTenant(
                                                  tenant.id
                                                )
                                              }
                                              className="inline-flex items-center gap-1 rounded-lg bg-forest px-2.5 py-1.5 text-xs font-bold text-white transition hover:bg-accent"
                                            >
                                              <Smartphone className="h-3.5 w-3.5" />
                                              Pay
                                            </button>
                                          ) : tenant.paidForPeriod > 0 ? (
                                            /* Settled unit: the receipt is the
                                               useful action, so Pay steps back
                                               to a secondary outline button. */
                                            <button
                                              type="button"
                                              onClick={() =>
                                                openLatestReceiptForTenant(
                                                  tenant
                                                )
                                              }
                                              title="View / Print Watermarked Stamped Receipt"
                                              className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-card px-2.5 py-1.5 text-xs font-semibold text-forest transition hover:bg-group"
                                              aria-label={`Receipt for ${tenant.fullName}`}
                                            >
                                              <Receipt className="h-3.5 w-3.5" />
                                              Receipt
                                            </button>
                                          ) : null}
                                          {tenant.balanceForPeriod > 0 &&
                                            tenant.paidForPeriod > 0 && (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  openLatestReceiptForTenant(
                                                    tenant
                                                  )
                                                }
                                                title="View / Print Watermarked Stamped Receipt"
                                                className="rounded-lg border border-hairline bg-card p-1.5 text-forest transition hover:bg-group"
                                                aria-label={`Receipt for ${tenant.fullName}`}
                                              >
                                                <Receipt className="h-3.5 w-3.5" />
                                              </button>
                                            )}
                                          {latestPaymentOf(tenant) && (
                                            <a
                                              href={thermalReceiptHref(latestPaymentOf(tenant)!.id)}
                                              target="_blank"
                                              rel="noopener"
                                              title="80mm Thermal Receipt"
                                              aria-label={`80mm thermal receipt for ${tenant.fullName}`}
                                              className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-card px-2 py-1.5 text-xs font-semibold text-forest hover:bg-group"
                                            >
                                              <Printer className="h-3.5 w-3.5" />
                                              80mm
                                            </a>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setMessagingTarget({
                                                tenant,
                                                mode:
                                                  tenant.balanceForPeriod <= 0
                                                    ? "thank_you"
                                                    : "reminder",
                                              })
                                            }
                                            title="Send Reminder / Thank You Note"
                                            className="rounded-lg border border-amber-200 bg-amber-50 p-1.5 text-amber-800 transition hover:bg-amber-100"
                                            aria-label={`Message ${tenant.fullName}`}
                                          >
                                            <MessageSquare className="h-3.5 w-3.5" />
                                          </button>
                                          {(() => {
                                            const tenantAgr =
                                              workspace.agreements.find(
                                                (a) => a.tenantId === tenant.id
                                              );
                                            return tenantAgr ? (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setPrintAgreementTargetId(
                                                    tenantAgr.id
                                                  )
                                                }
                                                title="Read Full Tenancy Agreement"
                                                className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 transition hover:bg-slate-100 hover:text-emerald-900"
                                                aria-label={`Read lease for ${tenant.fullName}`}
                                              >
                                                <FileText className="h-3.5 w-3.5" />
                                              </button>
                                            ) : null;
                                          })()}
                                          {tenant.status !== "vacant" &&
                                            tenant.status !== "vacated" &&
                                            (tenant.balanceForPeriod > 0 ||
                                              tenant.lockoutActive) && (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  void handleToggleLockout(
                                                    tenant
                                                  )
                                                }
                                                title={
                                                  tenant.lockoutActive
                                                    ? "Unlock Unit & Clear KES 1,000 Lockout Penalty"
                                                    : "Apply Lockout + KES 1,000 Penalty to Ledger"
                                                }
                                                className={`rounded-lg border p-1.5 transition ${
                                                  tenant.lockoutActive
                                                    ? "border-red-300 bg-red-600 text-white hover:bg-red-700"
                                                    : "border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                                                }`}
                                                aria-label={`Toggle lockout for ${tenant.fullName}`}
                                              >
                                                {tenant.lockoutActive ? (
                                                  <Unlock className="h-3.5 w-3.5" />
                                                ) : (
                                                  <Lock className="h-3.5 w-3.5" />
                                                )}
                                              </button>
                                            )}
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setEditingTenant(tenant);
                                              setTenantModalVacant(false);
                                              setTenantModalOpen(true);
                                            }}
                                            className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
                                            aria-label={`Edit ${tenant.fullName}`}
                                          >
                                            <Pencil className="h-3.5 w-3.5" />
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  ))}
                                </React.Fragment>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>

                      {/* Mobile Card Stack */}
                      <div className="divide-y divide-slate-100 md:hidden">
                        {filteredTenants.length === 0 ? (
                          <div className="p-8 text-center text-xs text-slate-400">
                            No tenants match your search or plot filter.
                          </div>
                        ) : (
                          filteredTenants.map((tenant) => (
                            <div key={tenant.id} className="space-y-3 p-4">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => setDrawerTenantId(tenant.id)}
                                    className="block min-h-11 w-full text-left"
                                  >
                                  <span className="flex flex-wrap items-center gap-2">
                                    <span className="num rounded-md bg-group px-2 py-0.5 text-xs font-bold text-forest">
                                      {tenant.unitNumber}
                                    </span>
                                    <span className="truncate text-xs font-semibold text-slate-600">
                                      {formatPlotName(tenant.plotName)}
                                    </span>
                                  </span>
                                  <span className="mt-1 block text-base font-bold text-slate-900">
                                    {tenant.fullName}
                                  </span>
                                  </button>
                                  {tenant.phone ? (
                                    <p className="num text-xs text-slate-500">
                                      {formatPhoneDisplay(tenant.phone)}
                                    </p>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingTenant(tenant);
                                        setTenantModalVacant(false);
                                        setTenantModalOpen(true);
                                      }}
                                      className="mt-0.5 inline-flex items-center gap-0.5 text-xs font-semibold text-accent"
                                    >
                                      <Plus className="h-3 w-3" />
                                      Add phone
                                    </button>
                                  )}
                                </div>
                                {renderStatusPill(tenant)}
                              </div>

                              <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-2.5 text-xs">
                                <div>
                                  <p className="text-[10px] font-semibold text-slate-500 uppercase">
                                    Expected
                                  </p>
                                  <p className="font-numeric font-bold text-slate-800">
                                    {formatKES(tenant.expectedForPeriod)}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[10px] font-semibold text-slate-500 uppercase">
                                    Paid
                                  </p>
                                  <p className="font-numeric font-bold text-emerald-700">
                                    {formatKES(tenant.paidForPeriod)}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[10px] font-semibold text-slate-500 uppercase">
                                    Balance
                                  </p>
                                  <p
                                    className={`font-numeric font-bold ${
                                      tenant.balanceForPeriod > 0
                                        ? "text-red-600"
                                        : "text-emerald-700"
                                    }`}
                                  >
                                    {tenant.balanceForPeriod < 0 ? "CR " : ""}
                                    {formatKES(Math.abs(tenant.balanceForPeriod))}
                                  </p>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="num text-[11px] text-slate-500">
                                  {tenant.lastMpesaCode
                                    ? `M-Pesa: ${tenant.lastMpesaCode}`
                                    : "No M-Pesa ref yet"}
                                  {(tenant.createdByName || tenant.approvedByName) && (
                                    <span className="ml-1.5 text-[9.5px] text-slate-400">
                                      {tenant.createdByName
                                        ? `· Created by ${tenant.createdByName}`
                                        : ""}
                                      {tenant.approvedByName
                                        ? ` · Approved by ${tenant.approvedByName}`
                                        : ""}
                                    </span>
                                  )}
                                </span>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {latestPaymentOf(tenant) && (
                                    <a
                                      href={thermalReceiptHref(latestPaymentOf(tenant)!.id)}
                                      target="_blank"
                                      rel="noopener"
                                      title="80mm Thermal Receipt"
                                      aria-label={`80mm thermal receipt for ${tenant.fullName}`}
                                      className="tap-target inline-flex items-center gap-1 rounded-lg border border-hairline bg-card px-2.5 py-1.5 text-xs font-bold text-forest"
                                    >
                                      <Printer className="h-3.5 w-3.5" />
                                      80mm
                                    </a>
                                  )}
                                  {tenant.paidForPeriod > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openLatestReceiptForTenant(tenant)
                                      }
                                      className="tap-target inline-flex items-center gap-1 rounded-lg border border-hairline bg-card px-2.5 py-1.5 text-xs font-bold text-forest"
                                    >
                                      <Receipt className="h-3.5 w-3.5" />
                                      Receipt
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setMessagingTarget({
                                        tenant,
                                        mode:
                                          tenant.balanceForPeriod <= 0
                                            ? "thank_you"
                                            : "reminder",
                                      })
                                    }
                                    className="rounded-lg border border-amber-200 bg-amber-50 p-1.5 text-amber-800"
                                  >
                                    <MessageSquare className="h-3.5 w-3.5" />
                                  </button>
                                  {tenant.balanceForPeriod > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openQuickPaymentForTenant(tenant.id)
                                      }
                                      className="tap-target inline-flex items-center gap-1 rounded-lg bg-forest px-3 py-1.5 text-xs font-bold text-white"
                                    >
                                      <Smartphone className="h-3.5 w-3.5" />
                                      Pay
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </section>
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
                        onSplit={canManageLedger ? setEditPayment : undefined}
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
                                            onClick={() => setEditPayment(pay)}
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
                    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
                      <div className="border-b border-slate-200 px-5 py-3">
                        <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
                          <Droplets className="h-4 w-4 text-sky-600" />
                          Water accounts — every tenant, own meter
                        </h3>
                        <p className="text-xs text-slate-500">
                          Update a bill or send a reminder per unit from the tenant
                          list; arrears badges appear automatically.
                        </p>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                            <tr>
                              <th className="px-5 py-2.5">Unit</th>
                              <th className="px-4 py-2.5">Tenant</th>
                              <th className="px-4 py-2.5">Property</th>
                              <th className="px-4 py-2.5 text-right">Current bill</th>
                              <th className="px-4 py-2.5 text-right">Arrears</th>
                              <th className="px-4 py-2.5 text-right">Total due</th>
                              <th className="px-5 py-2.5 text-right">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {waterTenants.map((tenant) => (
                              <tr key={tenant.id} className="hover:bg-slate-50/70">
                                <td className="font-numeric px-5 py-2.5 font-bold text-slate-900">
                                  {tenant.unitNumber}
                                </td>
                                <td className="px-4 py-2.5 font-semibold text-slate-800">
                                  {tenant.fullName}
                                </td>
                                <td className="px-4 py-2.5 text-slate-600">
                                  {formatPlotName(tenant.plotName)}
                                </td>
                                <td className="font-numeric px-4 py-2.5 text-right text-slate-700">
                                  {formatKES(tenant.currentWaterBill)}
                                </td>
                                <td className="font-numeric px-4 py-2.5 text-right font-bold text-amber-700">
                                  {tenant.waterArrears > 0
                                    ? formatKES(tenant.waterArrears)
                                    : "—"}
                                </td>
                                <td className="font-numeric px-4 py-2.5 text-right font-extrabold text-slate-900">
                                  {formatKES(
                                    tenant.currentWaterBill + tenant.waterArrears
                                  )}
                                </td>
                                <td className="px-5 py-2.5 text-right">
                                  <WaterBillButton
                                    tenant={tenant}
                                    onOpen={setWaterTarget}
                                  />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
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
                  <SettingsSection
                    agency={workspace.agency}
                    agenciesList={workspace.agenciesList}
                    onSwitchAgency={(id) => void handleSwitchAgency(id)}
                    onOpenNewAgencyModal={() => setSaasModalOpen(true)}
                    onSaveAgency={handleSaveAgencySettings}
                  />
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
          <MobileNav
            active={activeTab}
            groups={visibleSections}
            onSelect={(id) => setActiveTab(id as ActiveTab)}
            onRecordPayment={() => {
              setPaymentTargetTenantId(undefined);
              setPaymentModalOpen(true);
            }}
          >
            <div className="mt-4 grid grid-cols-2 gap-2 border-t border-hairline pt-4">
              {(["caretaker", "landlord", "tenant"] as const).map((role) => (
                <button
                  key={role}
                  type="button"
                  onClick={() => setViewRole(role)}
                  className="min-h-12 rounded-lg border border-hairline px-3 text-left text-sm font-semibold text-slate-800 capitalize"
                >
                  {role} view
                </button>
              ))}
              <a
                href="/settings/account"
                className="inline-flex min-h-12 items-center rounded-lg border border-hairline px-3 text-sm font-semibold text-slate-800"
              >
                My account
              </a>
            </div>
          </MobileNav>
        )}
      </div>

      {/* ==================== MODALS (outside app-shell-root for crisp printing!) ==================== */}
      <RecordPaymentModal
        open={paymentModalOpen}
        onClose={() => setPaymentModalOpen(false)}
        tenants={workspace.tenants}
        defaultTenantId={paymentTargetTenantId}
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
          period={billingPeriod}
          canManage={canManageLedger}
          sendingLink={sendingLinkId === drawerTenant.id}
          onClose={closeDrawer}
          onChanged={async () => {
            await fetchWorkspace(billingPeriod);
          }}
          onRecordPayment={() => openQuickPaymentForTenant(drawerTenant.id)}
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
          onSplit={setEditPayment}
          onVoid={setVoidTarget}
          onSendLink={() => void handleResendPortalLink(drawerTenant)}
          onManageLinks={() => {
            setDrawerTenantId("");
            setActiveTab("portallinks");
          }}
        />
      )}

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
        className="no-print fixed right-4 bottom-36 z-[60] flex flex-col gap-2 lg:bottom-5"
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
