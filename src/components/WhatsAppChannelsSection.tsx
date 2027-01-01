"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  KeyRound,
  Loader2,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  TestTube2,
} from "lucide-react";
import {
  api,
  card,
  errorText,
  field,
  Pill,
  primaryButton,
  quietButton,
} from "@/components/ui-kit";
import type { StaffRole } from "@/lib/types";

/**
 * Settings → Channels: the agency's WhatsApp Business channels.
 *
 * A channel row is what routes inbound Meta traffic to this workspace
 * (`phone_number_id`), and what outbound messages leave through. Three things
 * are editable here, each one explicit:
 *
 *   • Attach / update a channel (number id, WABA id, display number, token).
 *   • Rotate the access token — the old one stops being stored immediately.
 *   • Toggle routing (`is_active`) and the sandbox flag (`is_sandbox_only`).
 *
 * A sandbox channel never delivers a live invoice, balance, receipt or report,
 * which is exactly what makes it safe to test with. The component never shows a
 * token: the API only reports whether one is stored and which key version
 * wrapped it.
 */

interface ChannelView {
  id: string;
  phoneNumberId: string;
  wabaId: string;
  displayPhone: string;
  isActive: boolean;
  isSandboxOnly: boolean;
  keyVersion: number;
  hasToken: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ChannelsResponse {
  channels: ChannelView[];
  keyAvailable: boolean;
  keyVersion: number;
  keyNotice: string;
  canManage: boolean;
}

const EMPTY_FORM = {
  phoneNumberId: "",
  wabaId: "",
  displayPhone: "",
  accessToken: "",
  isSandboxOnly: false,
};

export function WhatsAppChannelsSection({ actorRole }: { actorRole: StaffRole }) {
  const [data, setData] = useState<ChannelsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [rotatingId, setRotatingId] = useState("");
  const [rotateToken, setRotateToken] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await api<ChannelsResponse>("/api/admin/whatsapp-channels");
      setData(response);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Kick the first fetch off the effect's synchronous path: `load` sets
    // state, and doing that inline would cascade renders on mount.
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (!active) return;
      await load();
    })();
    return () => {
      active = false;
    };
  }, [load]);

  const canManage = Boolean(data?.canManage) && actorRole === "agency_owner";

  const attach = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("attach");
    setError("");
    setNotice("");
    try {
      const response = await api<{ channels: ChannelView[] }>(
        "/api/admin/whatsapp-channels",
        {
          method: "POST",
          body: JSON.stringify({
            channel: {
              phoneNumberId: form.phoneNumberId,
              wabaId: form.wabaId,
              displayPhone: form.displayPhone,
              // Write-only field: omitted (not `""`) when empty, so saving a
              // channel's routing/sandbox flags never wipes its stored token.
              accessToken: form.accessToken || undefined,
              isSandboxOnly: form.isSandboxOnly,
            },
          }),
        }
      );
      setData((current) => (current ? { ...current, channels: response.channels } : current));
      setForm({ ...EMPTY_FORM });
      setNotice("Channel saved. Inbound messages for that number now route to this workspace only.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
    }
  };

  const patch = async (
    channelId: string,
    body: Record<string, unknown>,
    successText: string
  ) => {
    setBusy(channelId);
    setError("");
    setNotice("");
    try {
      const response = await api<{ channels: ChannelView[] }>(
        "/api/admin/whatsapp-channels",
        { method: "PATCH", body: JSON.stringify({ channelId, ...body }) }
      );
      setData((current) => (current ? { ...current, channels: response.channels } : current));
      setNotice(successText);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
    }
  };

  return (
    <section className={`${card} mt-4`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Smartphone className="h-4 w-4 text-accent" /> Channels
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Each Meta WhatsApp number attached here routes to this workspace only. A number that
            is not attached anywhere is never answered with another agency&apos;s brand, till or
            paybill.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className={quietButton}
          disabled={loading}
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Refresh
        </button>
      </div>

      {data && !data.keyAvailable ? (
        <p className="mt-3 flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs font-semibold text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {data.keyNotice}
        </p>
      ) : null}

      {error ? (
        <p className="mt-3 rounded-lg bg-rose-50 p-3 text-xs font-semibold text-rose-800">{error}</p>
      ) : null}
      {notice ? (
        <p className="mt-3 flex items-start gap-2 rounded-lg bg-emerald-50 p-3 text-xs font-semibold text-emerald-900">
          <Check className="mt-0.5 h-4 w-4 shrink-0" /> {notice}
        </p>
      ) : null}

      {loading && !data ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading channels…
        </p>
      ) : null}

      {data && data.channels.length === 0 ? (
        <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
          No channel is attached yet. Outbound messages queue as wa.me links until one is added.
        </p>
      ) : null}

      <ul className="mt-4 space-y-3">
        {(data?.channels ?? []).map((channel) => (
          <li key={channel.id} className="rounded-xl border border-hairline p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-bold text-slate-900">
                  {channel.displayPhone || channel.phoneNumberId}
                </p>
                <p className="truncate font-mono text-[11px] text-slate-500">
                  phone_number_id {channel.phoneNumberId}
                  {channel.wabaId ? ` · waba ${channel.wabaId}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Pill tone={channel.isActive ? "good" : "neutral"}>
                  {channel.isActive ? "Routing on" : "Routing off"}
                </Pill>
                <Pill tone={channel.isSandboxOnly ? "warn" : "good"}>
                  {channel.isSandboxOnly ? "Sandbox only" : "Live"}
                </Pill>
                <Pill tone={channel.hasToken ? "neutral" : "bad"}>
                  {channel.hasToken ? `Token · key v${channel.keyVersion}` : "No token"}
                </Pill>
              </div>
            </div>

            {channel.isSandboxOnly ? (
              <p className="mt-2 flex items-start gap-2 rounded-lg bg-amber-50 p-2 text-[11px] font-semibold text-amber-900">
                <TestTube2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                Sandbox channel: invoices, balances, receipts and reports are blocked. Chat replies
                about money are replaced with a polite notice.
              </p>
            ) : null}

            {canManage ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={quietButton}
                  disabled={busy === channel.id}
                  onClick={() =>
                    void patch(
                      channel.id,
                      { action: "set_active", isActive: !channel.isActive },
                      channel.isActive
                        ? "Routing switched off for this channel."
                        : "Routing switched on for this channel."
                    )
                  }
                >
                  <Power className="h-4 w-4" />
                  {channel.isActive ? "Switch routing off" : "Switch routing on"}
                </button>
                <button
                  type="button"
                  className={quietButton}
                  disabled={busy === channel.id}
                  onClick={() =>
                    void patch(
                      channel.id,
                      { action: "set_sandbox", isSandboxOnly: !channel.isSandboxOnly },
                      channel.isSandboxOnly
                        ? "This channel is now live. Invoices and balances may be sent again."
                        : "This channel is now sandbox only. Live invoices and balances are blocked."
                    )
                  }
                >
                  <ShieldCheck className="h-4 w-4" />
                  {channel.isSandboxOnly ? "Make live" : "Make sandbox only"}
                </button>
                <button
                  type="button"
                  className={quietButton}
                  disabled={busy === channel.id}
                  onClick={() => {
                    setRotatingId(rotatingId === channel.id ? "" : channel.id);
                    setRotateToken("");
                  }}
                >
                  <KeyRound className="h-4 w-4" /> Rotate token
                </button>
              </div>
            ) : null}

            {canManage && rotatingId === channel.id ? (
              <div className="mt-2 flex flex-wrap items-end gap-2">
                <label className="min-w-0 flex-1">
                  <span className="mb-1 block text-xs font-semibold text-slate-600">
                    New Meta access token
                  </span>
                  <input
                    type="password"
                    className={field}
                    value={rotateToken}
                    onChange={(event) => setRotateToken(event.target.value)}
                    placeholder="Paste the new token"
                    autoComplete="off"
                  />
                </label>
                <button
                  type="button"
                  className={primaryButton}
                  disabled={busy === channel.id || !rotateToken.trim()}
                  onClick={async () => {
                    await patch(
                      channel.id,
                      { action: "rotate_token", accessToken: rotateToken },
                      "Token rotated. The previous token is no longer stored."
                    );
                    setRotatingId("");
                    setRotateToken("");
                  }}
                >
                  {busy === channel.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                  Save token
                </button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      {canManage ? (
        <form onSubmit={attach} className="mt-4 rounded-xl border border-hairline p-3">
          <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-600">
            <Plus className="h-4 w-4" /> Attach or update a channel
          </h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block min-w-0">
              <span className="mb-1 block text-xs font-semibold text-slate-600">
                Meta phone number id
              </span>
              <input
                className={field}
                value={form.phoneNumberId}
                onChange={(event) => setForm({ ...form, phoneNumberId: event.target.value })}
                placeholder="e.g. 102938475657483"
                required
              />
            </label>
            <label className="block min-w-0">
              <span className="mb-1 block text-xs font-semibold text-slate-600">
                WhatsApp Business Account id (optional)
              </span>
              <input
                className={field}
                value={form.wabaId}
                onChange={(event) => setForm({ ...form, wabaId: event.target.value })}
                placeholder="e.g. 203948576594837"
              />
            </label>
            <label className="block min-w-0">
              <span className="mb-1 block text-xs font-semibold text-slate-600">
                Number shown to customers (optional)
              </span>
              <input
                className={field}
                value={form.displayPhone}
                onChange={(event) => setForm({ ...form, displayPhone: event.target.value })}
                placeholder="+254 7…"
              />
            </label>
            <label className="block min-w-0">
              <span className="mb-1 block text-xs font-semibold text-slate-600">
                Access token
              </span>
              <input
                type="password"
                className={field}
                value={form.accessToken}
                onChange={(event) => setForm({ ...form, accessToken: event.target.value })}
                placeholder="Paste the Meta access token"
                autoComplete="off"
                disabled={!data?.keyAvailable}
              />
            </label>
          </div>
          <label className="mt-3 flex items-center gap-2 text-xs font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={form.isSandboxOnly}
              onChange={(event) => setForm({ ...form, isSandboxOnly: event.target.checked })}
            />
            Sandbox only — never send live invoices, balances, receipts or reports from this number.
          </label>
          <button type="submit" className={`${primaryButton} mt-3`} disabled={busy === "attach"}>
            {busy === "attach" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Save channel
          </button>
          <p className="mt-2 text-[11px] text-slate-500">
            Tokens are encrypted with the dedicated WhatsApp token key before they touch the
            database, and are never echoed back to this page.
          </p>
        </form>
      ) : (
        <p className="mt-4 text-xs text-slate-500">
          Only the agency owner can attach, rotate or switch a channel.
        </p>
      )}
    </section>
  );
}
