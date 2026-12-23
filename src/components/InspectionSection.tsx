"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  Camera,
  Upload,
  Lock,
  CheckCircle2,
  AlertTriangle,
  Trash2,
  Printer,
  Columns2,
  Save,
  Sparkles,
  Image as ImageIcon,
  ShieldCheck,
} from "lucide-react";
import type {
  Agency,
  AgreementItem,
  HouseInspectionItem,
  InspectionPhase,
  InspectionPhotoCondition,
  InspectionPhotoItem,
  TenantLedgerItem,
  ViewRole,
} from "@/lib/types";
import {
  INSPECTION_CONDITION_META,
  STANDARD_INSPECTION_AREAS,
} from "@/lib/agreement-template";
import { formatKES, formatShortDate, getTodayISO } from "@/lib/format";
import { BrandLogo } from "./BrandLogo";
import { OfficialStamp } from "./OfficialStamp";
import { buildApiHeaders } from "@/lib/role-headers";
import { compressPhoto } from "@/lib/compress-image";
import { MAX_PHOTOS } from "@/lib/submission-meta";
import { PostSigningBadge } from "./PortalConditionPhotos";

interface InspectionSectionProps {
  agency: Agency;
  tenants: TenantLedgerItem[];
  agreements: AgreementItem[];
  inspections: HouseInspectionItem[];
  activeRole: ViewRole;
  lockedTenantId?: string;
  /** Unit to open first; the user can still switch. */
  initialTenantId?: string;
  linkedAgreementId?: string;
  embedded?: boolean;
  onRefresh: () => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

export function InspectionSection(props: InspectionSectionProps) {
  const [pickedTenantId, setPickedTenantId] = useState<string>(
    props.lockedTenantId || props.initialTenantId || props.tenants[0]?.id || ""
  );

  const effectiveTenantId =
    props.lockedTenantId ||
    (props.tenants.some((t) => t.id === pickedTenantId)
      ? pickedTenantId
      : props.tenants[0]?.id || "");

  const currentTenant =
    props.tenants.find((t) => t.id === effectiveTenantId) ??
    props.tenants[0] ??
    null;

  const linkedAgreement = props.linkedAgreementId
    ? props.agreements.find((a) => a.id === props.linkedAgreementId) ?? null
    : currentTenant
    ? props.agreements.find((a) => a.tenantId === currentTenant.id) ?? null
    : null;

  const inspection = currentTenant
    ? props.inspections.find(
        (i) =>
          (linkedAgreement && i.agreementId === linkedAgreement.id) ||
          i.tenantId === currentTenant.id
      ) ?? null
    : null;

  return (
    <InspectionSectionInner
      key={`${effectiveTenantId}-${inspection?.id ?? "none"}-${inspection?.updatedAt ?? "0"}-${Boolean(linkedAgreement?.isLocked)}`}
      {...props}
      currentTenant={currentTenant}
      linkedAgreement={linkedAgreement}
      inspection={inspection}
      onSelectTenant={setPickedTenantId}
    />
  );
}

function InspectionSectionInner({
  agency,
  tenants,
  activeRole,
  lockedTenantId,
  initialTenantId,
  embedded = false,
  currentTenant,
  linkedAgreement,
  inspection,
  onSelectTenant,
  onRefresh,
  onToast,
}: InspectionSectionProps & {
  currentTenant: TenantLedgerItem | null;
  linkedAgreement: AgreementItem | null;
  inspection: HouseInspectionItem | null;
  onSelectTenant: (id: string) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const moveInLocked = Boolean(
    inspection?.moveInLocked ||
      linkedAgreement?.isLocked ||
      linkedAgreement?.workflowStage === "executed"
  );
  const moveOutLocked = Boolean(inspection?.moveOutLocked);

  const [uploadPhase, setUploadPhase] = useState<InspectionPhase>(
    moveInLocked && !moveOutLocked && !initialTenantId ? "move_out" : "move_in"
  );
  const [areaLabel, setAreaLabel] = useState<string>("Walls");
  const [customArea, setCustomArea] = useState<string>("");
  const [conditionStatus, setConditionStatus] =
    useState<InspectionPhotoCondition>("good");
  const [photoNotes, setPhotoNotes] = useState<string>("");
  const [capturedAt, setCapturedAt] = useState<string>(getTodayISO());
  const [uploading, setUploading] = useState<boolean>(false);

  const [moveInNotesDraft, setMoveInNotesDraft] = useState<string>(
    inspection?.moveInNotes ?? ""
  );
  const [moveOutNotesDraft] = useState<string>(inspection?.moveOutNotes ?? "");
  const [comparisonSummaryDraft, setComparisonSummaryDraft] = useState<string>(
    inspection?.comparisonSummary ?? ""
  );
  const [damageDeductionDraft, setDamageDeductionDraft] = useState<string>(
    String(inspection?.damageDeductionEstimate ?? 0)
  );
  const [ackBusy, setAckBusy] = useState<boolean>(false);
  const [savingNotes, setSavingNotes] = useState<boolean>(false);
  const [lockingPhase, setLockingPhase] = useState<InspectionPhase | null>(
    null
  );
  const [lightboxPhoto, setLightboxPhoto] =
    useState<InspectionPhotoItem | null>(null);

  const setSelectedTenantId = onSelectTenant;

  const photos = useMemo(() => inspection?.photos ?? [], [inspection]);
  const moveInPhotos = useMemo(
    () => photos.filter((p) => p.phase === "move_in"),
    [photos]
  );
  const moveOutPhotos = useMemo(
    () => photos.filter((p) => p.phase === "move_out"),
    [photos]
  );

  // Group all photos by Room/Area label for clean Side-by-Side Comparison
  const comparisonRows = useMemo(() => {
    const areaOrder = new Map<string, number>();
    STANDARD_INSPECTION_AREAS.forEach((a, idx) => areaOrder.set(a, idx));

    const areaSet = new Set<string>();
    photos.forEach((p) => areaSet.add(p.areaLabel));

    const sortedAreas = Array.from(areaSet).sort((a, b) => {
      const ia = areaOrder.has(a) ? areaOrder.get(a)! : 999;
      const ib = areaOrder.has(b) ? areaOrder.get(b)! : 999;
      if (ia !== ib) return ia - ib;
      return a.localeCompare(b);
    });

    return sortedAreas.map((area) => {
      const before = moveInPhotos.filter((p) => p.areaLabel === area);
      const after = moveOutPhotos.filter((p) => p.areaLabel === area);
      const maxBeforeSeverity = before.reduce(
        (m, p) => Math.max(m, INSPECTION_CONDITION_META[p.conditionStatus].severity),
        0
      );
      const maxAfterSeverity = after.reduce(
        (m, p) => Math.max(m, INSPECTION_CONDITION_META[p.conditionStatus].severity),
        0
      );
      const hasNewIssue =
        after.some(
          (p) =>
            p.conditionStatus === "damage" || p.conditionStatus === "missing"
        ) || (after.length > 0 && maxAfterSeverity > maxBeforeSeverity);

      return { area, before, after, hasNewIssue };
    });
  }, [photos, moveInPhotos, moveOutPhotos]);

  const flaggedAreasCount = comparisonRows.filter((r) => r.hasNewIssue).length;
  const activePhaseIsLocked =
    uploadPhase === "move_in" ? moveInLocked : moveOutLocked;

  const isReadOnlyLandlord = activeRole === "landlord";
  const isStaff = activeRole === "admin" || activeRole === "caretaker";
  // Staff may append move-in photos after signing; the signed set stays as it is.
  const isPostSigning = uploadPhase === "move_in" && moveInLocked && isStaff;
  const uploadBlocked = activePhaseIsLocked && !isPostSigning;
  const canUpload =
    !uploadBlocked &&
    !isReadOnlyLandlord &&
    (activeRole === "admin" ||
      activeRole === "caretaker" ||
      activeRole === "tenant");

  const apiHeaders = buildApiHeaders({
    role: activeRole,
    agencyId: agency.id,
    landlordName:
      activeRole === "landlord" ? currentTenant?.landlordName : undefined,
    caretakerName:
      activeRole === "caretaker" ? currentTenant?.caretakerName : undefined,
    tenantId: activeRole === "tenant" ? currentTenant?.id : undefined,
  });

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !currentTenant) return;
    if (uploadBlocked) {
      onToast(
        "error",
        `${uploadPhase === "move_in" ? "Move-In" : "Move-Out"} inspection is Signed & Locked (Immutable).`
      );
      return;
    }

    const finalArea =
      areaLabel === "__custom__"
        ? customArea.trim() || "General Area"
        : areaLabel;

    setUploading(true);
    let uploadedCount = 0;
    try {
      if (isPostSigning) {
        const images = Array.from(fileList).filter((file) => file.type.startsWith("image/"));
        for (let start = 0; start < images.length; start += MAX_PHOTOS) {
          const photos = await Promise.all(
            images.slice(start, start + MAX_PHOTOS).map(compressPhoto)
          );
          const res = await fetch("/api/inspections/move-in-photos", {
            method: "POST",
            headers: apiHeaders,
            body: JSON.stringify({
              tenantId: currentTenant.id,
              areaLabel: finalArea,
              conditionStatus,
              notes: photoNotes.trim(),
              photos: photos.map(({ id, dataUrl, name }) => ({ id, dataUrl, name })),
            }),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json.error || "Upload blocked.");
          uploadedCount += photos.length;
        }
        setPhotoNotes("");
        if (fileInputRef.current) fileInputRef.current.value = "";
        onToast(
          "success",
          `Added ${uploadedCount} post-signing photo${uploadedCount === 1 ? "" : "s"}. The signed agreement is unchanged.`
        );
        await onRefresh();
        return;
      }

      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];
        if (!file.type.startsWith("image/")) continue;
        const { dataUrl } = await compressPhoto(file);

        const res = await fetch("/api/inspections", {
          method: "POST",
          headers: apiHeaders,
          body: JSON.stringify({
            tenantId: currentTenant.id,
            agreementId: linkedAgreement?.id ?? "",
            phase: uploadPhase,
            areaLabel: finalArea,
            photoUrl: dataUrl,
            fileName: file.name,
            conditionStatus,
            notes: photoNotes.trim(),
            uploadedByRole: activeRole,
            uploadedByName:
              activeRole === "caretaker"
                ? currentTenant.caretakerName || "Caretaker"
                : activeRole === "landlord"
                ? currentTenant.landlordName
                : activeRole === "tenant"
                ? currentTenant.fullName
                : `${agency.name} Agent`,
            capturedAt,
          }),
        });
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error || "Upload blocked.");
        }
        uploadedCount += 1;
      }

      if (uploadedCount > 0) {
        setPhotoNotes("");
        if (fileInputRef.current) fileInputRef.current.value = "";
        onToast(
          "success",
          `Uploaded ${uploadedCount} ${
            uploadPhase === "move_in" ? "Move-In" : "Move-Out"
          } photo${uploadedCount === 1 ? "" : "s"} for "${finalArea}".`
        );
        await onRefresh();
      }
    } catch (err) {
      onToast(
        "error",
        err instanceof Error ? err.message : "Photo upload failed."
      );
    } finally {
      setUploading(false);
    }
  };

  const handleAcknowledgment = async () => {
    if (!inspection) return;
    setAckBusy(true);
    try {
      const res = await fetch(
        `/api/inspections/${encodeURIComponent(inspection.id)}/acknowledgment`,
        { method: "POST", headers: apiHeaders, body: "{}" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not save the acknowledgment.");
      onToast(
        "success",
        activeRole === "tenant"
          ? "Thank you. Your confirmation is saved."
          : `${currentTenant?.fullName ?? "The tenant"} will see the request in their portal.`
      );
      await onRefresh();
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "Could not save the acknowledgment.");
    } finally {
      setAckBusy(false);
    }
  };

  const handleDeletePhoto = async (photo: InspectionPhotoItem) => {
    if (photo.isLocked) {
      onToast(
        "error",
        "Signed & Locked photo is immutable and cannot be deleted."
      );
      return;
    }
    if (!window.confirm(`Remove "${photo.areaLabel}" photo?`)) return;
    const res = await fetch(
      `/api/inspections/photos/${encodeURIComponent(photo.id)}`,
      { method: "DELETE", headers: apiHeaders }
    );
    const json = await res.json();
    if (!res.ok) {
      onToast("error", json.error || "Cannot delete locked photo.");
      return;
    }
    onToast("success", "Inspection photo removed.");
    await onRefresh();
  };

  const handleSaveNotes = async () => {
    if (!inspection) return;
    setSavingNotes(true);
    try {
      const payload: Record<string, unknown> = { action: "update_notes" };
      if (!moveInLocked) payload.moveInNotes = moveInNotesDraft;
      if (!moveOutLocked) {
        payload.moveOutNotes = moveOutNotesDraft;
        payload.comparisonSummary = comparisonSummaryDraft;
        payload.damageDeductionEstimate = Math.max(
          0,
          Number(damageDeductionDraft) || 0
        );
      }

      const res = await fetch(
        `/api/inspections/${encodeURIComponent(inspection.id)}`,
        {
          method: "PATCH",
          headers: apiHeaders,
          body: JSON.stringify(payload),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not save notes.");
      onToast("success", "Inspection notes & comparison summary saved.");
      await onRefresh();
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "Save failed.");
    } finally {
      setSavingNotes(false);
    }
  };

  const handleLockPhase = async (phase: InspectionPhase) => {
    if (!inspection) return;
    const label =
      phase === "move_in"
        ? "Before Move-In (Check-In)"
        : "At Move-Out (Check-Out)";
    if (
      !window.confirm(
        `Sign Off & Permanently Lock ${label} inspection and its photos?\n\nOnce locked, records become Signed & Locked (Immutable) and cannot be edited or deleted.`
      )
    ) {
      return;
    }

    setLockingPhase(phase);
    try {
      const res = await fetch(
        `/api/inspections/${encodeURIComponent(inspection.id)}`,
        {
          method: "PATCH",
          headers: apiHeaders,
          body: JSON.stringify({
            action: phase === "move_in" ? "lock_move_in" : "lock_move_out",
            moveInNotes: phase === "move_in" ? moveInNotesDraft : undefined,
            moveOutNotes: phase === "move_out" ? moveOutNotesDraft : undefined,
            comparisonSummary:
              phase === "move_out" ? comparisonSummaryDraft : undefined,
            damageDeductionEstimate:
              phase === "move_out"
                ? Math.max(0, Number(damageDeductionDraft) || 0)
                : undefined,
            signerName:
              activeRole === "caretaker"
                ? currentTenant?.caretakerName || "Caretaker"
                : activeRole === "tenant"
                ? currentTenant?.fullName || "Tenant"
                : activeRole === "landlord"
                ? currentTenant?.landlordName || "Landlord"
                : `${agency.name} Official Agent`,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not lock inspection.");
      onToast(
        "success",
        `${label} inspection & photos are now Signed & Locked (Immutable)!`
      );
      await onRefresh();
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "Lock failed.");
    } finally {
      setLockingPhase(null);
    }
  };

  const handlePrintReport = () => {
    window.print();
  };

  if (!currentTenant) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-400">
        Add a tenant unit first to upload Move-In & Move-Out house inspection
        photos.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header / Unit Selector */}
      {!embedded && (
        <div className="no-print flex flex-col justify-between gap-4 rounded-2xl border border-emerald-900/15 bg-gradient-to-r from-[#064E3B] via-[#065F46] to-[#047857] p-5 text-white shadow-sm md:flex-row md:items-center">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase">
              <Camera className="h-3.5 w-3.5 text-amber-300" />
              Move-In vs. Move-Out Condition Inspection
            </span>
            <h2 className="mt-2 text-xl font-extrabold tracking-tight">
              Photographic Unit Inspection & Side-by-Side Comparison
            </h2>
            <p className="mt-0.5 text-xs text-emerald-100/90">
              Document Walls, Floor, Doors/Windows, Kitchen, Bathroom &
              Electrical/Fixtures before Check-In and at Check-Out. Locked
              permanently upon sign-off.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            {!lockedTenantId && (
              <div className="min-w-[230px]">
                <label className="mb-1 block text-[10px] font-bold tracking-wider text-emerald-200 uppercase">
                  Select Plot & Unit
                </label>
                <select
                  value={currentTenant.id}
                  onChange={(e) => setSelectedTenantId(e.target.value)}
                  className="w-full rounded-xl border border-white/25 bg-white/10 px-3 py-2 text-xs font-bold text-white backdrop-blur-xs focus:outline-none"
                >
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id} className="text-slate-900">
                      [{t.plotName}] {t.unitNumber} — {t.fullName}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <button
              type="button"
              onClick={handlePrintReport}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-emerald-950 shadow-xs hover:bg-emerald-50"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Report
            </button>
          </div>
        </div>
      )}

      {/* Immutability & Status Summary Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div
          className={`rounded-2xl border p-4 text-xs ${
            moveInLocked
              ? "border-emerald-300 bg-emerald-50/70"
              : "border-slate-200 bg-white"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slate-900">
              Before Move-In (Check-In)
            </span>
            {moveInLocked ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-800 px-2.5 py-0.5 text-[10px] font-bold text-white uppercase">
                <Lock className="h-3 w-3" />
                Signed & Locked
              </span>
            ) : (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900 uppercase">
                Open ({moveInPhotos.length} photos)
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-600">
            {moveInLocked
              ? `Immutable baseline (${moveInPhotos.length} photos)${
                  inspection?.moveInSignedAt
                    ? ` · Signed ${formatShortDate(inspection.moveInSignedAt)}`
                    : linkedAgreement?.lockedAt
                    ? ` · Locked with Agreement`
                    : ""
                }`
              : "Upload Check-In photos before tenant signs tenancy agreement."}
          </p>
        </div>

        <div
          className={`rounded-2xl border p-4 text-xs ${
            moveOutLocked
              ? "border-emerald-300 bg-emerald-50/70"
              : "border-slate-200 bg-white"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slate-900">
              At Move-Out (Check-Out)
            </span>
            {moveOutLocked ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-800 px-2.5 py-0.5 text-[10px] font-bold text-white uppercase">
                <Lock className="h-3 w-3" />
                Signed & Locked
              </span>
            ) : (
              <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-800 uppercase">
                {moveOutPhotos.length} Check-Out Photos
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-600">
            {moveOutLocked
              ? `Immutable exit record (${moveOutPhotos.length} photos) · Signed ${formatShortDate(
                  inspection?.moveOutSignedAt || ""
                )}`
              : "Upload Move-Out photos to compare side-by-side against Check-In."}
          </p>
        </div>

        <div
          className={`rounded-2xl border p-4 text-xs ${
            flaggedAreasCount > 0
              ? "border-red-200 bg-red-50/70"
              : "border-slate-200 bg-white"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slate-900">
              Side-by-Side Comparison
            </span>
            {flaggedAreasCount > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2.5 py-0.5 text-[10px] font-bold text-white">
                <AlertTriangle className="h-3 w-3" />
                {flaggedAreasCount} Flagged
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
                <CheckCircle2 className="h-3 w-3" />
                No Damage Flagged
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-600">
            {comparisonRows.length} room/area categories · Est. Deduction:{" "}
            <strong className="font-numeric text-slate-900">
              {formatKES(
                Number(damageDeductionDraft) || 0,
                agency.currency
              )}
            </strong>
          </p>
        </div>
      </div>

      {/* Upload Photo Form (hidden if both phases are locked or printing) */}
      <div className="no-print rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
          <div className="flex items-center gap-2">
            <Camera className="h-4 w-4 text-emerald-800" />
            <h3 className="text-sm font-bold text-slate-900">
              Upload House Condition Photo — {currentTenant.plotName} (Unit{" "}
              {currentTenant.unitNumber})
            </h3>
          </div>

          <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-bold">
            <button
              type="button"
              onClick={() => setUploadPhase("move_in")}
              className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition ${
                uploadPhase === "move_in"
                  ? "bg-[#064E3B] text-white shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {moveInLocked && <Lock className="h-3 w-3" />}
              Before Move-In (Check-In)
            </button>
            <button
              type="button"
              onClick={() => setUploadPhase("move_out")}
              className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition ${
                uploadPhase === "move_out"
                  ? "bg-[#064E3B] text-white shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {moveOutLocked && <Lock className="h-3 w-3" />}
              At Move-Out (Check-Out)
            </button>
          </div>
        </div>

        {isReadOnlyLandlord ? (
          <div className="mt-4 flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
            <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-700" />
            <div>
              <p className="font-extrabold text-slate-900">
                Landlord Read-Only Inspection View
              </p>
              <p className="mt-0.5 text-slate-600">
                You can inspect all Move-In vs. Move-Out photos, condition
                flags, and deposit settlement calculations for your own plots.
                Photo uploads and condition edits are performed by Caretakers
                and Agency Admins.
              </p>
            </div>
          </div>
        ) : uploadBlocked ? (
          <div className="mt-4 flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50/80 p-4 text-xs text-emerald-950">
            <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-700" />
            <div>
              <p className="font-extrabold">
                {uploadPhase === "move_in"
                  ? "Before Move-In (Check-In) Photos are Signed & Locked (Immutable)"
                  : "At Move-Out (Check-Out) Photos are Signed & Locked (Immutable)"}
              </p>
              <p className="mt-0.5 text-emerald-800">
                No further uploads, edits, or deletions are permitted for this
                signed phase.{" "}
                {uploadPhase === "move_in" && !moveOutLocked
                  ? 'Switch to "At Move-Out (Check-Out)" above when preparing the vacate inspection.'
                  : "Downloadable & printable inspection copies remain available to all roles."}
              </p>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {isPostSigning && (
              <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                This agreement is signed. New photos are added alongside the
                signed set, marked with your name and the time. They cannot be
                deleted afterwards.
              </p>
            )}
            {/* Room / Area Label Quick Pills */}
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                1. Room / Area or Item Label
              </label>
              <div className="flex flex-wrap gap-1.5">
                {STANDARD_INSPECTION_AREAS.map((area) => (
                  <button
                    key={area}
                    type="button"
                    onClick={() => setAreaLabel(area)}
                    className={`rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                      areaLabel === area
                        ? "bg-[#064E3B] text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    {area}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setAreaLabel("__custom__")}
                  className={`rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                    areaLabel === "__custom__"
                      ? "bg-amber-700 text-white"
                      : "bg-amber-50 text-amber-900 hover:bg-amber-100"
                  }`}
                >
                  + Custom Area
                </button>
              </div>
              {areaLabel === "__custom__" && (
                <input
                  type="text"
                  value={customArea}
                  onChange={(e) => setCustomArea(e.target.value)}
                  placeholder="e.g. Wardrobe / Water Meter / Balcony Grill"
                  className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold sm:w-80"
                />
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  2. Condition Flag
                </label>
                <select
                  value={conditionStatus}
                  onChange={(e) =>
                    setConditionStatus(
                      e.target.value as InspectionPhotoCondition
                    )
                  }
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800"
                >
                  <option value="good">Good / Clean</option>
                  <option value="fair">Fair / Acceptable</option>
                  <option value="wear">Normal Wear</option>
                  <option value="damage">New Damage (Flag)</option>
                  <option value="missing">Missing Item (Flag)</option>
                </select>
              </div>

              {/* Post-signing photos are stamped with the upload time. */}
              {!isPostSigning && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    3. Photo Date
                  </label>
                  <input
                    type="date"
                    value={capturedAt}
                    onChange={(e) => setCapturedAt(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  {isPostSigning ? "3" : "4"}. Condition Notes / Observations
                </label>
                <input
                  type="text"
                  value={photoNotes}
                  onChange={(e) => setPhotoNotes(e.target.value)}
                  placeholder="e.g. Freshly painted walls / Cracked tile near sink"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-dashed border-emerald-300 bg-emerald-50/40 p-4">
              <div className="text-xs text-emerald-950">
                <p className="font-bold">
                  Select one or multiple photos for{" "}
                  <span className="underline">
                    {areaLabel === "__custom__"
                      ? customArea || "Custom Area"
                      : areaLabel}
                  </span>{" "}
                  ({uploadPhase === "move_in" ? "Before Move-In" : "At Move-Out"}
                  )
                </p>
                <p className="text-[11px] text-emerald-800/80">
                  Photos are compressed automatically for fast cloud storage on
                  Render.
                </p>
              </div>

              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(e) => void handleFilesSelected(e.target.files)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={!canUpload || uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#064E3B] px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-[#047857] disabled:opacity-60"
                >
                  <Upload className="h-4 w-4" />
                  {uploading ? "Uploading Photos…" : "Upload Condition Photo(s)"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Tenant acknowledgment of the move-in photos */}
      {inspection && moveInPhotos.length > 0 && (
        <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-3.5 text-xs">
          <p className="text-slate-700">
            {inspection.tenantAckAt
              ? `Photos acknowledged by ${inspection.tenantAckName || "the tenant"} on ${formatShortDate(inspection.tenantAckAt)}`
              : inspection.tenantAckRequestedAt
                ? activeRole === "tenant"
                  ? "Your agency asked you to confirm that you have seen the move-in photos."
                  : `Acknowledgment requested ${formatShortDate(inspection.tenantAckRequestedAt)}, waiting for the tenant`
                : "The tenant has not been asked to acknowledge the move-in photos."}
          </p>
          {(isStaff ||
            (activeRole === "tenant" &&
              inspection.tenantAckRequestedAt &&
              !inspection.tenantAckAt)) && (
            <button
              type="button"
              disabled={ackBusy}
              onClick={() => void handleAcknowledgment()}
              className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
            >
              {activeRole === "tenant"
                ? "I have seen these photos"
                : inspection.tenantAckRequestedAt
                  ? "Request again"
                  : "Request Tenant Photo Acknowledgment"}
            </button>
          )}
        </div>
      )}

      {/* Side-by-Side Comparison View (Print-Ready) */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/80 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Columns2 className="h-4 w-4 text-emerald-800" />
            <div>
              <h3 className="text-sm font-extrabold text-slate-900">
                Side-by-Side Comparison: Move-In (Check-In) vs. Move-Out
                (Check-Out)
              </h3>
              <p className="text-[11px] text-slate-500">
                {currentTenant.plotName} — Unit {currentTenant.unitNumber} ·{" "}
                {currentTenant.fullName}
              </p>
            </div>
          </div>

          <div className="no-print flex flex-wrap items-center gap-2">
            {!isReadOnlyLandlord &&
              inspection &&
              !moveInLocked &&
              moveInPhotos.length > 0 && (
                <button
                  type="button"
                  disabled={lockingPhase === "move_in"}
                  onClick={() => void handleLockPhase("move_in")}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-800 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-900 disabled:opacity-60"
                >
                  <Lock className="h-3.5 w-3.5" />
                  {lockingPhase === "move_in"
                    ? "Locking…"
                    : "Sign Off & Lock Move-In"}
                </button>
              )}
            {!isReadOnlyLandlord &&
              inspection &&
              !moveOutLocked &&
              moveOutPhotos.length > 0 && (
                <button
                  type="button"
                  disabled={lockingPhase === "move_out"}
                  onClick={() => void handleLockPhase("move_out")}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-800 disabled:opacity-60"
                >
                  <Lock className="h-3.5 w-3.5" />
                  {lockingPhase === "move_out"
                    ? "Locking…"
                    : "Sign Off & Lock Move-Out"}
                </button>
              )}
          </div>
        </div>

        {/* Printable Brand Header (visible cleanly when printing standalone report) */}
        {!embedded && (
          <div className="hidden items-center justify-between border-b border-slate-200 px-6 py-4 print:flex">
            <div className="flex items-center gap-3">
              <BrandLogo agency={agency} baseSizePx={42} />
              <div>
                <p className="text-base font-extrabold text-[#064E3B]">
                  {agency.name}
                </p>
                <p className="text-xs font-bold text-amber-700">
                  {agency.displayName}
                </p>
              </div>
            </div>
            <div className="text-right text-xs">
              <p className="font-bold">MOVE-IN / MOVE-OUT PHOTO COMPARISON</p>
              <p>
                {currentTenant.plotName} · Unit {currentTenant.unitNumber} ·{" "}
                {currentTenant.fullName}
              </p>
            </div>
          </div>
        )}

        {comparisonRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 p-10 text-center text-xs text-slate-400">
            <ImageIcon className="h-8 w-8 text-slate-300" />
            <p className="font-semibold text-slate-500">
              No inspection photos uploaded yet for Unit{" "}
              {currentTenant.unitNumber}.
            </p>
            <p>
              Upload photos of Walls, Floor, Doors/Windows, Kitchen, Bathroom,
              or Electrical/Fixtures above to start the side-by-side comparison.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {comparisonRows.map((row) => (
              <div
                key={row.area}
                className={`p-4 sm:p-5 ${
                  row.hasNewIssue ? "bg-red-50/35" : "bg-white"
                }`}
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-extrabold text-white">
                      {row.area}
                    </span>
                    {row.hasNewIssue ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2.5 py-0.5 text-[10px] font-extrabold text-red-700 uppercase">
                        <AlertTriangle className="h-3 w-3" />
                        Difference / Damage Flagged at Move-Out
                      </span>
                    ) : row.before.length > 0 && row.after.length > 0 ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-extrabold text-emerald-800 uppercase">
                        <CheckCircle2 className="h-3 w-3" />
                        Condition Consistent
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* 2-Column Side-by-Side Comparison Grid */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {/* LEFT: Before Move-In (Check-In) */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                    <div className="mb-2 flex items-center justify-between text-[11px] font-bold text-slate-600 uppercase">
                      <span>Before Move-In (Check-In)</span>
                      {moveInLocked && (
                        <span className="inline-flex items-center gap-1 text-emerald-700">
                          <Lock className="h-3 w-3" />
                          Locked
                        </span>
                      )}
                    </div>

                    {row.before.length === 0 ? (
                      <div className="flex h-36 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white text-xs text-slate-400">
                        No Check-In photo for {row.area}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {row.before.map((photo) => {
                          const meta =
                            INSPECTION_CONDITION_META[photo.conditionStatus];
                          return (
                            <div
                              key={photo.id}
                              className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs"
                            >
                              <button
                                type="button"
                                onClick={() => setLightboxPhoto(photo)}
                                className="block h-36 w-full overflow-hidden bg-slate-100"
                              >
                                <img
                                  src={photo.photoUrl}
                                  alt={`Move-In ${photo.areaLabel}`}
                                  className="h-full w-full object-cover transition hover:scale-105"
                                />
                              </button>
                              <div className="space-y-1 p-2.5 text-[11px]">
                                <div className="flex items-center justify-between gap-1">
                                  <span
                                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}
                                  >
                                    {meta.label}
                                  </span>
                                  {!isReadOnlyLandlord &&
                                    !photo.isLocked &&
                                    !moveInLocked && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleDeletePhoto(photo)
                                        }
                                        className="no-print rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                                        aria-label="Delete Move-In photo"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                      </button>
                                    )}
                                </div>
                                {photo.notes && (
                                  <p className="text-slate-700">{photo.notes}</p>
                                )}
                                {photo.addedPostSigning && (
                                  <PostSigningBadge
                                    by={photo.uploadedByName}
                                    at={photo.createdAt}
                                  />
                                )}
                                <p className="text-[10px] text-slate-400">
                                  {formatShortDate(
                                    photo.capturedAt || photo.createdAt
                                  )}{" "}
                                  · {photo.uploadedByName}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* RIGHT: At Move-Out (Check-Out) */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                    <div className="mb-2 flex items-center justify-between text-[11px] font-bold text-slate-600 uppercase">
                      <span>At Move-Out (Check-Out)</span>
                      {moveOutLocked && (
                        <span className="inline-flex items-center gap-1 text-emerald-700">
                          <Lock className="h-3 w-3" />
                          Locked
                        </span>
                      )}
                    </div>

                    {row.after.length === 0 ? (
                      <div className="flex h-36 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white text-xs text-slate-400">
                        Awaiting Move-Out photo for {row.area}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {row.after.map((photo) => {
                          const meta =
                            INSPECTION_CONDITION_META[photo.conditionStatus];
                          return (
                            <div
                              key={photo.id}
                              className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs"
                            >
                              <button
                                type="button"
                                onClick={() => setLightboxPhoto(photo)}
                                className="block h-36 w-full overflow-hidden bg-slate-100"
                              >
                                <img
                                  src={photo.photoUrl}
                                  alt={`Move-Out ${photo.areaLabel}`}
                                  className="h-full w-full object-cover transition hover:scale-105"
                                />
                              </button>
                              <div className="space-y-1 p-2.5 text-[11px]">
                                <div className="flex items-center justify-between gap-1">
                                  <span
                                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}
                                  >
                                    {meta.label}
                                  </span>
                                  {!isReadOnlyLandlord &&
                                    !photo.isLocked &&
                                    !moveOutLocked && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleDeletePhoto(photo)
                                        }
                                        className="no-print rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                                        aria-label="Delete Move-Out photo"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                      </button>
                                    )}
                                </div>
                                {photo.notes && (
                                  <p className="font-medium text-slate-700">
                                    {photo.notes}
                                  </p>
                                )}
                                <p className="text-[10px] text-slate-400">
                                  {formatShortDate(
                                    photo.capturedAt || photo.createdAt
                                  )}{" "}
                                  · {photo.uploadedByName}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Comparison Summary, Condition Notes & Deposit Deduction Footer */}
        {inspection && (
          <div className="space-y-4 border-t border-slate-200 bg-slate-50/70 p-5">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="mb-1 flex items-center justify-between text-xs font-bold text-slate-700">
                  <span>Move-In Check-In Summary Notes</span>
                  {moveInLocked && (
                    <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700">
                      <Lock className="h-3 w-3" />
                      Immutable
                    </span>
                  )}
                </label>
                <textarea
                  rows={2}
                  value={moveInNotesDraft}
                  onChange={(e) => setMoveInNotesDraft(e.target.value)}
                  disabled={moveInLocked}
                  placeholder="Overall unit condition at check-in (keys handed over, meter reading, paint status)..."
                  className="w-full rounded-xl border border-slate-300 bg-white p-2.5 text-xs disabled:bg-slate-100 disabled:text-slate-600"
                />
              </div>

              <div>
                <label className="mb-1 flex items-center justify-between text-xs font-bold text-slate-700">
                  <span>Move-Out / Exit Comparison Findings</span>
                  {moveOutLocked && (
                    <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700">
                      <Lock className="h-3 w-3" />
                      Immutable
                    </span>
                  )}
                </label>
                <textarea
                  rows={2}
                  value={comparisonSummaryDraft}
                  onChange={(e) => setComparisonSummaryDraft(e.target.value)}
                  disabled={moveOutLocked}
                  placeholder="Summary of any new damage, wear, missing keys/fixtures, or full clearance for deposit refund..."
                  className="w-full rounded-xl border border-slate-300 bg-white p-2.5 text-xs disabled:bg-slate-100 disabled:text-slate-600"
                />
              </div>
            </div>

            {/* Move-Out Deposit & Repair Settlement Calculator */}
            {(() => {
              const depositHeld =
                currentTenant.depositAmount || currentTenant.monthlyRent || 0;
              const arrearsDue = Math.max(0, currentTenant.balanceForPeriod);
              const repairEstimate = Math.max(
                0,
                Number(damageDeductionDraft) || 0
              );
              const netSettlement = depositHeld - arrearsDue - repairEstimate;
              return (
                <div className="rounded-2xl border border-emerald-200 bg-white p-4">
                  <p className="text-[11px] font-extrabold tracking-wider text-emerald-900 uppercase">
                    Move-Out Deposit & Repair Settlement Calculator
                  </p>
                  <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                    <div className="rounded-xl bg-slate-50 p-2.5">
                      <span className="text-[10px] font-bold text-slate-500 uppercase">
                        Deposit Held
                      </span>
                      <p className="font-numeric mt-0.5 text-sm font-extrabold text-slate-900">
                        {formatKES(depositHeld, agency.currency)}
                      </p>
                    </div>
                    <div className="rounded-xl bg-red-50/70 p-2.5">
                      <span className="text-[10px] font-bold text-red-700 uppercase">
                        Less Rent Arrears
                      </span>
                      <p className="font-numeric mt-0.5 text-sm font-extrabold text-red-700">
                        - {formatKES(arrearsDue, agency.currency)}
                      </p>
                    </div>
                    <div className="rounded-xl bg-amber-50/70 p-2.5">
                      <label className="block text-[10px] font-bold text-amber-900 uppercase">
                        Less Repairs ({agency.currency})
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={damageDeductionDraft}
                        onChange={(e) =>
                          setDamageDeductionDraft(e.target.value)
                        }
                        disabled={moveOutLocked}
                        className="font-numeric mt-0.5 w-full rounded-lg border border-amber-300 bg-white px-2 py-1 text-xs font-extrabold text-amber-950 disabled:bg-slate-100"
                      />
                    </div>
                    <div
                      className={`rounded-xl p-2.5 ${
                        netSettlement >= 0
                          ? "bg-emerald-900 text-white"
                          : "bg-red-700 text-white"
                      }`}
                    >
                      <span className="text-[10px] font-bold uppercase opacity-85">
                        {netSettlement >= 0
                          ? "Net Refund to Tenant"
                          : "Balance Due from Tenant"}
                      </span>
                      <p className="font-numeric mt-0.5 text-sm font-extrabold">
                        {formatKES(Math.abs(netSettlement), agency.currency)}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })()}

            <div className="no-print flex flex-wrap items-center justify-end gap-2">
              {!isReadOnlyLandlord && (!moveInLocked || !moveOutLocked) && (
                <button
                  type="button"
                  disabled={savingNotes}
                  onClick={() => void handleSaveNotes()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingNotes ? "Saving…" : "Save Inspection & Settlement"}
                </button>
              )}
            </div>

            {(moveInLocked || moveOutLocked) && (
              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-4 text-xs">
                <div className="space-y-1 text-slate-600">
                  {moveInLocked && (
                    <p className="inline-flex items-center gap-1.5 font-semibold text-emerald-900">
                      <Sparkles className="h-3.5 w-3.5" />
                      Move-In Signed & Locked:{" "}
                      {inspection.moveInSignedBy || "Executed with Agreement"}{" "}
                      {inspection.moveInSignedAt
                        ? `(${formatShortDate(inspection.moveInSignedAt)})`
                        : ""}
                    </p>
                  )}
                  {moveOutLocked && (
                    <p className="block font-semibold text-amber-900">
                      Move-Out Signed & Locked: {inspection.moveOutSignedBy} (
                      {formatShortDate(inspection.moveOutSignedAt)})
                    </p>
                  )}
                </div>
                <OfficialStamp
                  config={agency}
                  overrideFooter={
                    moveOutLocked
                      ? "EXIT INSPECTION LOCKED"
                      : "CHECK-IN RECORD LOCKED"
                  }
                  dateText={formatShortDate(
                    inspection.moveOutSignedAt ||
                      inspection.moveInSignedAt ||
                      getTodayISO()
                  )}
                  compact
                />
              </div>
            )}
          </div>
        )}
      </section>

      {/* Fullscreen Lightbox for Inspecting Details Clearly */}
      {lightboxPhoto && (
        <div
          className="no-print fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/85 p-4"
          onClick={() => setLightboxPhoto(null)}
        >
          <div
            className="max-h-[90vh] max-w-3xl overflow-hidden rounded-2xl bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={lightboxPhoto.photoUrl}
              alt={lightboxPhoto.areaLabel}
              className="max-h-[70vh] w-full bg-slate-900 object-contain"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 p-4 text-xs">
              <div>
                <p className="font-extrabold text-slate-900">
                  {lightboxPhoto.areaLabel} —{" "}
                  {lightboxPhoto.phase === "move_in"
                    ? "Before Move-In (Check-In)"
                    : "At Move-Out (Check-Out)"}
                </p>
                {lightboxPhoto.notes && (
                  <p className="mt-0.5 text-slate-600">{lightboxPhoto.notes}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setLightboxPhoto(null)}
                className="rounded-lg bg-slate-900 px-3 py-1.5 font-bold text-white"
              >
                Close Preview
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
