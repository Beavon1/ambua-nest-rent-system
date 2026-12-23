"use client";

import React, { useState } from "react";
import { X, UserPlus, Save, AlertCircle, Camera } from "lucide-react";
import type { PlotSummary, TenantLedgerItem } from "@/lib/types";
import { getTodayISO } from "@/lib/format";
import { TenantPortalLinkCard } from "./PortalLinkSecurityControls";

export interface TenantSavePayload {
  id?: string;
  /** Existing vacant unit to fill instead of creating a new one. */
  vacantUnitId?: string;
  plotId: string;
  unitNumber: string;
  fullName: string;
  phone: string;
  idNumber: string;
  monthlyRent: number;
  depositAmount: number;
  arrearsBroughtForward: number;
  status: "active" | "notice" | "vacated" | "vacant";
  lockoutActive: boolean;
  lockoutPenaltyDue: number;
  agreementFeePaid: boolean;
  moveInDate: string;
  notes: string;
}

interface TenantModalProps {
  open: boolean;
  onClose: () => void;
  plots: PlotSummary[];
  editingTenant: TenantLedgerItem | null;
  /** All unit records, used to offer the vacant ones. */
  tenants?: TenantLedgerItem[];
  onOpenPhotos?: (tenant: TenantLedgerItem) => void;
  defaultPlotId?: string;
  defaultVacant?: boolean;
  onSave: (payload: TenantSavePayload) => Promise<void>;
}

export function TenantModal(props: TenantModalProps) {
  if (!props.open) return null;
  return (
    <TenantModalInner
      key={`${props.editingTenant?.id ?? "new-tenant"}-${props.defaultPlotId ?? "all"}-${props.defaultVacant ? "vacant" : "occ"}`}
      {...props}
    />
  );
}

function TenantModalInner({
  onClose,
  plots,
  editingTenant,
  tenants = [],
  onOpenPhotos,
  defaultPlotId,
  defaultVacant = false,
  onSave,
}: TenantModalProps) {
  const [plotId, setPlotId] = useState(
    editingTenant?.plotId ??
      (defaultPlotId && defaultPlotId !== "all"
        ? defaultPlotId
        : plots[0]?.id ?? "")
  );
  const [unitNumber, setUnitNumber] = useState(editingTenant?.unitNumber ?? "");
  const [fullName, setFullName] = useState(editingTenant?.fullName ?? "");
  const [phone, setPhone] = useState(editingTenant?.phone ?? "");
  const [idNumber, setIdNumber] = useState(editingTenant?.idNumber ?? "");
  const [monthlyRent, setMonthlyRent] = useState(
    String(editingTenant?.monthlyRent ?? 7000)
  );
  const [depositAmount, setDepositAmount] = useState(
    String(editingTenant?.depositAmount ?? (defaultVacant ? 0 : 7000))
  );
  const [arrearsBroughtForward, setArrearsBroughtForward] = useState(
    String(editingTenant?.arrearsBroughtForward ?? 0)
  );
  const [status, setStatus] = useState<
    "active" | "notice" | "vacated" | "vacant"
  >(
    editingTenant?.status === "vacated" ||
      editingTenant?.status === "notice" ||
      editingTenant?.status === "vacant"
      ? editingTenant.status
      : defaultVacant
      ? "vacant"
      : "active"
  );
  const [lockoutActive, setLockoutActive] = useState(
    Boolean(editingTenant?.lockoutActive)
  );
  const [lockoutPenaltyDue, setLockoutPenaltyDue] = useState(
    String(editingTenant?.lockoutPenaltyDue || 1000)
  );
  const [agreementFeePaid, setAgreementFeePaid] = useState(
    Boolean(editingTenant?.agreementFeePaid)
  );
  const [moveInDate, setMoveInDate] = useState(
    editingTenant?.moveInDate || (defaultVacant ? "" : getTodayISO())
  );
  const [notes, setNotes] = useState(editingTenant?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vacantUnitId, setVacantUnitId] = useState("");

  const vacantUnits = editingTenant
    ? []
    : tenants.filter((row) => row.plotId === plotId && row.status === "vacant");
  const canFillVacant = status === "active" || status === "notice";
  const chosenUnit = canFillVacant
    ? vacantUnits.find((row) => row.id === vacantUnitId) ?? null
    : null;

  const chooseUnit = (id: string) => {
    setVacantUnitId(id);
    const unit = vacantUnits.find((row) => row.id === id);
    setUnitNumber(unit?.unitNumber ?? "");
    if (unit) setMonthlyRent(String(unit.monthlyRent));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!plotId) {
      setError("Please select a plot.");
      return;
    }
    if (!unitNumber.trim()) {
      setError("Unit number is required.");
      return;
    }
    if (status !== "vacant" && !fullName.trim()) {
      setError("Tenant full name is required (or mark unit as Vacant).");
      return;
    }

    setSaving(true);
    try {
      await onSave({
        id: editingTenant?.id,
        vacantUnitId: chosenUnit?.id,
        plotId,
        unitNumber: unitNumber.trim(),
        fullName:
          fullName.trim() || `Vacant Unit (${unitNumber.trim()})`,
        phone: phone.trim(),
        idNumber: idNumber.trim(),
        monthlyRent: Math.max(0, Number(monthlyRent) || 0),
        depositAmount:
          status === "vacant" ? 0 : Math.max(0, Number(depositAmount) || 0),
        arrearsBroughtForward: Number(arrearsBroughtForward) || 0,
        status,
        lockoutActive,
        lockoutPenaltyDue: lockoutActive
          ? Math.max(0, Number(lockoutPenaltyDue) || 1000)
          : 0,
        agreementFeePaid,
        moveInDate,
        notes: notes.trim(),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save tenant");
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
              <UserPlus className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                {editingTenant ? "Edit Tenant Profile" : "Add New Tenant"}
              </h2>
              <p className="text-xs text-slate-500">
                Assign unit, monthly rent, and occupancy status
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
                Plot
              </label>
              <select
                value={plotId}
                onChange={(e) => {
                  setPlotId(e.target.value);
                  if (vacantUnitId) {
                    setVacantUnitId("");
                    setUnitNumber("");
                  }
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                required
              >
                {plots.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.landlordName})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Unit No.
              </label>
              <input
                type="text"
                value={unitNumber}
                onChange={(e) => setUnitNumber(e.target.value)}
                readOnly={Boolean(chosenUnit)}
                placeholder="e.g. A6"
                className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                required
              />
            </div>
          </div>

          {canFillVacant && vacantUnits.length > 0 && (
            <label className="block text-xs font-semibold text-slate-700">
              Existing vacant unit
              <select
                value={chosenUnit?.id ?? ""}
                onChange={(e) => chooseUnit(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              >
                <option value="">None, this is a new unit</option>
                {vacantUnits.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    Unit {unit.unitNumber} (KES {unit.monthlyRent.toLocaleString("en-KE")}/month)
                  </option>
                ))}
              </select>
              {chosenUnit && (
                <span className="mt-1 block font-normal text-slate-500">
                  The tenant moves into this unit. Change the monthly rent below if it is
                  different now.
                </span>
              )}
            </label>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              {status === "vacant"
                ? "Unit Label / Description (Optional for Vacant Unit)"
                : "Tenant Full Name"}
            </label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder={
                status === "vacant"
                  ? "e.g. Vacant 1-Bedroom Unit"
                  : "e.g. Grace Wanjiku Kamau"
              }
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              required={status !== "vacant"}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Phone Number
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="0712 345 678"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                National ID (Optional)
              </label>
              <input
                type="text"
                value={idNumber}
                onChange={(e) => setIdNumber(e.target.value)}
                placeholder="32901844"
                className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Monthly Rent (KES)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={monthlyRent}
                onChange={(e) => setMonthlyRent(e.target.value)}
                className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                required
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Deposit (KES)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={depositAmount}
                onChange={(e) => setDepositAmount(e.target.value)}
                className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Arrears B/F (KES)
              </label>
              <input
                type="number"
                step="any"
                value={arrearsBroughtForward}
                onChange={(e) => setArrearsBroughtForward(e.target.value)}
                className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Occupancy Status
              </label>
              <select
                value={status}
                onChange={(e) =>
                  setStatus(
                    e.target.value as
                      | "active"
                      | "notice"
                      | "vacated"
                      | "vacant"
                  )
                }
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              >
                <option value="active">Active Tenant</option>
                <option value="vacant">Vacant Unit (Available)</option>
                <option value="notice">On 30-Day Vacate Notice</option>
                <option value="vacated">Vacated</option>
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Move-In Date
              </label>
              <input
                type="date"
                value={moveInDate}
                onChange={(e) => setMoveInDate(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </div>
          </div>

          {/* Lockout Penalty & Agreement Fee Controls */}
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs sm:grid-cols-2">
            <label className="flex items-center gap-2 font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={agreementFeePaid}
                onChange={(e) => setAgreementFeePaid(e.target.checked)}
                className="h-4 w-4 accent-[#064E3B]"
              />
              KES 1,000 Agreement Fee Paid
            </label>

            <div className="space-y-1.5">
              <label className="flex items-center gap-2 font-semibold text-red-700">
                <input
                  type="checkbox"
                  checked={lockoutActive}
                  onChange={(e) => setLockoutActive(e.target.checked)}
                  className="h-4 w-4 accent-red-600"
                />
                Unit Locked Out (+KES 1,000 Penalty)
              </label>
              {lockoutActive && (
                <input
                  type="number"
                  min="0"
                  value={lockoutPenaltyDue}
                  onChange={(e) => setLockoutPenaltyDue(e.target.value)}
                  className="font-numeric w-full rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-bold text-red-800"
                />
              )}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              Notes
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional tenant remarks..."
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
            />
          </div>

          {editingTenant && onOpenPhotos && (
            <button
              type="button"
              onClick={() => onOpenPhotos(editingTenant)}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              <Camera className="h-4 w-4" />
              Move-in condition photos
            </button>
          )}

          {editingTenant && (
            <TenantPortalLinkCard
              tenantId={editingTenant.id}
              tenantName={editingTenant.fullName}
              tenantPhone={editingTenant.phone}
            />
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
              className="inline-flex items-center gap-2 rounded-xl bg-[#064E3B] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#047857] disabled:opacity-60"
            >
              <Save className="h-4 w-4" />
              {saving
                ? "Saving…"
                : editingTenant
                ? "Update Tenant"
                : "Add Tenant"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
