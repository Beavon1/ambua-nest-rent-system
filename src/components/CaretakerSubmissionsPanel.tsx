"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Droplets,
  Loader2,
  Receipt,
  RefreshCw,
  Trash2,
  DoorOpen,
  Wrench,
  X,
} from "lucide-react";
import { compressPhotos, type CompressedPhoto } from "@/lib/compress-image";
import { PhotoLightbox } from "./MaintenancePhotos";
import {
  CHECKLIST_ITEMS,
  REPAIR_CATEGORIES,
  REPAIR_SCOPES,
  WORKFLOW_LABELS,
  type ChecklistState,
  type SubmissionKind,
  type WorkflowStage,
} from "@/lib/submission-meta";

export interface CaretakerUnitOption {
  tenantId: string;
  unitNumber: string;
  fullName: string;
}

interface SubmissionRow {
  id: string;
  source: string;
  kind: SubmissionKind;
  workflow: WorkflowStage;
  title: string;
  detail: string;
  unitNumber: string;
  tenantName: string;
  createdAt: string;
  photos: string[];
  scope?: string;
  category?: string;
  amount?: number;
  reference?: string;
  adminNotes?: string;
}

type Tab = "mpesa" | "repairs" | "vacate" | "meter" | "checklist";

const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: "mpesa", label: "M-Pesa", icon: <Receipt className="h-3.5 w-3.5" /> },
  { id: "repairs", label: "Repairs", icon: <Wrench className="h-3.5 w-3.5" /> },
  { id: "vacate", label: "Vacate", icon: <DoorOpen className="h-3.5 w-3.5" /> },
  { id: "meter", label: "Meter", icon: <Droplets className="h-3.5 w-3.5" /> },
  { id: "checklist", label: "Checklist", icon: <ClipboardCheck className="h-3.5 w-3.5" /> },
];

const fieldClass =
  "w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-[12px] text-slate-900 shadow-sm focus:border-emerald-600 focus:outline-none";
const labelClass = "text-[10px] font-bold uppercase tracking-wide text-slate-500";
const primaryButton =
  "inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#064E3B] px-3 py-2 text-[12px] font-bold text-white shadow-sm transition hover:bg-[#053c2e] disabled:opacity-60";

function Badge({ stage }: { stage: WorkflowStage }) {
  const meta = WORKFLOW_LABELS[stage] ?? WORKFLOW_LABELS.caretaker_submitted;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ${meta.className}`}
    >
      {meta.label}
    </span>
  );
}

/** Photo picker with client-side compression and a hard count limit. */
function PhotoPicker({
  photos,
  onChange,
  busy,
  onBusy,
  onError,
  label = "Photos (optional, max 3)",
}: {
  photos: CompressedPhoto[];
  onChange: (next: CompressedPhoto[]) => void;
  busy: boolean;
  onBusy: (value: boolean) => void;
  onError: (message: string) => void;
  label?: string;
}) {
  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    onBusy(true);
    try {
      const room = Math.max(0, 3 - photos.length);
      const added = await compressPhotos(Array.from(files).slice(0, room));
      onChange([...photos, ...added].slice(0, 3));
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not read that photo.");
    } finally {
      onBusy(false);
    }
  };

  return (
    <div>
      <p className={labelClass}>{label}</p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {photos.map((photo) => (
          <div key={photo.id} className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={photo.dataUrl}
              alt={photo.name || "Attachment"}
              className="h-14 w-14 rounded-lg border border-slate-200 object-cover"
            />
            <button
              type="button"
              onClick={() => onChange(photos.filter((item) => item.id !== photo.id))}
              className="absolute -right-1.5 -top-1.5 rounded-full bg-rose-600 p-0.5 text-white shadow"
              aria-label="Remove photo"
            >
              <X className="h-3 w-3" />
            </button>
            <span className="mt-0.5 block text-[9px] text-slate-400">{photo.kb} KB</span>
          </div>
        ))}
        {photos.length < 3 && (
          <label className="flex h-14 w-14 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-slate-300 bg-slate-50 text-slate-500 hover:border-emerald-500 hover:text-emerald-700">
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Camera className="h-4 w-4" />
            )}
            <span className="text-[9px] font-bold">{busy ? "…" : "Add"}</span>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              multiple
              className="hidden"
              onChange={(event) => {
                void handleFiles(event.target.files);
                event.target.value = "";
              }}
            />
          </label>
        )}
      </div>
    </div>
  );
}

/**
 * Caretaker submission hub rendered inside the token portal.
 *
 * Every submission lands with `caretaker_submitted` status for admin review —
 * nothing here can mark rent paid, delete a payment or change commission.
 */
export function CaretakerSubmissionsPanel({
  token,
  units,
  defaultMonth,
  canUseMaintenance,
  canUseWater,
}: {
  token: string;
  units: CaretakerUnitOption[];
  defaultMonth: string;
  canUseMaintenance: boolean;
  canUseWater: boolean;
}) {
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("mpesa");
  const [busy, setBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rows, setRows] = useState<SubmissionRow[]>([]);
  const [loadingRows, setLoadingRows] = useState(false);

  const [unitId, setUnitId] = useState(units[0]?.tenantId ?? "");

  // M-Pesa
  const [paste, setPaste] = useState("");
  const [code, setCode] = useState("");
  const [amount, setAmount] = useState("");

  // Repairs
  const [repairTitle, setRepairTitle] = useState("");
  const [repairDetail, setRepairDetail] = useState("");
  const [repairCategory, setRepairCategory] = useState("plumbing");
  const [repairScope, setRepairScope] = useState("unit");
  const [repairPriority, setRepairPriority] = useState("medium");
  const [repairPhotos, setRepairPhotos] = useState<CompressedPhoto[]>([]);

  // Vacate / turnover
  const [vacateAction, setVacateAction] = useState<"notice" | "turnover">("notice");
  const [vacateDate, setVacateDate] = useState("");
  const [vacateReason, setVacateReason] = useState("");
  const [vacateNotes, setVacateNotes] = useState("");

  // Meter / water
  const [billMonth, setBillMonth] = useState(defaultMonth);
  const [billAmount, setBillAmount] = useState("");
  const [meterReading, setMeterReading] = useState("");
  const [meterKind, setMeterKind] = useState<"m3" | "kwh">("m3");
  const [meterPhoto, setMeterPhoto] = useState<CompressedPhoto[]>([]);
  const [waterNotes, setWaterNotes] = useState("");

  // Checklist
  const [phase, setPhase] = useState<"move_in" | "move_out">("move_in");
  const [checklist, setChecklist] = useState<Record<string, ChecklistState>>({});
  const [checklistNotes, setChecklistNotes] = useState("");
  const [checklistPhotos, setChecklistPhotos] = useState<CompressedPhoto[]>([]);
  const [keyDirection, setKeyDirection] = useState<"handed_over" | "returned">("handed_over");
  const [keyTo, setKeyTo] = useState("");

  const loadRows = useCallback(async () => {
    setLoadingRows(true);
    try {
      const response = await fetch(`/api/portal/${encodeURIComponent(token)}/submissions`, {
        cache: "no-store",
      });
      const data = (await response.json().catch(() => null)) as
        | { submissions?: SubmissionRow[] }
        | null;
      if (response.ok && data?.submissions) setRows(data.submissions);
    } catch {
      // Silent: the list is informational.
    } finally {
      setLoadingRows(false);
    }
  }, [token]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of the caretaker's own submissions
    void loadRows();
  }, [loadRows]);

  const post = async (path: string, body: unknown, success: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/portal/${encodeURIComponent(token)}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await response.json().catch(() => null)) as
        | { message?: string; error?: string }
        | null;
      if (!response.ok) {
        setError(data?.error || "That submission did not go through. Try again.");
        return false;
      }
      setNotice(data?.message || success);
      await loadRows();
      return true;
    } catch {
      setError("Network problem — check your connection and retry.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitPaste = async () => {
    if (!unitId) return setError("Add a tenant unit first.");
    const ok = await post(
      "mpesa-paste",
      { tenantId: unitId, rawMessage: paste, overrideCode: code, overrideAmount: Number(amount) || 0 },
      "Queued for the agency to approve."
    );
    if (ok) {
      setPaste("");
      setCode("");
      setAmount("");
    }
  };

  const submitRepair = async () => {
    if (repairTitle.trim().length < 3) return setError("Describe the issue in a few words.");
    const ok = await post(
      "maintenance",
      {
        title: repairTitle,
        description: repairDetail,
        priority: repairPriority,
        tenantId: repairScope === "unit" ? unitId : "",
        scope: repairScope,
        category: repairCategory,
        photos: repairPhotos.map((photo) => ({ id: photo.id, dataUrl: photo.dataUrl, name: photo.name })),
      },
      "Repair reported to the agency."
    );
    if (ok) {
      setRepairTitle("");
      setRepairDetail("");
      setRepairPhotos([]);
    }
  };

  const submitVacate = async () => {
    if (!unitId) return setError("Choose the unit first.");
    if (vacateAction === "notice" && !vacateDate) {
      return setError("Pick the date the unit will be free.");
    }
    const ok = await post(
      "vacate",
      {
        action: vacateAction,
        tenantId: unitId,
        vacateDate,
        reason: vacateReason,
        notes: vacateNotes,
      },
      "Saved for the agency to review."
    );
    if (ok) {
      setVacateReason("");
      setVacateNotes("");
    }
  };

  const submitWater = async () => {
    if (!unitId) return setError("Choose the unit first.");
    if (!billAmount && !meterReading) {
      return setError("Enter the bill amount and/or the meter reading.");
    }
    const ok = await post(
      "water-bills",
      {
        tenantId: unitId,
        billingMonth: billMonth,
        amount: Number(billAmount) || 0,
        meterReading: meterReading ? Number(meterReading) : undefined,
        meterKind,
        meterPhoto: meterPhoto[0]
          ? { id: meterPhoto[0].id, dataUrl: meterPhoto[0].dataUrl, name: meterPhoto[0].name }
          : undefined,
        notes: waterNotes,
      },
      "Water submission saved."
    );
    if (ok) {
      setBillAmount("");
      setMeterReading("");
      setMeterPhoto([]);
      setWaterNotes("");
    }
  };

  const submitChecklist = async () => {
    if (!unitId) return setError("Choose the unit first.");
    if (Object.keys(checklist).length === 0) {
      return setError("Tick at least one checklist item.");
    }
    const ok = await post(
      "inspection",
      {
        tenantId: unitId,
        phase,
        checklist,
        notes: checklistNotes,
        photos: checklistPhotos.map((photo) => ({ id: photo.id, dataUrl: photo.dataUrl, name: photo.name })),
        keyHandoff: keyTo
          ? { direction: keyDirection, toName: keyTo, at: new Date().toISOString(), note: "" }
          : undefined,
      },
      "Checklist filed."
    );
    if (ok) {
      setChecklist({});
      setChecklistNotes("");
      setChecklistPhotos([]);
      setKeyTo("");
    }
  };

  const unitSelect = (
    <div>
      <p className={labelClass}>Unit</p>
      <select className={`${fieldClass} mt-1`} value={unitId} onChange={(event) => setUnitId(event.target.value)}>
        {units.length === 0 && <option value="">No units on this property</option>}
        {units.map((unit) => (
          <option key={unit.tenantId} value={unit.tenantId}>
            {unit.unitNumber} — {unit.fullName}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
            <ClipboardCheck className="h-4 w-4 text-emerald-700" />
            Caretaker submissions
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Everything you send here goes to the agency for review first. Rent is never marked paid
            from this portal.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadRows()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-50"
        >
          <RefreshCw className={`h-3 w-3 ${loadingRows ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold ring-1 transition ${
              tab === item.id
                ? "bg-[#064E3B] text-white ring-[#064E3B]"
                : "bg-white text-slate-600 ring-slate-200 hover:bg-slate-50"
            }`}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <p className="mt-3 flex items-start gap-1.5 rounded-xl bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-200">
          <X className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
        </p>
      )}
      {notice && (
        <p className="mt-3 flex items-start gap-1.5 rounded-xl bg-emerald-50 px-2.5 py-2 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-200">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {notice}
        </p>
      )}

      <div className="mt-3 space-y-2.5">
        {tab === "mpesa" && (
          <>
            {unitSelect}
            <div>
              <p className={labelClass}>Paste the M-Pesa SMS</p>
              <textarea
                className={`${fieldClass} mt-1 h-24`}
                value={paste}
                onChange={(event) => setPaste(event.target.value)}
                placeholder="TD49K8M2PQ Confirmed. Ksh8,500.00 received from GRACE WANJIKU 0714228901 on 3/4/26 at 10:15 AM…"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <p className={labelClass}>Code (if not detected)</p>
                <input className={`${fieldClass} mt-1`} value={code} onChange={(e) => setCode(e.target.value)} placeholder="TD49K8M2PQ" />
              </div>
              <div>
                <p className={labelClass}>Amount (if not detected)</p>
                <input className={`${fieldClass} mt-1`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="8500" />
              </div>
            </div>
            <p className="rounded-lg bg-amber-50 px-2 py-1.5 text-[10px] font-semibold text-amber-900 ring-1 ring-amber-200">
              Queued as pending verification. An admin must approve it before rent shows as paid.
            </p>
            <button type="button" className={primaryButton} disabled={busy || paste.trim().length < 10} onClick={() => void submitPaste()}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Receipt className="h-3.5 w-3.5" />}
              Send for approval
            </button>
          </>
        )}

        {tab === "repairs" && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <p className={labelClass}>Scope</p>
                <select className={`${fieldClass} mt-1`} value={repairScope} onChange={(e) => setRepairScope(e.target.value)}>
                  {REPAIR_SCOPES.map((scope) => (
                    <option key={scope.id} value={scope.id}>{scope.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <p className={labelClass}>Category</p>
                <select className={`${fieldClass} mt-1`} value={repairCategory} onChange={(e) => setRepairCategory(e.target.value)}>
                  {REPAIR_CATEGORIES.map((category) => (
                    <option key={category.id} value={category.id}>{category.label}</option>
                  ))}
                </select>
              </div>
            </div>
            {repairScope === "unit" && unitSelect}
            <div>
              <p className={labelClass}>What is wrong?</p>
              <input className={`${fieldClass} mt-1`} value={repairTitle} onChange={(e) => setRepairTitle(e.target.value)} placeholder="Burst pipe under the sink" maxLength={150} />
            </div>
            <div>
              <p className={labelClass}>Details</p>
              <textarea className={`${fieldClass} mt-1 h-20`} value={repairDetail} onChange={(e) => setRepairDetail(e.target.value)} maxLength={1500} />
            </div>
            <div>
              <p className={labelClass}>Priority</p>
              <select className={`${fieldClass} mt-1`} value={repairPriority} onChange={(e) => setRepairPriority(e.target.value)}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">Urgent</option>
              </select>
            </div>
            <PhotoPicker photos={repairPhotos} onChange={setRepairPhotos} busy={photoBusy} onBusy={setPhotoBusy} onError={setError} />
            <button type="button" className={primaryButton} disabled={busy || photoBusy} onClick={() => void submitRepair()}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wrench className="h-3.5 w-3.5" />}
              Report repair
            </button>
            {!canUseMaintenance && (
              <p className="text-[10px] font-semibold text-amber-700">
                Repairs are enabled on this link only if the agency granted maintenance permission.
              </p>
            )}
          </>
        )}

        {tab === "vacate" && (
          <>
            {unitSelect}
            <div>
              <p className={labelClass}>What are you reporting?</p>
              <div className="mt-1 flex gap-1.5">
                {[
                  { id: "notice" as const, label: "Tenant is vacating" },
                  { id: "turnover" as const, label: "Unit is empty / turnover-ready" },
                ].map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setVacateAction(option.id)}
                    className={`flex-1 rounded-xl px-2 py-1.5 text-[11px] font-bold ring-1 ${
                      vacateAction === option.id
                        ? "bg-emerald-50 text-emerald-900 ring-emerald-300"
                        : "bg-white text-slate-600 ring-slate-200"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            {vacateAction === "notice" && (
              <div>
                <p className={labelClass}>Vacate date</p>
                <input type="date" className={`${fieldClass} mt-1`} value={vacateDate} onChange={(e) => setVacateDate(e.target.value)} />
              </div>
            )}
            <div>
              <p className={labelClass}>Reason</p>
              <input className={`${fieldClass} mt-1`} value={vacateReason} onChange={(e) => setVacateReason(e.target.value)} placeholder="Transfer, rent, family…" maxLength={400} />
            </div>
            <div>
              <p className={labelClass}>Notes</p>
              <textarea className={`${fieldClass} mt-1 h-16`} value={vacateNotes} onChange={(e) => setVacateNotes(e.target.value)} maxLength={600} />
            </div>
            <button type="button" className={primaryButton} disabled={busy} onClick={() => void submitVacate()}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <DoorOpen className="h-3.5 w-3.5" />}
              Send to agency
            </button>
          </>
        )}

        {tab === "meter" && (
          <>
            {unitSelect}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <p className={labelClass}>Billing month</p>
                <input type="month" className={`${fieldClass} mt-1`} value={billMonth} onChange={(e) => setBillMonth(e.target.value)} />
              </div>
              <div>
                <p className={labelClass}>Water bill (KES)</p>
                <input className={`${fieldClass} mt-1`} inputMode="decimal" value={billAmount} onChange={(e) => setBillAmount(e.target.value)} placeholder="450" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <p className={labelClass}>Meter reading</p>
                <input className={`${fieldClass} mt-1`} inputMode="decimal" value={meterReading} onChange={(e) => setMeterReading(e.target.value)} placeholder="1284" />
              </div>
              <div>
                <p className={labelClass}>Unit</p>
                <select className={`${fieldClass} mt-1`} value={meterKind} onChange={(e) => setMeterKind(e.target.value as "m3" | "kwh")}>
                  <option value="m3">m³ (water)</option>
                  <option value="kwh">kWh (sub-meter)</option>
                </select>
              </div>
            </div>
            <PhotoPicker
              photos={meterPhoto}
              onChange={setMeterPhoto}
              busy={photoBusy}
              onBusy={setPhotoBusy}
              onError={setError}
              label="Meter photo (optional)"
            />
            <div>
              <p className={labelClass}>Notes</p>
              <input className={`${fieldClass} mt-1`} value={waterNotes} onChange={(e) => setWaterNotes(e.target.value)} maxLength={400} />
            </div>
            <button type="button" className={primaryButton} disabled={busy || photoBusy || !canUseWater} onClick={() => void submitWater()}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Droplets className="h-3.5 w-3.5" />}
              Save water submission
            </button>
            {!canUseWater && (
              <p className="text-[10px] font-semibold text-amber-700">
                Water capture is not enabled on this link.
              </p>
            )}
          </>
        )}

        {tab === "checklist" && (
          <>
            {unitSelect}
            <div>
              <p className={labelClass}>Checklist type</p>
              <select className={`${fieldClass} mt-1`} value={phase} onChange={(e) => setPhase(e.target.value as "move_in" | "move_out")}>
                <option value="move_in">Move-in</option>
                <option value="move_out">Move-out</option>
              </select>
            </div>
            <div className="space-y-1.5">
              {CHECKLIST_ITEMS.map((item) => (
                <div key={item.key} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1.5">
                  <span className="text-[11px] font-semibold text-slate-700">{item.label}</span>
                  <select
                    className="rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-[10px] font-bold text-slate-700"
                    value={checklist[item.key] ?? ""}
                    onChange={(event) =>
                      setChecklist((prev) => {
                        const next = { ...prev };
                        if (event.target.value) next[item.key] = event.target.value as ChecklistState;
                        else delete next[item.key];
                        return next;
                      })
                    }
                  >
                    <option value="">—</option>
                    <option value="pass">Pass</option>
                    <option value="attention">Attention</option>
                    <option value="fail">Fail</option>
                  </select>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <p className={labelClass}>Keys</p>
                <select className={`${fieldClass} mt-1`} value={keyDirection} onChange={(e) => setKeyDirection(e.target.value as "handed_over" | "returned")}>
                  <option value="handed_over">Handed over</option>
                  <option value="returned">Returned</option>
                </select>
              </div>
              <div>
                <p className={labelClass}>To (optional)</p>
                <input className={`${fieldClass} mt-1`} value={keyTo} onChange={(e) => setKeyTo(e.target.value)} placeholder="Tenant name" maxLength={80} />
              </div>
            </div>
            <div>
              <p className={labelClass}>Notes</p>
              <textarea className={`${fieldClass} mt-1 h-16`} value={checklistNotes} onChange={(e) => setChecklistNotes(e.target.value)} maxLength={600} />
            </div>
            <PhotoPicker photos={checklistPhotos} onChange={setChecklistPhotos} busy={photoBusy} onBusy={setPhotoBusy} onError={setError} />
            <button type="button" className={primaryButton} disabled={busy || photoBusy} onClick={() => void submitChecklist()}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ClipboardCheck className="h-3.5 w-3.5" />}
              File checklist
            </button>
          </>
        )}
      </div>

      <div className="mt-4">
        <div className="flex items-center justify-between">
          <h4 className="text-[11px] font-extrabold uppercase tracking-wide text-slate-500">
            My recent submissions
          </h4>
          <span className="text-[10px] text-slate-400">{rows.length} record(s)</span>
        </div>
        <div className="mt-1.5 space-y-1.5">
          {rows.length === 0 && (
            <p className="rounded-lg bg-slate-50 px-2 py-3 text-center text-[11px] text-slate-500">
              Nothing filed yet.
            </p>
          )}
          {rows.slice(0, 12).map((row) => (
            <div key={`${row.source}-${row.kind}-${row.id}`} className="rounded-xl border border-slate-200 p-2">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <p className="text-[11px] font-bold text-slate-900">{row.title}</p>
                <Badge stage={row.workflow} />
              </div>
              <p className="mt-0.5 text-[10px] text-slate-500">
                {row.unitNumber ? `Unit ${row.unitNumber}` : "Property"}
                {row.category ? ` · ${row.category}` : ""}
                {row.scope ? ` · ${row.scope}` : ""}
                {row.createdAt ? ` · ${new Date(row.createdAt).toLocaleDateString("en-KE")}` : ""}
              </p>
              {row.detail && <p className="mt-1 line-clamp-2 text-[10px] text-slate-600">{row.detail}</p>}
              {row.adminNotes && (
                <p className="mt-1 rounded bg-indigo-50 px-1.5 py-1 text-[10px] font-semibold text-indigo-900">
                  Agency: {row.adminNotes}
                </p>
              )}
              {row.photos?.length > 0 && (
                <div className="mt-1 flex gap-1">
                  {row.photos.slice(0, 3).map((photo, index) => (
                    <button
                      key={index}
                      type="button"
                      onClick={() => setLightboxSrc(photo)}
                      className="h-10 w-10 overflow-hidden rounded border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      aria-label="View photo full-screen"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={photo} alt="Submission photo" className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <p className="mt-3 flex items-center gap-1 text-[10px] text-slate-400">
        <Trash2 className="h-3 w-3" /> Payment deletions, eviction notices, rate changes and link
        revocations stay with the agency admin.
      </p>
      {lightboxSrc && (
        <PhotoLightbox
          src={lightboxSrc}
          alt="Submission photo"
          onClose={() => setLightboxSrc(null)}
        />
      )}
    </section>
  );
}
