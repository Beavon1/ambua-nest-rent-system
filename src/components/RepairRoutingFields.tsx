"use client";

/**
 * Rent flow + service-provider payment selectors, shared by Workspace Settings
 * and the Plot / Property edit form.
 *
 * A property may follow the workspace on each setting, so `""` means "workspace
 * default" when `workspaceDefaults` is provided. The labels are the business
 * words the office uses — the ids stay stable for the API.
 */
import React, { useEffect, useState } from "react";
import {
  REPAIR_SETTLEMENT_MODES,
  RENT_COLLECTION_MODES,
  legacyCollectionMode,
  normalizeRentCollectionMode,
  normalizeRepairSettlementMode,
  repairSettlementModeLabel,
  rentCollectionModeLabel,
  vendorTradeLabel,
} from "@/lib/repair-routing";
import { Field, field } from "./ui-kit";

export interface RepairRoutingState {
  rentCollectionMode: string;
  repairSettlementMode: string;
  autoApproveRepairLimitKes: string;
  defaultVendorId: string;
  autoDispatchAssignedVendor: boolean;
}

export interface WorkspaceRoutingDefaults {
  rentCollectionMode: string;
  repairSettlementMode: string;
  autoApproveRepairLimitKes: number;
}

export function emptyRepairRoutingState(): RepairRoutingState {
  return {
    rentCollectionMode: "",
    repairSettlementMode: "",
    autoApproveRepairLimitKes: "",
    defaultVendorId: "",
    autoDispatchAssignedVendor: true,
  };
}

interface VendorOption {
  id: string;
  name: string;
  trade: string;
  area: string;
  scope: string;
  landlordName?: string;
}

/** Loads the workspace fundis for the "Default Property Fundi" picker. */
function useVendorOptions(enabled: boolean) {
  const [vendors, setVendors] = useState<VendorOption[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/vendors", { cache: "no-store" });
        const data = (await response.json().catch(() => ({}))) as {
          vendors?: VendorOption[];
          error?: string;
        };
        if (cancelled) return;
        if (!response.ok) throw new Error(data.error || "Could not load fundis.");
        setVendors((data.vendors ?? []).filter((vendor) => vendor.scope === "agency" || vendor.scope === "landlord"));
        setError("");
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load fundis.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return { vendors, error };
}

export function RepairRoutingFields({
  value,
  onChange,
  workspaceDefaults,
  disabled = false,
  showVendorPicker = false,
  legend = "Repair routing",
}: {
  value: RepairRoutingState;
  onChange: (patch: Partial<RepairRoutingState>) => void;
  /** Present when editing a property: adds "Workspace default (…)" options. */
  workspaceDefaults?: WorkspaceRoutingDefaults;
  disabled?: boolean;
  /** Workspace Settings does not pick a fundi; Plot / Property edit does. */
  showVendorPicker?: boolean;
  legend?: string;
}) {
  const { vendors, error } = useVendorOptions(showVendorPicker);
  const rentMode =
    normalizeRentCollectionMode(value.rentCollectionMode) ??
    normalizeRentCollectionMode(workspaceDefaults?.rentCollectionMode) ??
    "direct_to_landlord";
  const settlementMode =
    normalizeRepairSettlementMode(value.repairSettlementMode) ??
    normalizeRepairSettlementMode(workspaceDefaults?.repairSettlementMode) ??
    "landlord_direct";
  const rentHint = RENT_COLLECTION_MODES.find((item) => item.id === rentMode)?.hint ?? "";
  const settlementHint =
    REPAIR_SETTLEMENT_MODES.find((item) => item.id === settlementMode)?.hint ?? "";

  return (
    <fieldset className="space-y-3 rounded-xl border border-hairline p-3.5">
      <legend className="px-1 text-sm font-bold text-slate-900">{legend}</legend>

      <Field label="Rent Collection Flow">
        <select
          className={field}
          disabled={disabled}
          value={value.rentCollectionMode}
          onChange={(event) => onChange({ rentCollectionMode: event.target.value })}
        >
          {workspaceDefaults ? (
            <option value="">
              Workspace default ({rentCollectionModeLabel(workspaceDefaults.rentCollectionMode)})
            </option>
          ) : null}
          {RENT_COLLECTION_MODES.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </Field>
      <p className="text-xs text-slate-600">{rentHint}</p>

      <Field label="Service Provider Payment">
        <select
          className={field}
          disabled={disabled}
          value={value.repairSettlementMode}
          onChange={(event) => onChange({ repairSettlementMode: event.target.value })}
        >
          {workspaceDefaults ? (
            <option value="">
              Workspace default ({repairSettlementModeLabel(workspaceDefaults.repairSettlementMode)})
            </option>
          ) : null}
          {REPAIR_SETTLEMENT_MODES.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </Field>
      <p className="text-xs text-slate-600">{settlementHint}</p>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Auto-Approve Repair Limit (KSh)">
          <input
            className={`${field} num`}
            type="number"
            inputMode="decimal"
            min={0}
            step="1"
            disabled={disabled}
            placeholder={
              workspaceDefaults
                ? `Workspace default (KSh ${workspaceDefaults.autoApproveRepairLimitKes.toLocaleString("en-KE")})`
                : "0 = always ask the landlord"
            }
            value={value.autoApproveRepairLimitKes}
            onChange={(event) => onChange({ autoApproveRepairLimitKes: event.target.value })}
          />
        </Field>
        {showVendorPicker ? (
          <Field label="Default Property Fundi">
            <select
              className={field}
              disabled={disabled}
              value={value.defaultVendorId}
              onChange={(event) => onChange({ defaultVendorId: event.target.value })}
            >
              <option value="">No default fundi</option>
              {vendors.map((vendor) => (
                <option key={vendor.id} value={vendor.id}>
                  {vendor.name} · {vendorTradeLabel(vendor.trade)}
                  {vendor.scope === "landlord" && vendor.landlordName ? ` · ${vendor.landlordName}` : ""}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
      </div>
      <p className="text-xs text-slate-600">
        {value.autoApproveRepairLimitKes.trim() === "" && workspaceDefaults
          ? `Repairs above KSh ${workspaceDefaults.autoApproveRepairLimitKes.toLocaleString("en-KE")}, or any repair when the limit is 0, wait for the landlord's approval.`
          : "A repair at or under this limit is dispatched to the assigned fundi without waiting for the landlord. 0 means every repair asks first."}
      </p>

      {showVendorPicker ? (
        <label className="flex items-start gap-2 rounded-lg border border-hairline px-3 py-2 text-xs text-slate-700">
          <input
            type="checkbox"
            className="mt-0.5"
            disabled={disabled}
            checked={value.autoDispatchAssignedVendor}
            onChange={(event) => onChange({ autoDispatchAssignedVendor: event.target.checked })}
          />
          <span>
            <strong className="block text-slate-900">Auto-dispatch the assigned fundi</strong>
            Send in-limit repairs straight to the service provider. Turn this off to approve every
            repair yourself first.
          </span>
        </label>
      ) : null}

      {error ? <p className="text-xs text-rose-700">{error}</p> : null}
      {!workspaceDefaults && value.rentCollectionMode === "" ? (
        <p className="text-xs text-slate-500">
          Actual workspace default: {rentCollectionModeLabel(value.rentCollectionMode)}.
        </p>
      ) : null}
    </fieldset>
  );
}

/** Maps the state to the plot API body (null / "" = follow the workspace). */
export function plotRepairRoutingPatch(value: RepairRoutingState) {
  const rent = normalizeRentCollectionMode(value.rentCollectionMode);
  return {
    rentCollectionMode: rent ?? "",
    repairSettlementMode: normalizeRepairSettlementMode(value.repairSettlementMode) ?? "",
    autoApproveRepairLimitKes:
      value.autoApproveRepairLimitKes.trim() === ""
        ? null
        : Math.max(0, Number(value.autoApproveRepairLimitKes) || 0),
    defaultVendorId: value.defaultVendorId || null,
    autoDispatchAssignedVendor: value.autoDispatchAssignedVendor,
    /** Mirrors the legacy selector so both stay in step in the same request. */
    collectionMode: rent ? legacyCollectionMode(rent) : "",
  };
}

/** Maps the state to the workspace (agency) API body. */
export function workspaceRepairRoutingPatch(value: RepairRoutingState) {
  return {
    defaultRentCollectionMode:
      normalizeRentCollectionMode(value.rentCollectionMode) ?? "direct_to_landlord",
    defaultRepairSettlementMode:
      normalizeRepairSettlementMode(value.repairSettlementMode) ?? "landlord_direct",
    autoApproveRepairLimitKes: Math.max(0, Number(value.autoApproveRepairLimitKes) || 0),
  };
}
