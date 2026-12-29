"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ELDORET_AREAS, ALL_AREAS_SELECTION } from "@/lib/marketplace/constants";
import { UNIT_CATEGORY_LABELS, type UnitCategory } from "@/lib/marketplace/unit-categories";
import { DESK_PHONE } from "@/lib/notifications/preferences";

export interface BroadcastCampaignsPanelProps {
  /**
   * "platform" — the Ambua Nest Realty owner console (/marketplace/admin).
   * "agency"   — an agency owner's own WhatsApp console (/settings/whatsapp).
   */
  scope?: "platform" | "agency";
}

interface ChannelStats {
  targeted: number;
  sent: number;
  failed: number;
  unconfigured?: boolean;
  error?: string;
}

interface ReachResponse {
  push: { total: number; byRole: Record<string, number> };
  whatsapp: { total: number; byRole: Record<string, number> };
  stopKeywords: readonly string[];
  deskPhone: string;
}

const CAMPAIGN_UNIT_TYPES: UnitCategory[] = ["BEDSITTER", "STUDIO", "1BR", "2BR", "3BR", "4BR", "5BR", "OWN_COMPOUND", "SHOP"];

/**
 * "Broadcast & Campaigns" panel.
 *
 * Lets an administrator send a message to opted-in subscribers filtered by
 * role and Eldoret area, over FCM push, WhatsApp, or both. Guardrails are
 * mirrored in the UI: payment / Till / viewing-fee copy is refused client-
 * side too, the desk line stays 0722712935, and STOP/UNSUBSCRIBE handling is
 * explained inline.
 */
export function BroadcastCampaignsPanel({ scope = "platform" }: BroadcastCampaignsPanelProps) {
  const [reach, setReach] = useState<ReachResponse | null>(null);
  const [channels, setChannels] = useState<string[]>(["whatsapp"]);
  const [roles, setRoles] = useState<string[]>([]);
  const [areas, setAreas] = useState<string[]>([ALL_AREAS_SELECTION]);
  const [unitTypes, setUnitTypes] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string>("");
  const [error, setError] = useState<string>("");

  const loadReach = useCallback(async () => {
    try {
      const response = await fetch("/api/notifications/broadcast", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as ReachResponse;
      setReach(data);
    } catch {
      // Counts are advisory; a failed load keeps the panel usable.
    }
  }, []);

  useEffect(() => {
    // Deferred like the repo's other loaders: setState must not run inside
    // the effect body synchronously.
    const timer = setTimeout(() => void loadReach(), 0);
    return () => clearTimeout(timer);
  }, [loadReach]);

  const copyViolation = useMemo(() => {
    if (!message.trim()) return "";
    if (/9597373/.test(message)) return "M-Pesa Till numbers are never included in broadcasts.";
    if (/viewing\s*fee/i.test(message)) return "Viewing-fee text is never included in broadcasts.";
    if (/pay\s*(?:via|to)\s*(?:mpesa|m-?pesa)|beavon\s*(?:atambo)?\s*(?:payment|paybill|account)/i.test(message)) {
      return "Payment credentials are never included in broadcasts.";
    }
    return "";
  }, [message]);

  const toggleIn = (list: string[], setList: (next: string[]) => void, value: string, exclusiveAll?: boolean) => {
    if (exclusiveAll && value === ALL_AREAS_SELECTION) {
      setList([ALL_AREAS_SELECTION]);
      return;
    }
    const next = list.includes(value) ? list.filter((item) => item !== value) : [...list.filter((item) => item !== ALL_AREAS_SELECTION), value];
    setList(next.length ? next : [ALL_AREAS_SELECTION]);
  };

  const send = async () => {
    if (!message.trim() || message.trim().length < 3) {
      setError("Write the broadcast message first.");
      return;
    }
    if (copyViolation) {
      setError(copyViolation);
      return;
    }
    setBusy(true);
    setError("");
    setResult("");
    try {
      const response = await fetch("/api/notifications/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channels,
          roles,
          areas: areas.filter((area) => area !== ALL_AREAS_SELECTION),
          unitTypes,
          message: message.trim(),
          templateName: templateName.trim() || undefined,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        channels?: Record<string, ChannelStats>;
        campaignKey?: string;
      };
      if (!response.ok) {
        setError(data.error || `Broadcast failed (HTTP ${response.status}).`);
        return;
      }
      const parts: string[] = [];
      for (const [channel, stats] of Object.entries(data.channels ?? {})) {
        const label = channel === "push" ? "FCM push" : "WhatsApp";
        parts.push(`${label}: ${stats.sent}/${stats.targeted} delivered${stats.unconfigured ? " (channel not configured)" : ""}`);
      }
      setResult(`Campaign ${data.campaignKey ?? ""} sent — ${parts.join(" · ") || "no recipients matched"}.`);
      setMessage("");
      await loadReach();
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : "Broadcast request failed.");
    } finally {
      setBusy(false);
    }
  };

  const pushReach = reach?.push;
  const whatsappReach = reach?.whatsapp;

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-100 px-4 py-3">
        <h3 className="text-sm font-bold text-slate-900">Broadcast &amp; Campaigns</h3>
        <p className="mt-0.5 text-[11px] text-slate-500">
          Send FCM push, WhatsApp broadcasts, or both — to opted-in subscribers filtered by role or Eldoret area.
          Official desk contact {DESK_PHONE}. Never mentions payments, Till numbers or viewing fees.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 px-4 py-3 sm:grid-cols-4">
        <div className="rounded-lg bg-slate-50 px-3 py-2">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Push devices</p>
          <p className="text-lg font-bold text-slate-900">{pushReach?.total ?? "—"}</p>
        </div>
        <div className="rounded-lg bg-slate-50 px-3 py-2">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">WhatsApp opted in</p>
          <p className="text-lg font-bold text-slate-900">{whatsappReach?.total ?? "—"}</p>
        </div>
        <div className="rounded-lg bg-slate-50 px-3 py-2">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Scouts</p>
          <p className="text-lg font-bold text-slate-900">{(pushReach?.byRole?.scout ?? 0) + (whatsappReach?.byRole?.scout ?? 0)}</p>
        </div>
        <div className="rounded-lg bg-slate-50 px-3 py-2">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Tenants</p>
          <p className="text-lg font-bold text-slate-900">{(pushReach?.byRole?.tenant ?? 0) + (whatsappReach?.byRole?.tenant ?? 0)}</p>
        </div>
      </div>

      <div className="space-y-4 px-4 pb-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Channels</p>
          <div className="mt-1.5 flex gap-2">
            {[
              { id: "whatsapp", label: "WhatsApp" },
              { id: "push", label: "FCM Push" },
            ].map((channel) => (
              <button
                key={channel.id}
                type="button"
                onClick={() => toggleIn(channels, setChannels, channel.id)}
                className={`rounded-full px-3 py-1.5 text-[11px] font-bold ${channels.includes(channel.id) ? "bg-slate-900 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
              >
                {channel.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Roles (none = all)</p>
          <div className="mt-1.5 flex gap-2">
            {["admin", "scout", "tenant"].map((role) => (
              <button
                key={role}
                type="button"
                onClick={() => toggleIn(roles, setRoles, role)}
                className={`rounded-full px-3 py-1.5 text-[11px] font-bold capitalize ${roles.includes(role) ? "bg-slate-900 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
              >
                {role}
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Eldoret areas (none = all)</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setAreas([ALL_AREAS_SELECTION])}
              className={`rounded-full px-3 py-1.5 text-[11px] font-bold ${areas[0] === ALL_AREAS_SELECTION ? "bg-slate-900 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
            >
              All areas
            </button>
            {ELDORET_AREAS.map((area) => (
              <button
                key={area}
                type="button"
                onClick={() => toggleIn(areas, setAreas, area, true)}
                className={`rounded-full px-3 py-1.5 text-[11px] font-bold ${areas.includes(area) ? "bg-slate-900 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
              >
                {area}
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Unit types (none = all; single rooms excluded)</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {CAMPAIGN_UNIT_TYPES.map((category) => (
              <button
                key={category}
                type="button"
                onClick={() => toggleIn(unitTypes, setUnitTypes, category)}
                className={`rounded-full px-3 py-1.5 text-[11px] font-bold ${unitTypes.includes(category) ? "bg-slate-900 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
              >
                {UNIT_CATEGORY_LABELS[category]}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label htmlFor="broadcast-message" className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Message
          </label>
          <textarea
            id="broadcast-message"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            rows={4}
            maxLength={900}
            placeholder={`e.g. New verified 1-bedroom units just went live in Kapsoya from KES 12,000/month. Enquiries: ${DESK_PHONE}.`}
            className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
          />
          {copyViolation ? (
            <p className="mt-1.5 rounded-lg bg-rose-50 px-3 py-2 text-[11px] font-bold text-rose-900">{copyViolation}</p>
          ) : (
            <p className="mt-1.5 text-[10px] text-slate-500">
              The desk line {DESK_PHONE} and a &quot;Reply STOP to opt out&quot; note are appended automatically. Recipients who
              reply STOP / UNSUBSCRIBE are removed instantly.
            </p>
          )}
        </div>

        <div>
          <label htmlFor="broadcast-template" className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Approved WhatsApp template (optional fallback outside the 24-hour window)
          </label>
          <input
            id="broadcast-template"
            value={templateName}
            onChange={(event) => setTemplateName(event.target.value)}
            placeholder="e.g. new_listing_alert"
            className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
          />
        </div>

        {error ? (
          <p className="rounded-lg bg-rose-50 px-3 py-2 text-[11px] font-bold text-rose-900">{error}</p>
        ) : null}
        {result ? (
          <p className="rounded-lg bg-emerald-50 px-3 py-2 text-[11px] font-bold text-emerald-900">{result}</p>
        ) : null}

        <button
          type="button"
          onClick={send}
          disabled={busy || Boolean(copyViolation) || channels.length === 0}
          className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-700 disabled:opacity-60"
        >
          {busy ? "Sending…" : "Send broadcast"}
        </button>

        {scope === "agency" ? (
          <p className="text-[10px] text-slate-500">
            WhatsApp broadcasts use your agency&apos;s connected WhatsApp number. FCM push is delivered to every registered
            device for the roles selected.
          </p>
        ) : (
          <p className="text-[10px] text-slate-500">
            WhatsApp broadcasts use the platform&apos;s WhatsApp Business number. Recipients are the platform-wide opt-in list.
          </p>
        )}
      </div>
    </section>
  );
}
