"use client";

import React, { useState } from "react";
import { X, Building2, Save, AlertCircle } from "lucide-react";
import type { AgencyStaffItem, PlotSummary } from "@/lib/types";
import type { PlotTerms } from "@/lib/plot-terms";
import { parseRestrictedAgentIds } from "@/lib/staff";
import { TermsFields, plotTermsForm, plotTermsPatch } from "./TermsFields";
import {
  RepairRoutingFields,
  plotRepairRoutingPatch,
  type RepairRoutingState,
  type WorkspaceRoutingDefaults,
} from "./RepairRoutingFields";
import { normalizeRentCollectionMode } from "@/lib/repair-routing";
import { Field, field } from "./ui-kit";

interface PlotModalProps {
  open: boolean;
  onClose: () => void;
  editingPlot: PlotSummary | null;
  existingLandlords?: Array<{ name: string; phone: string }>;
  existingCaretakers?: Array<{ name: string; phone: string }>;
  /** Field agents in this agency (for the optional per-plot restriction). */
  fieldAgents?: AgencyStaffItem[];
  /** Only the CEO may change the per-plot agent restriction. */
  canRestrictAgents?: boolean;
  agencyDefaults: PlotTerms;
  /** Workspace repair-routing defaults shown as the "follow workspace" options. */
  workspaceRouting?: WorkspaceRoutingDefaults;
  /** Only the CEO may change the settings of an existing plot. */
  canEditTerms: boolean;
  onSave: (payload: {
    id?: string;
    name: string;
    code: string;
    location: string;
    landlordName: string;
    landlordPhone: string;
    caretakerName: string;
    caretakerPhone: string;
    landlordPaybill: string;
    landlordTill: string;
    landlordBankName: string;
    landlordBankAccount: string;
    remitUtilities: boolean;
    waterRatePerUnit: number;
    /** Default water entry mode for new bills on this plot. */
    waterBillingMode: "direct" | "metered";
    serviceFeeAmount: number;
    serviceFeeLabel: string;
    totalUnits: number;
    notes: string;
    houseRules: string;
    announcements: string;
    restrictedAgentIds: string[];
    managedBy: "AGENT" | "LANDLORD";
    /** Per-property split payment rails (migration 0033). */
    rentPaybill: string;
    rentTill: string;
    rentAccountName: string;
    penaltyTill: string;
    penaltyPaybill: string;
    penaltyAccountName: string;
    /** Per-property repair routing (migration 0032). */
    rentCollectionMode: string;
    repairSettlementMode: string;
    autoApproveRepairLimitKes: number | null;
    defaultVendorId: string | null;
    autoDispatchAssignedVendor: boolean;
  }) => Promise<void>;
}

export function PlotModal(props: PlotModalProps) {
  if (!props.open) return null;
  return (
    <PlotModalInner
      key={props.editingPlot?.id ?? "new-plot"}
      {...props}
    />
  );
}

function PlotModalInner({
  onClose,
  editingPlot,
  existingLandlords = [],
  existingCaretakers = [],
  fieldAgents = [],
  canRestrictAgents = false,
  agencyDefaults,
  workspaceRouting,
  canEditTerms,
  onSave,
}: PlotModalProps) {
  const [name, setName] = useState(editingPlot?.name ?? "");
  const [code, setCode] = useState(editingPlot?.code ?? "");
  const [location, setLocation] = useState(editingPlot?.location ?? "");
  const [landlordName, setLandlordName] = useState(
    editingPlot?.landlordName ?? "Benedict Nyatangi"
  );
  const [landlordPhone, setLandlordPhone] = useState(
    editingPlot?.landlordPhone ?? "+254 722 810 430"
  );
  const [caretakerName, setCaretakerName] = useState(
    editingPlot?.caretakerName ?? ""
  );
  const [caretakerPhone, setCaretakerPhone] = useState(
    editingPlot?.caretakerPhone ?? ""
  );
  const [terms, setTerms] = useState(() =>
    plotTermsForm(editingPlot?.terms ?? agencyDefaults, editingPlot?.overrides)
  );
  const termsLocked = Boolean(editingPlot) && !canEditTerms;
  /**
   * Repair routing state. When the property has no override the selector shows
   * "" (follow workspace) and the effective label comes from `agencyRouting`.
   */
  const [routing, setRouting] = useState<RepairRoutingState>({
    rentCollectionMode:
      editingPlot?.rentCollectionModeOverride ||
      (editingPlot?.overrides?.collectionMode ?? ""),
    repairSettlementMode: editingPlot?.repairSettlementModeOverride ?? "",
    autoApproveRepairLimitKes:
      editingPlot?.autoApproveRepairLimitOverride === null ||
      editingPlot?.autoApproveRepairLimitOverride === undefined
        ? ""
        : String(editingPlot.autoApproveRepairLimitOverride),
    defaultVendorId: editingPlot?.repairRouting?.defaultVendorId ?? "",
    autoDispatchAssignedVendor:
      editingPlot?.repairRouting?.autoDispatchAssignedVendor !== false,
  });
  /** Keeps the legacy collection-mode selector in step with the new flow picker. */
  const updateRouting = (patch: Partial<RepairRoutingState>) => {
    setRouting((current) => ({ ...current, ...patch }));
    if (patch.rentCollectionMode !== undefined) {
      const mode = normalizeRentCollectionMode(patch.rentCollectionMode);
      setTerms((current) => ({
        ...current,
        collectionMode:
          mode === "agency_collected"
            ? "agency_collected_remit"
            : mode === "direct_to_landlord"
              ? "direct_to_landlord"
              : "",
      }));
    }
  };
  const direct = (terms.collectionMode || agencyDefaults.collectionMode) === "direct_to_landlord";
  const [account, setAccount] = useState({
    landlordTill: editingPlot?.landlordTill ?? "",
    landlordPaybill: editingPlot?.landlordPaybill ?? "",
    landlordBankName: editingPlot?.landlordBankName ?? "",
    landlordBankAccount: editingPlot?.landlordBankAccount ?? "",
  });
  /**
   * Split payment rails (migration 0033). `''` inherits: rent from the landlord
   * rail / workspace rent rail, penalties from the workspace penalty Till.
   */
  const [splitRails, setSplitRails] = useState({
    rentPaybill: editingPlot?.rentPaybillOverride ?? "",
    rentTill: editingPlot?.rentTillOverride ?? "",
    rentAccountName: editingPlot?.rentAccountNameOverride ?? "",
    penaltyTill: editingPlot?.penaltyTillOverride ?? "",
    penaltyPaybill: editingPlot?.penaltyPaybillOverride ?? "",
    penaltyAccountName: editingPlot?.penaltyAccountNameOverride ?? "",
  });
  const [remitUtilities, setRemitUtilities] = useState(editingPlot?.remitUtilities ?? true);
  const [waterRate, setWaterRate] = useState(String(editingPlot?.waterRatePerUnit ?? 0));
  const [waterBillingMode, setWaterBillingMode] = useState<"direct" | "metered">(
    editingPlot?.waterBillingMode === "metered" ? "metered" : "direct"
  );
  const [feeAmount, setFeeAmount] = useState(String(editingPlot?.serviceFeeAmount ?? 0));
  const [feeLabel, setFeeLabel] = useState(editingPlot?.serviceFeeLabel ?? "");
  const [totalUnits, setTotalUnits] = useState(
    String(editingPlot?.totalUnits ?? 10)
  );
  const [notes, setNotes] = useState(editingPlot?.notes ?? "");
  const [houseRules, setHouseRules] = useState(editingPlot?.houseRules ?? "");
  const [announcements, setAnnouncements] = useState(editingPlot?.announcements ?? "");
  const [restrictedAgentIds, setRestrictedAgentIds] = useState<string[]>(
    parseRestrictedAgentIds(editingPlot?.restrictedAgentIds)
  );
  const [managedBy, setManagedBy] = useState<"AGENT" | "LANDLORD">(
    editingPlot?.managedBy === "LANDLORD" ? "LANDLORD" : "AGENT"
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError("Plot name is required.");
      return;
    }

    setSaving(true);
    try {
      await onSave({
        id: editingPlot?.id,
        name: name.trim(),
        code: code.trim(),
        location: location.trim(),
        landlordName: landlordName.trim() || "Benedict Nyatangi",
        landlordPhone: landlordPhone.trim(),
        caretakerName: caretakerName.trim(),
        caretakerPhone: caretakerPhone.trim(),
        ...plotTermsPatch(terms),
        ...account,
        ...splitRails,
        remitUtilities,
        waterRatePerUnit: Math.max(Number(waterRate) || 0, 0),
        waterBillingMode,
        serviceFeeAmount: Math.max(Number(feeAmount) || 0, 0),
        serviceFeeLabel: feeLabel.trim(),
        totalUnits: Math.max(0, Math.round(Number(totalUnits) || 0)),
        notes: notes.trim(),
        houseRules: houseRules.trim(),
        announcements: announcements.trim(),
        restrictedAgentIds,
        managedBy,
        ...plotRepairRoutingPatch(routing),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save plot");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-900 text-white">
              <Building2 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                {editingPlot ? "Edit Plot Details" : "Add New Rental Plot"}
              </h2>
              <p className="text-xs text-slate-500">
                Assign landlord, optional caretaker & management commission
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Plot Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. BENOM CHINESE"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                required
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Plot Code
              </label>
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="BN-CHN"
                className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold uppercase focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              Location / Estate
            </label>
            <input
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="e.g. Langas Kisumu Ndogo, Eldoret"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Landlord Full Name (Existing or New)
              </label>
              <input
                type="text"
                list="ambua-landlords-datalist"
                value={landlordName}
                onChange={(e) => {
                  const val = e.target.value;
                  setLandlordName(val);
                  const matched = existingLandlords.find(
                    (l) => l.name.toLowerCase() === val.trim().toLowerCase()
                  );
                  if (matched?.phone) setLandlordPhone(matched.phone);
                }}
                placeholder="e.g. Benedict Nyatangi (or type new landlord)"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                required
              />
              <datalist id="ambua-landlords-datalist">
                {existingLandlords.map((l) => (
                  <option key={l.name} value={l.name} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Landlord Phone
              </label>
              <input
                type="text"
                value={landlordPhone}
                onChange={(e) => setLandlordPhone(e.target.value)}
                placeholder="+254 7XX XXX XXX"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </div>
          </div>

          {/* Assigned Caretaker (enables Caretaker Approval first on Agreements) */}
          <div className="grid grid-cols-1 gap-4 rounded-xl border border-emerald-100 bg-emerald-50/40 p-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-emerald-950">
                Plot-Level Caretaker (Optional — Leave Blank for Direct Agency)
              </label>
              <input
                type="text"
                list="ambua-caretakers-datalist"
                value={caretakerName}
                onChange={(e) => {
                  const val = e.target.value;
                  setCaretakerName(val);
                  const matched = existingCaretakers.find(
                    (c) => c.name.toLowerCase() === val.trim().toLowerCase()
                  );
                  if (matched?.phone) setCaretakerPhone(matched.phone);
                }}
                placeholder="Leave blank if no caretaker on plot"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
              <datalist id="ambua-caretakers-datalist">
                {existingCaretakers.map((c) => (
                  <option key={c.name} value={c.name} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-emerald-950">
                Caretaker Phone
              </label>
              <input
                type="text"
                value={caretakerPhone}
                onChange={(e) => setCaretakerPhone(e.target.value)}
                placeholder="+254 7XX XXX XXX"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
            <p className="text-[11px] text-emerald-800 sm:col-span-2">
              When a caretaker is assigned, new tenancy agreements require{" "}
              <strong>Caretaker Approval</strong> first before Agent & Landlord
              stamping.
            </p>
          </div>

          <fieldset className="space-y-4 rounded-xl border border-hairline p-3.5">
            <legend className="px-1 text-sm font-bold text-slate-900">Collection, commission and due dates</legend>
            <TermsFields form={terms} onChange={setTerms} defaults={agencyDefaults} disabled={termsLocked} />
            {direct ? (
              <div>
                <p className="mb-2 text-xs text-slate-600">
                  Tenants of this plot pay the landlord here. Reminders and receipts show the first one that is filled
                  in.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(
                    [
                      ["landlordTill", "Landlord's Till number"],
                      ["landlordPaybill", "Landlord's Paybill"],
                      ["landlordBankName", "Landlord's bank"],
                      ["landlordBankAccount", "Bank account number"],
                    ] as const
                  ).map(([key, label]) => (
                    <Field key={key} label={label}>
                      <input
                        className={field}
                        maxLength={60}
                        disabled={termsLocked}
                        value={account[key]}
                        onChange={(e) => setAccount({ ...account, [key]: e.target.value })}
                      />
                    </Field>
                  ))}
                </div>
                <div className="mt-3 rounded-xl border border-hairline bg-group p-2.5">
                  <p className="mb-2 text-[11px] font-bold text-slate-700">
                    Split rail — where RENT goes (override; empty follows the landlord / workspace rail)
                  </p>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <Field label="Rent Paybill">
                      <input
                        className={field}
                        maxLength={40}
                        disabled={termsLocked}
                        placeholder="100400"
                        value={splitRails.rentPaybill}
                        onChange={(e) =>
                          setSplitRails({ ...splitRails, rentPaybill: e.target.value })
                        }
                      />
                    </Field>
                    <Field label="Rent Till">
                      <input
                        className={field}
                        maxLength={40}
                        disabled={termsLocked}
                        value={splitRails.rentTill}
                        onChange={(e) => setSplitRails({ ...splitRails, rentTill: e.target.value })}
                      />
                    </Field>
                    <Field label="Rent account name">
                      <input
                        className={field}
                        maxLength={60}
                        disabled={termsLocked}
                        placeholder="benom"
                        value={splitRails.rentAccountName}
                        onChange={(e) =>
                          setSplitRails({ ...splitRails, rentAccountName: e.target.value })
                        }
                      />
                    </Field>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="rounded-xl border border-hairline bg-group p-2.5">
              <p className="mb-2 text-[11px] font-bold text-slate-700">
                Split rail — penalties, viewing &amp; commitment fees, agency charges (empty follows
                the workspace Till 9597373)
              </p>
              <div className="grid gap-2 sm:grid-cols-3">
                <Field label="Penalty Till">
                  <input
                    className={field}
                    maxLength={40}
                    disabled={termsLocked}
                    placeholder="9597373"
                    value={splitRails.penaltyTill}
                    onChange={(e) => setSplitRails({ ...splitRails, penaltyTill: e.target.value })}
                  />
                </Field>
                <Field label="Penalty Paybill">
                  <input
                    className={field}
                    maxLength={40}
                    disabled={termsLocked}
                    value={splitRails.penaltyPaybill}
                    onChange={(e) => setSplitRails({ ...splitRails, penaltyPaybill: e.target.value })}
                  />
                </Field>
                <Field label="Penalty account / owner">
                  <input
                    className={field}
                    maxLength={120}
                    disabled={termsLocked}
                    placeholder="Beavon Atambo"
                    value={splitRails.penaltyAccountName}
                    onChange={(e) =>
                      setSplitRails({ ...splitRails, penaltyAccountName: e.target.value })
                    }
                  />
                </Field>
              </div>
            </div>
            {termsLocked ? (
              <p className="text-xs text-slate-600">Only the agency owner can change these.</p>
            ) : null}
          </fieldset>

          <RepairRoutingFields
            value={routing}
            onChange={updateRouting}
            workspaceDefaults={
              workspaceRouting ?? {
                rentCollectionMode:
                  normalizeRentCollectionMode(agencyDefaults.collectionMode) ?? "direct_to_landlord",
                repairSettlementMode: "landlord_direct",
                autoApproveRepairLimitKes: 0,
              }
            }
            disabled={termsLocked}
            showVendorPicker
            legend="Repair routing for this property"
          />

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Total Units
              </label>
              <input
                type="number"
                min="0"
                value={totalUnits}
                onChange={(e) => setTotalUnits(e.target.value)}
                className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">Water rate (KES per unit)</span>
              <input
                type="number"
                step="0.01"
                min="0"
                max="100000"
                value={waterRate}
                onChange={(e) => setWaterRate(e.target.value)}
                className="num w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">Flat monthly fee (KES)</span>
              <input
                type="number"
                step="1"
                min="0"
                max="100000"
                value={feeAmount}
                onChange={(e) => setFeeAmount(e.target.value)}
                className="num w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">Flat fee name</span>
              <input
                type="text"
                maxLength={60}
                value={feeLabel}
                onChange={(e) => setFeeLabel(e.target.value)}
                placeholder="Garbage and security"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </label>
            <p className="col-span-2 text-[11px] text-slate-500">
              The flat fee is added to each water bill.
            </p>
            <fieldset className="col-span-2">
              <legend className="mb-1.5 block text-xs font-semibold text-slate-700">
                Default water billing mode
              </legend>
              <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Default water billing mode">
                {(
                  [
                    ["direct", "Direct Amount", "Type each tenant's charge directly"],
                    ["metered", "Meter Reading", "Previous → current readings × rate"],
                  ] as const
                ).map(([id, label, hint]) => (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={waterBillingMode === id}
                    onClick={() => setWaterBillingMode(id)}
                    className={`rounded-xl border px-3 py-2 text-left ${
                      waterBillingMode === id
                        ? "border-sky-700 bg-sky-700 text-white"
                        : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <span className="block text-xs font-extrabold">{label}</span>
                    <span className={`block text-[10px] ${waterBillingMode === id ? "text-sky-100" : "text-slate-400"}`}>
                      {hint}
                    </span>
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                New water bills on this plot start in this mode. A single bill can still be
                entered the other way from “Set Water Bill”, and a unit can be pinned to its
                own default from the Water Bills panel.
              </p>
            </fieldset>
            <label className="col-span-2 flex items-start gap-2 text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={remitUtilities}
                onChange={(e) => setRemitUtilities(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-emerald-800"
              />
              Pay water and utility money to the landlord. Untick when the agency pays the utility
              bills.
            </label>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              Notes
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional management notes or utility instructions..."
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
            />
          </div>

          <fieldset>
            <legend className="mb-1.5 block text-xs font-semibold text-slate-700">Managed by</legend>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Managed by">
              {(["AGENT", "LANDLORD"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={managedBy === option}
                  onClick={() => setManagedBy(option)}
                  className={`rounded-xl border px-3 py-2.5 text-left text-sm font-semibold transition ${
                    managedBy === option
                      ? "border-emerald-600 bg-emerald-50 text-emerald-900 ring-2 ring-emerald-600/20"
                      : "border-slate-300 text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {option === "AGENT" ? "Managed by Agent" : "Managed by Landlord"}
                  <span className="mt-0.5 block text-[11px] font-normal text-slate-500">
                    {option === "AGENT" ? "Ambua Nest handles viewings and rent." : "The owner handles viewings and rent."}
                  </span>
                </button>
              ))}
            </div>
          </fieldset>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              House rules (shown in the Tenant Portal)
            </label>
            <textarea
              rows={3}
              value={houseRules}
              maxLength={3000}
              onChange={(e) => setHouseRules(e.target.value)}
              placeholder={"e.g. Quiet hours 10pm–6am. No subletting. Visitors must sign in at the gate…"}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              Plot announcement (shown to tenants)
            </label>
            <textarea
              rows={2}
              value={announcements}
              maxLength={2000}
              onChange={(e) => setAnnouncements(e.target.value)}
              placeholder="Latest plot-wide notice — water interruption, gate works, visiting hours…"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
            />
          </div>

          {canRestrictAgents && (
            <section className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <p className="text-[11px] font-extrabold text-slate-800">
                Field-agent access (optional)
              </p>
              <p className="mt-0.5 text-[10.5px] leading-relaxed text-slate-500">
                Leave every agent unticked for office-wide visibility — any field agent can
                cover this plot. Tick specific agents to restrict it to them.
              </p>
              {fieldAgents.length === 0 ? (
                <p className="mt-2 text-[10.5px] text-slate-500">
                  No field agents in this agency yet. Add them under Office Team.
                </p>
              ) : (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {fieldAgents.map((agent) => {
                    const checked = restrictedAgentIds.includes(agent.id);
                    return (
                      <button
                        key={agent.id}
                        type="button"
                        onClick={() =>
                          setRestrictedAgentIds((prev) =>
                            checked
                              ? prev.filter((id) => id !== agent.id)
                              : [...prev, agent.id]
                          )
                        }
                        className={`rounded-lg border px-2 py-1 text-[10.5px] font-bold transition ${
                          checked
                            ? "border-forest bg-emerald-50 text-emerald-900"
                            : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                        }`}
                        title={agent.email}
                      >
                        {checked ? "✓ " : ""}
                        {agent.fullName}
                      </button>
                    );
                  })}
                </div>
              )}
              {restrictedAgentIds.length === 0 ? (
                <p className="mt-2 text-[10px] font-semibold text-emerald-700">
                  Office-wide visibility (default)
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => setRestrictedAgentIds([])}
                  className="mt-2 text-[10px] font-bold text-forest underline"
                >
                  Clear restriction — allow every field agent
                </button>
              )}
            </section>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-xl bg-forest px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-collected disabled:opacity-60"
            >
              <Save className="h-4 w-4" />
              {saving ? "Saving…" : editingPlot ? "Update Plot" : "Create Plot"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
