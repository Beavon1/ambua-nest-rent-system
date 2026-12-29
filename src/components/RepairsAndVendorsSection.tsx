"use client";

/**
 * Repairs & Fundis console.
 *
 * Two halves of the same workflow:
 *   • left  — every maintenance ticket, with a 1-click Dispatch / Reassign Fundi,
 *             the quote/final cost, the landlord decision and the settlement
 *             override (owner only, because it changes money on statements);
 *   • right — the Vendors / Fundis directory, including both agency-wide fundis
 *             and each landlord's own preferred fundi.
 *
 * The panel is deliberately additive: it only ever writes maintenance routing
 * fields. Nothing here touches commission, M-Pesa Till 9597373, viewing or
 * commitment fees, or receipts.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  BadgeCheck,
  Loader2,
  Phone,
  Plus,
  RefreshCw,
  UserRound,
  Wrench,
} from "lucide-react";
import { formatKES, formatShortDate } from "@/lib/format";
import {
  LANDLORD_APPROVAL_STATUSES,
  REPAIR_SETTLEMENT_MODES,
  VENDOR_TRADES,
  type LandlordApprovalStatus,
} from "@/lib/repair-routing";
import {
  Pill,
  api,
  card,
  errorText,
  field,
  primaryButton,
  quietButton,
  type PillTone,
} from "./ui-kit";

interface VendorRow {
  id: string;
  name: string;
  trade: string;
  tradeLabel: string;
  phone: string;
  area: string;
  landlordId: string;
  landlordName: string;
  scope: "agency" | "landlord";
}

interface TicketRow {
  id: string;
  title: string;
  description: string;
  priority: string;
  status: string;
  plotId: string;
  plotName: string;
  plotArea: string;
  landlordName: string;
  landlordPhone: string;
  unitNumber: string;
  tenantName: string;
  tenantPhone: string;
  reportedByName: string;
  categoryLabel: string;
  photoCount: number;
  photoUrls: string[];
  createdAt: string;
  resolvedAt: string;
  vendor: { id: string; name: string; trade: string; tradeLabel: string; phone: string } | null;
  estimatedCostKes: number | null;
  actualCostKes: number | null;
  landlordApprovalStatus: LandlordApprovalStatus;
  landlordApprovalLabel: string;
  settlementMode: string;
  settlementLabel: string;
  vendorDispatchedAt: string;
  landlordNotifiedAt: string;
  effectiveRules: {
    rentCollectionLabel: string;
    repairSettlementLabel: string;
    autoApproveRepairLimitKes: number;
    autoDispatchAssignedVendor: boolean;
  };
}

interface MaintenanceResponse {
  tickets: TicketRow[];
  vendors: VendorRow[];
}

const STATUS_TONE: Record<string, PillTone> = {
  open: "warn",
  in_progress: "warn",
  resolved: "good",
};

const APPROVAL_TONE: Record<string, PillTone> = {
  pending: "warn",
  approved: "good",
  auto_approved_under_limit: "good",
  landlord_self_handling: "neutral",
};

export function RepairsAndVendorsSection({
  onToast,
  canOverrideSettlement,
}: {
  onToast: (type: "success" | "error" | "info", text: string) => void;
  /** FALSE for office managers / field agents — settlement changes are the CEO's. */
  canOverrideSettlement: boolean;
}) {
  const [tickets, setTickets] = useState<TicketRow[]>([]);
  const [vendors, setVendors] = useState<VendorRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<MaintenanceResponse>(
        `/api/maintenance?limit=120${statusFilter ? `&status=${statusFilter}` : ""}`
      );
      setTickets(data.tickets ?? []);
      setVendors(data.vendors ?? []);
      setError("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  const run = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    try {
      await work();
      await load();
    } catch (err) {
      onToast("error", errorText(err));
    } finally {
      setBusy("");
    }
  };

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return tickets;
    return tickets.filter((ticket) =>
      [ticket.title, ticket.plotName, ticket.unitNumber, ticket.tenantName, ticket.tenantPhone, ticket.landlordName]
        .join(" ")
        .toLowerCase()
        .includes(needle)
    );
  }, [tickets, search]);

  return (
    <div className="space-y-4">
      <div className={`${card} flex flex-wrap items-end justify-between gap-3`}>
        <div>
          <h2 className="text-lg font-bold text-slate-900">Repairs &amp; fundi dispatch</h2>
          <p className="max-w-prose text-sm text-slate-600">
            Every repair notifies the agency and the landlord immediately. In-limit repairs are
            dispatched to the assigned fundi; everything else waits for the landlord&apos;s
            decision. Rent flow and who pays the fundi are separate settings per property.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs font-semibold text-slate-600">
            <span className="mb-1 block">Status</span>
            <select
              className={`${field} min-w-36`}
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
            >
              <option value="">All tickets</option>
              <option value="open">Open</option>
              <option value="in_progress">In progress</option>
              <option value="resolved">Resolved</option>
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-600">
            <span className="mb-1 block">Search</span>
            <input
              className={`${field} min-w-52`}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Plot, unit, tenant, landlord"
            />
          </label>
          <button type="button" className={quietButton} onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>

      {error ? (
        <p className={`${card} text-sm font-semibold text-rose-700`} role="alert">
          {error}
        </p>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-3 xl:col-span-2">
          {loading && tickets.length === 0 ? (
            <div className={`${card} h-40 animate-pulse bg-group`} aria-label="Loading tickets" />
          ) : null}
          {!loading && visible.length === 0 ? (
            <p className={`${card} text-sm text-slate-600`}>
              No repairs match this filter. Tickets raised from the tenant, caretaker or landlord
              portal appear here the moment they are sent.
            </p>
          ) : null}
          {visible.map((ticket) => (
            <TicketCard
              key={ticket.id}
              ticket={ticket}
              vendors={vendors}
              busy={busy}
              canOverrideSettlement={canOverrideSettlement}
              onAction={run}
              onToast={onToast}
            />
          ))}
        </div>

        <div className="space-y-3">
          <VendorDirectory
            vendors={vendors}
            busy={busy}
            onAction={run}
            onToast={onToast}
          />
        </div>
      </div>
    </div>
  );
}

function TicketCard({
  ticket,
  vendors,
  busy,
  canOverrideSettlement,
  onAction,
  onToast,
}: {
  ticket: TicketRow;
  vendors: VendorRow[];
  busy: string;
  canOverrideSettlement: boolean;
  onAction: (key: string, work: () => Promise<void>) => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}) {
  const [vendorId, setVendorId] = useState(ticket.vendor?.id ?? "");
  const [estimate, setEstimate] = useState(
    ticket.estimatedCostKes === null ? "" : String(ticket.estimatedCostKes)
  );
  const [actual, setActual] = useState(
    ticket.actualCostKes === null ? "" : String(ticket.actualCostKes)
  );
  const [settlement, setSettlement] = useState(ticket.settlementMode);
  const [note, setNote] = useState("");

  // Re-seed the editable fields when a refresh brings a different version of
  // the ticket (React's "adjust state during render" pattern — cheaper and
  // safer than a setState effect).
  const [seenTicket, setSeenTicket] = useState(ticket);
  if (seenTicket !== ticket) {
    setSeenTicket(ticket);
    setVendorId(ticket.vendor?.id ?? "");
    setEstimate(ticket.estimatedCostKes === null ? "" : String(ticket.estimatedCostKes));
    setActual(ticket.actualCostKes === null ? "" : String(ticket.actualCostKes));
    setSettlement(ticket.settlementMode);
  }

  const patch = (body: Record<string, unknown>) =>
    api(`/api/maintenance/${encodeURIComponent(ticket.id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });

  const dispatchKey = `dispatch-${ticket.id}`;

  return (
    <article className={`${card} space-y-3`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
            <Wrench className="h-4 w-4 text-emerald-700" />
            <span className="truncate">{ticket.title}</span>
          </h3>
          <p className="mt-0.5 text-[11px] font-semibold text-slate-500">
            {ticket.plotName}
            {ticket.unitNumber ? ` · Unit ${ticket.unitNumber}` : " · Whole property"}
            {ticket.plotArea ? ` · ${ticket.plotArea}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Pill tone={STATUS_TONE[ticket.status] ?? "neutral"}>{ticket.status.replace("_", " ")}</Pill>
          <Pill tone={ticket.priority === "high" ? "bad" : "neutral"}>{ticket.priority}</Pill>
          <Pill tone={APPROVAL_TONE[ticket.landlordApprovalStatus] ?? "warn"}>
            {ticket.landlordApprovalLabel}
          </Pill>
        </div>
      </div>

      {ticket.description ? (
        <p className="text-[12px] leading-relaxed text-slate-700">{ticket.description}</p>
      ) : null}

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600">
        <span>{ticket.categoryLabel}</span>
        <span>Raised by {ticket.reportedByName || "portal user"}</span>
        {ticket.tenantPhone ? (
          <span className="inline-flex items-center gap-1">
            <Phone className="h-3 w-3" /> {ticket.tenantPhone}
          </span>
        ) : null}
        <span>{formatShortDate(ticket.createdAt)}</span>
        <span className="font-semibold text-slate-800">{ticket.settlementLabel}</span>
        <span>{ticket.effectiveRules.rentCollectionLabel}</span>
      </div>

      {ticket.photoUrls.length ? (
        <div className="flex flex-wrap gap-2">
          {ticket.photoUrls.map((url) => (
            // Photos are served by an expiring signed capability URL.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={url}
              src={url}
              alt="Repair photo"
              className="h-20 w-20 rounded-lg border border-hairline object-cover"
            />
          ))}
        </div>
      ) : ticket.photoCount ? (
        <p className="text-[11px] text-slate-500">
          {ticket.photoCount} repair photo{ticket.photoCount === 1 ? "" : "s"} on file (open the
          tenant portal to view).
        </p>
      ) : null}

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-[11px] font-semibold text-slate-600">
          <span className="mb-1 block">Fundi</span>
          <select className={field} value={vendorId} onChange={(event) => setVendorId(event.target.value)}>
            <option value="">Lookup by priority (landlord → property → agency)</option>
            {vendors.map((vendor) => (
              <option key={vendor.id} value={vendor.id}>
                {vendor.name} · {vendor.tradeLabel}
                {vendor.landlordId ? ` · ${vendor.landlordName || "landlord"}` : ""}
              </option>
            ))}
          </select>
        </label>
        <div className="flex items-end gap-2">
          <button
            type="button"
            className={primaryButton}
            disabled={busy === dispatchKey}
            onClick={() =>
              void onAction(dispatchKey, async () => {
                await patch({ action: ticket.vendor ? "reassign" : "dispatch", vendorId: vendorId || undefined, note });
                onToast("success", `${ticket.vendor ? "Reassignment" : "Dispatch"} sent for “${ticket.title}”.`);
                setNote("");
              })
            }
          >
            {busy === dispatchKey ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wrench className="h-4 w-4" />}
            {ticket.vendor ? "Reassign Fundi" : "Dispatch Fundi"}
          </button>
          {ticket.landlordApprovalStatus !== "pending" ? (
            <button
              type="button"
              className={quietButton}
              disabled={busy === `hold-${ticket.id}`}
              onClick={() =>
                void onAction(`hold-${ticket.id}`, async () => {
                  await patch({ action: "request_landlord_approval", note });
                  onToast("success", "Held for landlord approval.");
                })
              }
            >
              Ask landlord
            </button>
          ) : null}
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        <label className="text-[11px] font-semibold text-slate-600">
          <span className="mb-1 block">Quoted cost (KSh)</span>
          <input
            className={`${field} num`}
            type="number"
            min={0}
            step="0.01"
            value={estimate}
            onChange={(event) => setEstimate(event.target.value)}
          />
        </label>
        <label className="text-[11px] font-semibold text-slate-600">
          <span className="mb-1 block">Final cost (KSh)</span>
          <input
            className={`${field} num`}
            type="number"
            min={0}
            step="0.01"
            value={actual}
            onChange={(event) => setActual(event.target.value)}
          />
        </label>
        <div className="flex items-end">
          <button
            type="button"
            className={quietButton}
            disabled={busy === `cost-${ticket.id}`}
            onClick={() =>
              void onAction(`cost-${ticket.id}`, async () => {
                await patch({
                  action: "costs",
                  estimatedCostKes: estimate.trim() === "" ? null : Number(estimate),
                  actualCostKes: actual.trim() === "" ? null : Number(actual),
                });
                onToast("success", "Costs saved.");
              })
            }
          >
            Save costs
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-2 border-t border-hairline pt-2">
        <label className="min-w-56 flex-1 text-[11px] font-semibold text-slate-600">
          <span className="mb-1 block">Settlement override</span>
          <select
            className={field}
            value={settlement}
            disabled={!canOverrideSettlement}
            onChange={(event) => setSettlement(event.target.value)}
          >
            {REPAIR_SETTLEMENT_MODES.map((mode) => (
              <option key={mode.id} value={mode.id}>
                {mode.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={quietButton}
          disabled={!canOverrideSettlement || busy === `mode-${ticket.id}` || settlement === ticket.settlementMode}
          onClick={() =>
            void onAction(`mode-${ticket.id}`, async () => {
              await patch({ action: "settlement_mode", settlementMode: settlement });
              onToast("success", "Settlement mode updated and audited.");
            })
          }
          title={canOverrideSettlement ? undefined : "Only the agency owner can change settlement"}
        >
          Save settlement
        </button>
        <input
          className={`${field} min-w-44 flex-1`}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Note for the fundi / landlord (optional)"
        />
        <button
          type="button"
          className={quietButton}
          disabled={busy === `resolve-${ticket.id}`}
          onClick={() =>
            void onAction(`resolve-${ticket.id}`, async () => {
              await patch({
                action: ticket.status === "resolved" ? "reopen" : "resolve",
                ...(ticket.status === "resolved"
                  ? {}
                  : { actualCostKes: actual.trim() === "" ? undefined : Number(actual) }),
              });
              onToast("success", ticket.status === "resolved" ? "Ticket reopened." : "Repair resolved.");
            })
          }
        >
          {ticket.status === "resolved" ? "Reopen" : "Mark resolved"}
        </button>
      </div>

      <p className="text-[10.5px] text-slate-500">
        {ticket.vendor ? `Fundi: ${ticket.vendor.name} (${ticket.vendor.tradeLabel})` : "No fundi assigned yet"}
        {ticket.vendorDispatchedAt ? ` · dispatched ${formatShortDate(ticket.vendorDispatchedAt)}` : ""}
        {ticket.estimatedCostKes !== null ? ` · quote ${formatKES(ticket.estimatedCostKes)}` : ""}
        {ticket.actualCostKes !== null ? ` · final ${formatKES(ticket.actualCostKes)}` : ""}
        {` · limit ${ticket.effectiveRules.autoApproveRepairLimitKes > 0 ? formatKES(ticket.effectiveRules.autoApproveRepairLimitKes) : "always ask"}`}
        {ticket.effectiveRules.autoDispatchAssignedVendor ? " · auto-dispatch on" : " · auto-dispatch off"}
      </p>
    </article>
  );
}

function VendorDirectory({
  vendors,
  busy,
  onAction,
  onToast,
}: {
  vendors: VendorRow[];
  busy: string;
  onAction: (key: string, work: () => Promise<void>) => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    name: "",
    trade: "general",
    phone: "",
    area: "",
    landlordPhone: "",
    landlordName: "",
  });

  const estateCount = vendors.filter((vendor) => vendor.scope === "agency").length;
  const landlordCount = vendors.filter((vendor) => vendor.scope === "landlord").length;

  const save = () =>
    onAction("vendor-create", async () => {
      if (!form.name.trim()) throw new Error("A fundi needs a name.");
      await api("/api/vendors", {
        method: "POST",
        body: JSON.stringify({
          name: form.name,
          trade: form.trade,
          phone: form.phone,
          area: form.area,
          landlordPhone: form.landlordPhone,
          landlordName: form.landlordName,
        }),
      });
      setForm({ name: "", trade: "general", phone: "", area: "", landlordPhone: "", landlordName: "" });
      setOpen(false);
      onToast("success", "Fundi added to the directory.");
    });

  return (
    <div className={`${card} space-y-3`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
            <BadgeCheck className="h-4 w-4 text-emerald-700" /> Vendors / fundis
          </h3>
          <p className="text-[11px] text-slate-500">
            {estateCount} agency · {landlordCount} landlord-assigned
          </p>
        </div>
        <button type="button" className={quietButton} onClick={() => setOpen((value) => !value)}>
          <Plus className="h-3.5 w-3.5" /> {open ? "Close" : "Add"}
        </button>
      </div>

      {open ? (
        <form
          className="space-y-2 rounded-xl border border-hairline p-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <input
            className={field}
            placeholder="Fundi name"
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
            required
          />
          <div className="grid grid-cols-2 gap-2">
            <select
              className={field}
              value={form.trade}
              onChange={(event) => setForm({ ...form, trade: event.target.value })}
            >
              {VENDOR_TRADES.map((trade) => (
                <option key={trade.id} value={trade.id}>
                  {trade.label}
                </option>
              ))}
            </select>
            <input
              className={field}
              placeholder="Phone (07…)"
              value={form.phone}
              onChange={(event) => setForm({ ...form, phone: event.target.value })}
            />
          </div>
          <input
            className={field}
            placeholder="Area / estate covered"
            value={form.area}
            onChange={(event) => setForm({ ...form, area: event.target.value })}
          />
          <input
            className={field}
            placeholder="Landlord phone (blank = agency-wide fundi)"
            value={form.landlordPhone}
            onChange={(event) => setForm({ ...form, landlordPhone: event.target.value })}
          />
          {form.landlordPhone.trim() ? (
            <input
              className={field}
              placeholder="Landlord name"
              value={form.landlordName}
              onChange={(event) => setForm({ ...form, landlordName: event.target.value })}
            />
          ) : null}
          <button className={`${primaryButton} w-full`} disabled={busy === "vendor-create"}>
            {busy === "vendor-create" ? "Saving…" : "Add fundi"}
          </button>
        </form>
      ) : null}

      <ul className="divide-y divide-hairline">
        {vendors.length === 0 ? (
          <li className="py-2 text-[11px] text-slate-500">
            No fundis yet. Add plumbing, electrical and general fundis so repairs can be dispatched
            straight from a ticket.
          </li>
        ) : null}
        {vendors.map((vendor) => (
          <li key={vendor.id} className="flex items-start justify-between gap-2 py-2">
            <div className="min-w-0">
              <p className="truncate text-[12px] font-bold text-slate-800">
                {vendor.name}{" "}
                <span className="font-semibold text-slate-500">· {vendor.tradeLabel}</span>
              </p>
              <p className="text-[10.5px] text-slate-500">
                {vendor.phone || "No phone"}
                {vendor.area ? ` · ${vendor.area}` : ""}
              </p>
              <p className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500">
                {vendor.scope === "landlord" ? <UserRound className="h-3 w-3" /> : <BadgeCheck className="h-3 w-3" />}
                {vendor.scope === "landlord" ? vendor.landlordName || "Landlord fundi" : "Agency fundi"}
              </p>
            </div>
            <button
              type="button"
              className="text-[10.5px] font-bold text-rose-700 hover:underline"
              disabled={busy === `vendor-off-${vendor.id}`}
              onClick={() =>
                void onAction(`vendor-off-${vendor.id}`, async () => {
                  await api(`/api/vendors/${encodeURIComponent(vendor.id)}`, { method: "DELETE" });
                  onToast("success", `${vendor.name} deactivated.`);
                })
              }
            >
              Deactivate
            </button>
          </li>
        ))}
      </ul>

      <div className="rounded-lg bg-group p-2 text-[10.5px] text-slate-600">
        Lookup priority on every repair: <strong>landlord&apos;s own fundi</strong> → <strong>property default fundi</strong> →{" "}
        <strong>agency fundi matching the trade and area</strong>.
      </div>
      <p className="text-[10px] text-slate-400">
        Landlord approval states: {LANDLORD_APPROVAL_STATUSES.map((status) => status.label).join(" · ")}.
      </p>
    </div>
  );
}
