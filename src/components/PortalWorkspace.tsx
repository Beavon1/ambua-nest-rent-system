"use client";

import React, { useCallback, useMemo, useState } from "react";
import type {
  AgreementItem,
  PaymentItem,
  PlotSummary,
  SessionInfo,
  TenantLedgerItem,
  WorkspacePayload,
} from "@/lib/types";
import { buildWhatsAppLink, formatPeriodLabel } from "@/lib/format";
import { LandlordPortalView } from "./LandlordPortalView";
import { CaretakerPortalView } from "./CaretakerPortalView";
import { TenantPortalView } from "./TenantPortalView";
import { LandlordStatementModal } from "./LandlordStatementModal";
import { AgreementPrintModal } from "./AgreementPrintModal";
import { ReceiptModal } from "./ReceiptModal";
import { PortalShell } from "./PortalShell";

type PortalRole = "landlord" | "caretaker" | "tenant";

interface PortalWorkspaceProps {
  session: SessionInfo;
  initialWorkspace: WorkspacePayload;
  portalRole: PortalRole;
}

interface Toast {
  id: string;
  type: "success" | "error" | "info";
  text: string;
}

export function PortalWorkspace({
  session,
  initialWorkspace,
  portalRole,
}: PortalWorkspaceProps) {
  const [workspace, setWorkspace] = useState<WorkspacePayload>(initialWorkspace);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [statementPlot, setStatementPlot] = useState<PlotSummary | null>(null);
  const [printAgreementId, setPrintAgreementId] = useState<string | null>(null);
  const [receiptTarget, setReceiptTarget] = useState<{
    payment: PaymentItem;
    tenant: TenantLedgerItem;
  } | null>(null);

  const pushToast = useCallback(
    (type: Toast["type"], text: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-2), { id, type, text }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((toast) => toast.id !== id));
      }, 6000);
    },
    []
  );

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/workspace?period=${encodeURIComponent(workspace.billingPeriod)}`,
        { cache: "no-store" }
      );
      if (res.status === 401 || res.status === 403) {
        window.location.assign("/login");
        return;
      }
      if (!res.ok) throw new Error(`Workspace error (${res.status})`);
      const data: WorkspacePayload = await res.json();
      setWorkspace(data);
    } catch (error) {
      pushToast(
        "error",
        error instanceof Error ? error.message : "Unable to refresh workspace"
      );
    }
  }, [workspace.billingPeriod, pushToast]);

  const runAgreementAction = useCallback(
    async (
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
      const res = await fetch(
        `/api/agreements/${encodeURIComponent(agreementId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || "Workflow transition failed");
      }
      pushToast(
        "success",
        `Agreement updated: ${payload.action.replace(/_/g, " ")}.`
      );
      await refresh();
    },
    [pushToast, refresh]
  );

  const messageTenant = useCallback(
    (tenant: TenantLedgerItem) => {
      const text = `Hello ${tenant.fullName}, this is ${
        workspace.agency.name
      } regarding ${tenant.plotName} · Unit ${tenant.unitNumber}. Your balance for ${formatPeriodLabel(
        workspace.billingPeriod
      )} is due. Pay via M-Pesa Paybill ${workspace.agency.paybillNumber}, Account ${
        workspace.agency.accountPrefix
      }-${tenant.unitNumber}.`;
      const link = buildWhatsAppLink(tenant.phone, text);
      if (typeof window !== "undefined") {
        window.open(link, "_blank", "noopener,noreferrer");
      }
    },
    [workspace.agency, workspace.billingPeriod]
  );

  const printAgreement = printAgreementId
    ? workspace.agreements.find((a) => a.id === printAgreementId) ?? null
    : null;
  const printAgreementTenant = printAgreement
    ? workspace.tenants.find((t) => t.id === printAgreement.tenantId) ?? null
    : null;
  const printAgreementPlot = printAgreement
    ? workspace.plots.find((p) => p.id === printAgreement.plotId) ?? null
    : null;

  const receiptPaymentsForPeriod = useMemo(() => {
    if (!receiptTarget) return [];
    return workspace.payments.filter(
      (payment) =>
        payment.tenantId === receiptTarget.tenant.id &&
        payment.billingPeriod === receiptTarget.payment.billingPeriod
    );
  }, [receiptTarget, workspace.payments]);

  return (
    <PortalShell
      session={session}
      agencyName={workspace.agency.name}
      agencyDisplayName={
        portalRole === "landlord"
          ? "Landlord portal"
          : portalRole === "caretaker"
          ? "Caretaker portal"
          : "Tenant portal"
      }
      active={portalRole}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            {session.scopeLabel}
          </p>
          <p className="truncate text-sm font-extrabold text-slate-900">
            {formatPeriodLabel(workspace.billingPeriod)} ·{" "}
            {workspace.plots.length} plot
            {workspace.plots.length === 1 ? "" : "s"} in scope
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-[11px] font-bold text-slate-700 transition hover:bg-slate-50"
        >
          Refresh
        </button>
      </div>

      {portalRole === "landlord" && (
        <LandlordPortalView
          workspace={workspace}
          billingPeriod={workspace.billingPeriod}
          onOpenStatement={(plot) => setStatementPlot(plot)}
          onOpenAgreement={(agreement: AgreementItem) =>
            setPrintAgreementId(agreement.id)
          }
          onOpenReceipt={(payment: PaymentItem) => {
            const tenant =
              workspace.tenants.find((t) => t.id === payment.tenantId) ?? null;
            if (tenant) setReceiptTarget({ payment, tenant });
          }}
          onRefresh={refresh}
          onToast={pushToast}
        />
      )}

      {portalRole === "caretaker" && (
        <CaretakerPortalView
          workspace={workspace}
          billingPeriod={workspace.billingPeriod}
          onRefresh={refresh}
          onOpenAgreement={(agreement: AgreementItem) =>
            setPrintAgreementId(agreement.id)
          }
          onMessageTenant={messageTenant}
          onToast={pushToast}
        />
      )}

      {portalRole === "tenant" && (
        <TenantPortalView
          workspace={workspace}
          billingPeriod={workspace.billingPeriod}
          onOpenReceipt={(payment: PaymentItem, tenant: TenantLedgerItem) =>
            setReceiptTarget({ payment, tenant })
          }
          onOpenAgreement={(agreement: AgreementItem) =>
            setPrintAgreementId(agreement.id)
          }
          onRefresh={refresh}
          onToast={pushToast}
        />
      )}

      <LandlordStatementModal
        open={Boolean(statementPlot)}
        onClose={() => setStatementPlot(null)}
        agency={workspace.agency}
        plot={statementPlot}
        tenants={workspace.tenants}
        billingPeriod={workspace.billingPeriod}
        remittances={workspace.remittances}
        readOnly
      />

      <AgreementPrintModal
        open={Boolean(printAgreement)}
        onClose={() => setPrintAgreementId(null)}
        agency={workspace.agency}
        agreement={printAgreement}
        tenant={printAgreementTenant}
        plot={printAgreementPlot}
        tenants={workspace.tenants}
        agreements={workspace.agreements}
        inspections={workspace.inspections}
        activeRole={session.role}
        onRefresh={refresh}
        onToast={pushToast}
        onWorkflowAction={runAgreementAction}
      />

      <ReceiptModal
        open={Boolean(receiptTarget)}
        onClose={() => setReceiptTarget(null)}
        agency={workspace.agency}
        payment={receiptTarget?.payment ?? null}
        tenant={receiptTarget?.tenant ?? null}
        allPaymentsForTenantPeriod={receiptPaymentsForPeriod}
        onRefresh={refresh}
        onToast={pushToast}
      />

      <div
        aria-live="polite"
        className="no-print pointer-events-none fixed bottom-4 left-1/2 z-50 flex w-full max-w-md -translate-x-1/2 flex-col gap-2 px-3"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`pointer-events-auto rounded-xl border px-3 py-2 text-[11px] font-semibold shadow-lg ${
              toast.type === "success"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : toast.type === "error"
                ? "border-rose-200 bg-rose-50 text-rose-900"
                : "border-slate-200 bg-white text-slate-800"
            }`}
          >
            {toast.text}
          </div>
        ))}
      </div>
    </PortalShell>
  );
}
