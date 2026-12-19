"use client";

import React, { useEffect, useState } from "react";
import {
  X,
  Printer,
  FileText,
  CheckCircle2,
  Stamp,
  Upload,
  Copy,
  Check,
  History,
  Download,
  ExternalLink,
  AlertCircle,
  Lock,
  Camera,
  ShieldCheck,
} from "lucide-react";
import type {
  Agency,
  AgreementItem,
  HouseInspectionItem,
  PlotSummary,
  TenantLedgerItem,
  ViewRole,
} from "@/lib/types";
import { formatKES, formatPlotName, formatShortDate } from "@/lib/format";
import { INSPECTION_CONDITION_META } from "@/lib/agreement-template";
import { BrandLogo } from "./BrandLogo";
import { OfficialStamp } from "./OfficialStamp";
import { AgentSignature } from "./AgentSignature";
import { InspectionSection } from "./InspectionSection";
import { PLATFORM_CREDIT } from "./ComplianceFooter";

interface AgreementPrintModalProps {
  open: boolean;
  onClose: () => void;
  agency: Agency;
  agreement: AgreementItem | null;
  tenant: TenantLedgerItem | null;
  plot: PlotSummary | null;
  tenants?: TenantLedgerItem[];
  agreements?: AgreementItem[];
  inspections?: HouseInspectionItem[];
  activeRole?: ViewRole;
  onRefresh?: () => Promise<void>;
  onToast?: (type: "success" | "error" | "info", text: string) => void;
  onWorkflowAction?: (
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
  ) => Promise<void>;
}

export function AgreementPrintModal(props: AgreementPrintModalProps) {
  if (!props.open || !props.agreement) return null;
  return (
    <AgreementPrintModalInner
      key={props.agreement.id}
      {...props}
      agreement={props.agreement}
    />
  );
}

function AgreementPrintModalInner({
  onClose,
  agency,
  agreement,
  tenant,
  plot,
  tenants = [],
  agreements = [],
  inspections = [],
  activeRole = "admin",
  onRefresh,
  onToast,
  onWorkflowAction,
}: Omit<AgreementPrintModalProps, "agreement"> & { agreement: AgreementItem }) {
  const [modalTab, setModalTab] = useState<"agreement" | "inspection">(
    "agreement"
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [signerName, setSignerName] = useState(agreement.tenantName || "");
  const [uploadName, setUploadName] = useState("");
  const [uploadDataUrl, setUploadDataUrl] = useState("");
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    const cleanup = () => document.body.classList.remove("printing-document");
    window.addEventListener("afterprint", cleanup);
    return () => {
      cleanup();
      window.removeEventListener("afterprint", cleanup);
    };
  }, []);

  const isLocked = Boolean(
    agreement.isLocked || agreement.workflowStage === "executed"
  );

  const linkedInspection =
    inspections.find(
      (i) =>
        i.agreementId === agreement.id || i.tenantId === agreement.tenantId
    ) ?? null;

  const moveInPhotoCount =
    linkedInspection?.photos.filter((p) => p.phase === "move_in").length ?? 0;
  const moveOutPhotoCount =
    linkedInspection?.photos.filter((p) => p.phase === "move_out").length ?? 0;

  const signingUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/sign/agreement/${agreement.signToken}`
      : `/sign/agreement/${agreement.signToken}`;

  const handlePrint = () => {
    setModalTab("agreement");
    setTimeout(() => {
      document.body.classList.add("printing-document");
      window.print();
      setTimeout(
        () => document.body.classList.remove("printing-document"),
        500
      );
    }, 60);
  };

  const handleCopySignLink = async () => {
    try {
      await navigator.clipboard.writeText(signingUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // ignore
    }
  };

  const runAction = async (
    payload: Parameters<
      NonNullable<AgreementPrintModalProps["onWorkflowAction"]>
    >[1]
  ) => {
    if (!onWorkflowAction) return;
    setBusy(true);
    setError(null);
    try {
      await onWorkflowAction(agreement.id, payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(false);
    }
  };

  const handleOfflineUpload = (file: File | undefined) => {
    if (!file) return;
    setUploadName(file.name);
    const reader = new FileReader();
    reader.onload = () => setUploadDataUrl(String(reader.result || ""));
    reader.readAsDataURL(file);
  };

  const step1Done =
    !agreement.requiresCaretakerApproval ||
    Boolean(agreement.caretakerApprovedAt);
  const step2Done = Boolean(agreement.agentStampedAt);
  const step3Done = Boolean(agreement.landlordStampedAt);
  const step4Done = isLocked || Boolean(agreement.tenantSignedAt);

  const canCaretakerApprove =
    !isLocked &&
    (activeRole === "caretaker" || activeRole === "admin") &&
    agreement.requiresCaretakerApproval &&
    !agreement.caretakerApprovedAt;

  const canAgentStamp =
    !isLocked && activeRole === "admin" && step1Done && !agreement.agentStampedAt;

  const canLandlordStamp =
    !isLocked &&
    (activeRole === "landlord" || activeRole === "admin") &&
    step2Done &&
    !agreement.landlordStampedAt;

  const canTenantSign =
    !isLocked &&
    (activeRole === "tenant" || activeRole === "admin") &&
    step3Done &&
    !step4Done;

  return (
    <div
      className="print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px] sm:p-6"
      role="dialog"
      aria-modal="true"
    >
      <div className="print-modal-card max-h-[94vh] w-full max-w-4xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
        {/* Top Action Bar */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            {isLocked ? (
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-900 text-white">
                <Lock className="h-4 w-4" />
              </div>
            ) : (
              <FileText className="h-5 w-5 text-emerald-800" />
            )}
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">
                  Tenancy Agreement · v{agreement.version}
                </h2>
                {isLocked && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-900 px-2.5 py-0.5 text-[10px] font-extrabold text-white uppercase">
                    <Lock className="h-2.5 w-2.5" />
                    Signed & Locked (Immutable)
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                {formatPlotName(agreement.plotName)} — Unit {agreement.unitNumber} (
                {agreement.tenantName})
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopySignLink()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              {copiedLink ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  Link Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Tenant Sign Link
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => setShowHistory((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <History className="h-3.5 w-3.5" />
              Versions ({agreement.versionHistory.length || 1})
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-2 rounded-xl bg-[#064E3B] px-4 py-2 text-xs font-bold text-white transition hover:bg-[#047857]"
            >
              <Printer className="h-4 w-4" />
              Print / PDF Copy
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Sub-Tabs inside Agreement Modal: Agreement vs Move-In/Move-Out Inspection Photos */}
        <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-6 py-2.5">
          <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-bold">
            <button
              type="button"
              onClick={() => setModalTab("agreement")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 transition ${
                modalTab === "agreement"
                  ? "bg-[#064E3B] text-white shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              Tenancy Agreement & Stamps
            </button>
            <button
              type="button"
              onClick={() => setModalTab("inspection")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 transition ${
                modalTab === "inspection"
                  ? "bg-[#064E3B] text-white shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Camera className="h-3.5 w-3.5" />
              Move-In / Move-Out Photos ({moveInPhotoCount} in ·{" "}
              {moveOutPhotoCount} out)
            </button>
          </div>

          {isLocked && (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-800">
              <ShieldCheck className="h-4 w-4" />
              Locked{" "}
              {agreement.lockedAt
                ? `on ${formatShortDate(agreement.lockedAt)}`
                : "Permanently"}
            </span>
          )}
        </div>

        {/* TAB B: Embedded Move-In vs. Move-Out Inspection Photos */}
        {modalTab === "inspection" && (
          <div className="p-6">
            <InspectionSection
              agency={agency}
              tenants={tenants.length > 0 ? tenants : tenant ? [tenant] : []}
              agreements={
                agreements.length > 0 ? agreements : [agreement]
              }
              inspections={inspections}
              activeRole={activeRole}
              lockedTenantId={agreement.tenantId}
              linkedAgreementId={agreement.id}
              embedded
              onRefresh={onRefresh ?? (async () => {})}
              onToast={onToast ?? (() => {})}
            />
          </div>
        )}

        {/* TAB A: Agreement Workflow + Printable Document */}
        {modalTab === "agreement" && (
          <>
            {/* Interactive 4-Step Approval & Signing Bar (non-printing) */}
            <div className="no-print space-y-3 border-b border-slate-200 bg-slate-50/90 px-6 py-4">
              {isLocked && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-950">
                  <div className="flex items-center gap-2">
                    <Lock className="h-4 w-4 shrink-0 text-emerald-700" />
                    <span>
                      <strong>Signed & Locked (Immutable):</strong> Agreement
                      text, policy figures, stamps, tenant signature, and
                      attached Move-In photos are permanently protected from
                      edits or deletion.
                    </span>
                  </div>
                  <span className="font-numeric text-[11px] font-bold text-emerald-800">
                    {agreement.lockedAt
                      ? formatShortDate(agreement.lockedAt)
                      : formatShortDate(agreement.signedAt)}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  {
                    step: "1. Caretaker",
                    done: step1Done,
                    detail: agreement.requiresCaretakerApproval
                      ? agreement.caretakerApprovedAt
                        ? `Approved ${formatShortDate(agreement.caretakerApprovedAt)}`
                        : "Pending Approval"
                      : "Not Assigned (Auto)",
                  },
                  {
                    step: "2. Agent Stamp",
                    done: step2Done,
                    detail: agreement.agentStampedAt
                      ? `Stamped ${formatShortDate(agreement.agentStampedAt)}`
                      : "Awaiting Agent",
                  },
                  {
                    step: "3. Landlord Stamp",
                    done: step3Done,
                    detail: agreement.landlordStampedAt
                      ? `Stamped ${formatShortDate(agreement.landlordStampedAt)}`
                      : "Awaiting Landlord",
                  },
                  {
                    step: "4. Tenant Sign",
                    done: step4Done,
                    detail: step4Done
                      ? `Signed & Locked (${agreement.tenantSignMethod || "online"})`
                      : "Online / Upload",
                  },
                ].map((item) => (
                  <div
                    key={item.step}
                    className={`rounded-xl border px-3 py-2 text-xs ${
                      item.done
                        ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                        : "border-slate-200 bg-white text-slate-600"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-bold">
                      <CheckCircle2
                        className={`h-3.5 w-3.5 ${
                          item.done ? "text-emerald-600" : "text-slate-300"
                        }`}
                      />
                      <span>{item.step}</span>
                    </div>
                    <p className="mt-0.5 truncate text-[10px] opacity-80">
                      {item.detail}
                    </p>
                  </div>
                ))}
              </div>

              {error && (
                <div className="flex items-center gap-2 rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {/* Contextual Workflow Action Controls */}
              {onWorkflowAction && (
                <div className="flex flex-wrap items-center gap-2">
                  {canCaretakerApprove && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction({
                          action: "caretaker_approve",
                          actorName:
                            plot?.caretakerName ||
                            agreement.caretakerName ||
                            "Assigned Caretaker",
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Step 1: Approve as Caretaker
                    </button>
                  )}

                  {canAgentStamp && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction({
                          action: "agent_stamp",
                          actorName: `${agency.name} Official Agent`,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#047857] disabled:opacity-60"
                    >
                      <Stamp className="h-3.5 w-3.5" />
                      Step 2: Apply Official Agent Stamp
                    </button>
                  )}

                  {canLandlordStamp && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction({
                          action: "landlord_stamp",
                          actorName:
                            plot?.landlordName ||
                            agreement.landlordName ||
                            "Landlord",
                          landlordStampLabel: "LANDLORD APPROVED & STAMPED",
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-amber-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-amber-800 disabled:opacity-60"
                    >
                      <Stamp className="h-3.5 w-3.5" />
                      Step 3: Apply Landlord Approved Stamp
                    </button>
                  )}

                  <a
                    href={`/sign/agreement/${agreement.signToken}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Public Signing Page
                  </a>
                </div>
              )}

              {/* Step 4: Tenant Online Sign or Offline Upload */}
              {canTenantSign && onWorkflowAction && (
                <div className="space-y-3 rounded-xl border border-emerald-200 bg-white p-3.5 text-xs">
                  <p className="font-bold text-emerald-950">
                    Step 4: Tenant Execution — Sign Online OR Upload Offline
                    Signed Copy (Permanently Locks Agreement & Move-In Photos)
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={signerName}
                      onChange={(e) => setSignerName(e.target.value)}
                      placeholder="Tenant full name"
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold"
                    />
                    <button
                      type="button"
                      disabled={busy || !signerName.trim()}
                      onClick={() =>
                        void runAction({
                          action: "tenant_sign_online",
                          tenantSignatureName: signerName.trim(),
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#047857] disabled:opacity-50"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      Sign Online & Lock
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5">
                    <input
                      type="file"
                      accept="application/pdf,image/*"
                      onChange={(e) => handleOfflineUpload(e.target.files?.[0])}
                      className="text-[11px]"
                    />
                    {uploadDataUrl && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction({
                            action: "tenant_upload_signed",
                            tenantSignatureName:
                              signerName.trim() || agreement.tenantName,
                            signedFileName: uploadName,
                            signedFileUrl: uploadDataUrl,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        Attach Signed File & Lock ({uploadName})
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Uploaded Signed File Download */}
              {agreement.signedFileUrl && (
                <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs">
                  <span className="font-semibold text-emerald-950">
                    Attached Offline Signed Copy:{" "}
                    <strong>{agreement.signedFileName}</strong>
                  </span>
                  <a
                    href={agreement.signedFileUrl}
                    download={agreement.signedFileName || "signed-agreement.pdf"}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-900 px-3 py-1.5 font-bold text-white"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download File
                  </a>
                </div>
              )}

              {/* Version History Drawer */}
              {showHistory && (
                <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3 text-xs">
                  <p className="font-bold text-slate-800">
                    Agreement Version & Audit History
                  </p>
                  {agreement.versionHistory.length === 0 ? (
                    <p className="text-slate-400">
                      Version 1 — Initial lease record.
                    </p>
                  ) : (
                    agreement.versionHistory.map((v, i) => (
                      <div
                        key={`${v.version}-${i}`}
                        className="flex items-start justify-between gap-2 border-t border-slate-100 pt-1.5"
                      >
                        <div>
                          <span className="font-numeric font-bold text-emerald-800">
                            v{v.version}
                          </span>{" "}
                          · <strong>{v.updatedBy}</strong> — {v.note}
                        </div>
                        <span className="shrink-0 text-[10px] text-slate-400">
                          {formatShortDate(v.updatedAt)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Printable Document Body */}
            <div className="printable-sheet space-y-6 p-6 sm:p-10">
              {/* Header */}
              <div className="flex flex-col justify-between gap-4 border-b-2 border-[#064E3B] pb-5 sm:flex-row sm:items-start">
                <div className="flex items-center gap-3.5">
                  <BrandLogo agency={agency} baseSizePx={54} />
                  <div>
                    <h3 className="text-xl font-extrabold text-[#064E3B]">
                      {agency.name}
                    </h3>
                    {agency.displayName && (
                      <p className="text-xs font-bold text-amber-700">
                        {agency.displayName}
                      </p>
                    )}
                    <p className="text-xs text-slate-500">
                      {agency.address} · {agency.phone}
                    </p>
                  </div>
                </div>
                <div className="text-left sm:text-right">
                  <span className="inline-block rounded-full bg-emerald-900 px-3 py-1 text-[11px] font-bold tracking-wider text-white uppercase">
                    RESIDENTIAL TENANCY AGREEMENT
                  </span>
                  <p className="font-numeric mt-1.5 text-xs font-bold text-slate-700">
                    Ref: {agreement.id.toUpperCase()} · v{agreement.version}
                  </p>
                  <p className="text-xs text-slate-500">
                    Agreement Date:{" "}
                    <strong>
                      {formatShortDate(
                        agreement.agreementDate || agreement.startDate
                      )}
                    </strong>
                  </p>
                  {isLocked && (
                    <p className="mt-0.5 text-[10px] font-extrabold text-emerald-800 uppercase">
                      ✓ SIGNED & LOCKED (IMMUTABLE)
                    </p>
                  )}
                </div>
              </div>

              {/* Parties & Premises */}
              <div className="grid grid-cols-1 gap-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-5 text-xs sm:grid-cols-2">
                <div>
                  <p className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                    Landlord / Managing Agent
                  </p>
                  <p className="mt-1 text-sm font-bold text-slate-900">
                    {plot?.landlordName ||
                      agreement.landlordName ||
                      "Benedict Nyatangi"}
                  </p>
                  <p className="text-slate-600">
                    Managed by {agency.name} ({agency.displayName})
                  </p>
                  {(plot?.caretakerName || agreement.caretakerName) && (
                    <p className="text-slate-500">
                      Caretaker:{" "}
                      {plot?.caretakerName || agreement.caretakerName}
                    </p>
                  )}
                </div>

                <div>
                  <p className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                    Tenant & Demised Unit
                  </p>
                  <p className="mt-1 text-sm font-bold text-slate-900">
                    {agreement.tenantName}
                  </p>
                  <p className="font-numeric text-slate-600">
                    {tenant?.phone || "Phone on file"}
                    {tenant?.idNumber ? ` · ID: ${tenant.idNumber}` : ""}
                  </p>
                  <p className="font-semibold text-emerald-900">
                    {formatPlotName(agreement.plotName)} — Unit {agreement.unitNumber}
                  </p>
                </div>
              </div>

              {/* Structured Financial & Policy Summary Grid */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-200 p-3">
                  <p className="text-[10px] font-bold text-slate-400 uppercase">
                    Monthly Rent
                  </p>
                  <p className="font-numeric mt-1 text-sm font-extrabold text-slate-900">
                    {formatKES(agreement.monthlyRent, agency.currency)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-3">
                  <p className="text-[10px] font-bold text-slate-400 uppercase">
                    Security Deposit
                  </p>
                  <p className="font-numeric mt-1 text-sm font-extrabold text-slate-900">
                    {formatKES(agreement.depositAmount, agency.currency)}
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3">
                  <p className="text-[10px] font-bold text-emerald-800 uppercase">
                    Agreement Fee
                  </p>
                  <p className="font-numeric mt-1 text-sm font-extrabold text-emerald-950">
                    {formatKES(agreement.agreementFee ?? 1000, agency.currency)}
                  </p>
                </div>
                <div className="rounded-xl border border-red-200 bg-red-50/50 p-3">
                  <p className="text-[10px] font-bold text-red-700 uppercase">
                    Lockout Penalty
                  </p>
                  <p className="font-numeric mt-1 text-sm font-extrabold text-red-800">
                    {formatKES(
                      agreement.lockoutPenalty ?? 1000,
                      agency.currency
                    )}
                  </p>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3">
                  <p className="text-[10px] font-bold text-amber-900 uppercase">
                    Rent Due Cutoff
                  </p>
                  <p className="mt-1 text-xs font-extrabold text-amber-950">
                    {agreement.rentDueDay || 10}th @{" "}
                    {agreement.rentDueTime || "5:00 PM"}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-3">
                  <p className="text-[10px] font-bold text-slate-400 uppercase">
                    Vacate Notice
                  </p>
                  <p className="mt-1 text-xs font-bold text-slate-900">
                    {agreement.noticePeriodDays || 30} Days Written
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-3">
                  <p className="text-[10px] font-bold text-slate-400 uppercase">
                    Start Date
                  </p>
                  <p className="mt-1 text-xs font-bold text-slate-900">
                    {formatShortDate(agreement.startDate)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-3">
                  <p className="text-[10px] font-bold text-slate-400 uppercase">
                    End / Renewal
                  </p>
                  <p className="mt-1 text-xs font-bold text-slate-900">
                    {agreement.endDate
                      ? formatShortDate(agreement.endDate)
                      : "Periodic Monthly"}
                  </p>
                </div>
              </div>

              {/* Terms & Clauses */}
              <div className="space-y-2 rounded-2xl border border-slate-200 p-5">
                <h4 className="text-xs font-extrabold tracking-wider text-slate-700 uppercase">
                  Tenancy Terms, Payment Schedule & Policies
                </h4>
                <p className="text-xs leading-relaxed whitespace-pre-wrap text-slate-700">
                  {agreement.terms ||
                    `Standard residential tenancy terms managed by ${agency.name}.`}
                </p>
                <div className="mt-3 rounded-xl bg-emerald-50/70 p-3 text-xs text-emerald-950">
                  <strong>Official Payment Channel:</strong> M-Pesa Paybill{" "}
                  <span className="font-numeric font-bold">
                    {agency.paybillNumber}
                  </span>{" "}
                  · Account:{" "}
                  <span className="font-numeric font-bold">
                    {agency.accountPrefix}-{agreement.unitNumber}
                  </span>
                </div>
              </div>

              {/* Attached Move-In / Move-Out Inspection Photo Summary (Included in Printable Agreement) */}
              {linkedInspection && linkedInspection.photos.length > 0 && (
                <div className="space-y-3 rounded-2xl border border-slate-200 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-extrabold tracking-wider text-slate-700 uppercase">
                      Attached House Condition Inspection Photos (
                      {moveInPhotoCount} Move-In · {moveOutPhotoCount} Move-Out)
                    </h4>
                    {linkedInspection.moveInLocked && (
                      <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-900 uppercase">
                        Move-In Record Locked
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {linkedInspection.photos.slice(0, 6).map((photo) => (
                      <div
                        key={photo.id}
                        className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50"
                      >
                        <img
                          src={photo.photoUrl}
                          alt={photo.areaLabel}
                          className="h-24 w-full object-cover"
                        />
                        <div className="p-2 text-[10px]">
                          <p className="font-bold text-slate-900">
                            {photo.areaLabel} (
                            {photo.phase === "move_in" ? "Move-In" : "Move-Out"})
                          </p>
                          <span
                            className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[9px] font-bold ${
                              INSPECTION_CONDITION_META[photo.conditionStatus]
                                .badgeClass
                            }`}
                          >
                            {
                              INSPECTION_CONDITION_META[photo.conditionStatus]
                                .label
                            }
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Multi-Party Approval, Stamping & Signatures Block */}
              <div className="grid grid-cols-1 gap-5 border-t border-slate-200 pt-6 sm:grid-cols-3">
                <div className="space-y-4">
                  <div>
                    <p className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                      Caretaker Verification
                    </p>
                    <p className="mt-1 text-xs font-bold text-slate-800">
                      {agreement.caretakerApprovedAt
                        ? `Approved by ${agreement.caretakerApprovedBy}`
                        : agreement.requiresCaretakerApproval
                        ? "Pending Caretaker Approval"
                        : "Direct Agency Lease"}
                    </p>
                    {agreement.caretakerApprovedAt && (
                      <p className="text-[10px] text-slate-500">
                        Date: {formatShortDate(agreement.caretakerApprovedAt)}
                      </p>
                    )}
                  </div>

                  <div>
                    <p className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                      Tenant Signature
                    </p>
                    {agreement.tenantSignatureData ? (
                      <img
                        src={agreement.tenantSignatureData}
                        alt="Tenant Signature"
                        className="mt-1 h-12 max-w-[170px] rounded border border-slate-200 object-contain p-1"
                      />
                    ) : (
                      <div className="mt-2 h-8 border-b border-slate-400" />
                    )}
                    <p className="mt-1 text-xs font-bold text-slate-900">
                      {agreement.tenantSignatureName || agreement.tenantName}
                    </p>
                    <p className="text-[10px] text-slate-500">
                      {agreement.tenantSignedAt
                        ? `Signed (${agreement.tenantSignMethod || "online"}) on ${formatShortDate(agreement.tenantSignedAt)}`
                        : "Awaiting Tenant Signature"}
                    </p>
                  </div>
                </div>

                {/* Agent Official Stamp */}
                <div className="flex flex-col items-center justify-center rounded-xl border border-emerald-100 bg-emerald-50/30 p-3 text-center">
                  <p className="mb-2 text-[10px] font-bold tracking-wider text-emerald-800 uppercase">
                    Agent Official Stamp
                  </p>
                  {agreement.agentStampedAt || step4Done ? (
                    <div className="flex flex-col items-center gap-2">
                      <OfficialStamp
                        config={agency}
                        overrideFooter="AGENT APPROVED"
                        dateText={formatShortDate(
                          agreement.agentStampedAt ||
                            agreement.signedAt ||
                            agreement.startDate
                        )}
                        compact
                      />
                      <AgentSignature agency={agency} compact />
                    </div>
                  ) : (
                    <p className="py-6 text-xs text-slate-400">
                      Pending Agent Stamp
                    </p>
                  )}
                </div>

                {/* Landlord Approved Stamp */}
                <div className="flex flex-col items-center justify-center rounded-xl border border-amber-100 bg-amber-50/30 p-3 text-center">
                  <p className="mb-2 text-[10px] font-bold tracking-wider text-amber-900 uppercase">
                    Landlord Approved Stamp
                  </p>
                  {agreement.landlordStampedAt || step4Done ? (
                    <OfficialStamp
                      config={{
                        ...agency,
                        stampTitle: (
                          plot?.landlordName ||
                          agreement.landlordName ||
                          "LANDLORD"
                        ).toUpperCase(),
                        stampSubtitle: "PROPERTY OWNER • APPROVED",
                        stampColor: "#92400E",
                        stampBorderStyle: "rectangle-double",
                      }}
                      overrideFooter={
                        agreement.landlordStampLabel || "LANDLORD APPROVED"
                      }
                      dateText={formatShortDate(
                        agreement.landlordStampedAt ||
                          agreement.signedAt ||
                          agreement.startDate
                      )}
                      compact
                    />
                  ) : (
                    <p className="py-6 text-xs text-slate-400">
                      Pending Landlord Stamp
                    </p>
                  )}
                </div>
              </div>

              {/* Locked platform credit — bottom footer margin, below the
                  agency's own compliance block and signature stamps. */}
              <p className="powered-by mt-3 border-t border-slate-200 pt-2 text-center text-[9.5px] font-semibold text-slate-400">
                {PLATFORM_CREDIT.label}
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
