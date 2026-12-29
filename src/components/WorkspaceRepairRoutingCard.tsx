"use client";

/**
 * Workspace Settings → Repair Routing.
 *
 * Sets the two independent workspace defaults plus the auto-approve ceiling.
 * Every property inherits these until it sets its own override in the Plot /
 * Property editor — which is what lets one agency mix direct-to-landlord and
 * agency-collected properties, and mix landlord-paid and agency-paid repairs.
 */
import React, { useCallback, useEffect, useState } from "react";
import type { Agency } from "@/lib/types";
import {
  RepairRoutingFields,
  emptyRepairRoutingState,
  workspaceRepairRoutingPatch,
  type RepairRoutingState,
} from "./RepairRoutingFields";
import { api, card, errorText, primaryButton } from "./ui-kit";

interface AgencyRoutingRow {
  defaultRentCollectionMode?: string;
  defaultRepairSettlementMode?: string;
  autoApproveRepairLimitKes?: number | string | null;
}

export function stateFromAgency(agency: AgencyRoutingRow | null | undefined): RepairRoutingState {
  return {
    rentCollectionMode: agency?.defaultRentCollectionMode ?? "direct_to_landlord",
    repairSettlementMode: agency?.defaultRepairSettlementMode ?? "landlord_direct",
    autoApproveRepairLimitKes: String(Number(agency?.autoApproveRepairLimitKes ?? 0) || 0),
    defaultVendorId: "",
    autoDispatchAssignedVendor: true,
  };
}

export function WorkspaceRepairRoutingCard({
  canEdit,
  onSaved,
}: {
  canEdit: boolean;
  /** Lets the dashboard refresh its workspace payload after a save. */
  onSaved?: () => void;
}) {
  const [state, setState] = useState<RepairRoutingState | null>(null);
  const [saved, setSaved] = useState<RepairRoutingState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);

  const show = useCallback((agency: AgencyRoutingRow) => {
    const next = stateFromAgency(agency);
    setState(next);
    setSaved(next);
  }, []);

  useEffect(() => {
    api<{ agency: AgencyRoutingRow }>("/api/agency")
      .then((data) => show(data.agency))
      .catch((error) => setMessage({ bad: true, text: errorText(error) }));
  }, [show]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!state) return;
    setBusy(true);
    setMessage(null);
    try {
      const data = await api<{ agency: Agency }>("/api/agency", {
        method: "PATCH",
        body: JSON.stringify(workspaceRepairRoutingPatch(state)),
      });
      show(data.agency);
      setMessage({
        bad: false,
        text: "Saved. Properties without their own routing follow these defaults from now on.",
      });
      onSaved?.();
    } catch (error) {
      setMessage({ bad: true, text: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className={`${card} mb-4`} id="repair-routing">
      <h2 className="text-lg font-bold text-slate-900">Maintenance &amp; vendor dispatch</h2>
      <p className="mb-4 max-w-prose text-sm text-slate-600">
        These are workspace defaults, not global rules. Any property can override the rent flow,
        the service-provider payment mode, its auto-approve limit and its default fundi. Rent flow
        and who pays the fundi are independent: a landlord may collect rent directly and still ask
        the agency to advance a fundi, or let the agency collect rent and pay every fundi themselves.
      </p>
      {state ? (
        <RepairRoutingFields
          value={state}
          onChange={(patch) => setState((current) => ({ ...(current ?? state), ...patch }))}
          disabled={!canEdit}
          legend="Workspace defaults"
        />
      ) : message ? null : (
        <div className="h-48 animate-pulse rounded-xl bg-group" aria-label="Loading repair routing" />
      )}
      {message ? (
        <p
          role={message.bad ? "alert" : "status"}
          className={`mt-3 text-sm font-medium ${message.bad ? "text-rose-700" : "text-emerald-800"}`}
        >
          {message.text}
        </p>
      ) : null}
      {canEdit && state ? (
        <button
          className={`${primaryButton} mt-4`}
          disabled={busy || JSON.stringify(state) === JSON.stringify(saved)}
        >
          {busy ? "Saving…" : "Save routing defaults"}
        </button>
      ) : canEdit ? null : (
        <p className="mt-3 text-sm text-slate-600">Only the agency owner can change these.</p>
      )}
    </form>
  );
}
