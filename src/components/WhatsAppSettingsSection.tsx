"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  Check,
  ClipboardCopy,
  Clock,
  Loader2,
  MessageCircle,
  Plug,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Unplug,
  X,
} from "lucide-react";
import type { StaffRole } from "@/lib/types";
import { TemplateCopyCard } from "./TemplateCopyCard";
import { BroadcastCampaignsPanel } from "./notifications/BroadcastCampaignsPanel";

/* ------------------------------------------------------------------ types */

interface ConnectionView {
  configured: boolean;
  provider: "meta_cloud" | "twilio" | "custom";
  phoneNumberId: string;
  wabaId: string;
  displayPhoneNumber: string;
  status: "not_configured" | "pending" | "connected" | "error" | "disabled";
  apiVersion: string;
  routingKey: string;
  webhookPath: string;
  callbackUrl: string;
  hasAccessToken: boolean;
  hasAppSecret: boolean;
  hasVerifyToken: boolean;
  lastEventAt: string;
  lastError: string;
  updatedByName: string;
  updatedAt: string;
  credentialSource: "agency" | "platform" | "none";
  keyAvailable: boolean;
}

interface AutomationRules {
  autoReplyEnabled: boolean;
  businessHoursEnabled: boolean;
  businessDays: number[];
  businessStart: string;
  businessEnd: string;
  timezone: string;
  afterHoursText: string;
  fallbackText: string;
  optOutEnabled: boolean;
  optOutKeywords: string[];
  optOutReplyText: string;
  updatedByName: string;
  updatedAt: string;
}

interface QueueItem {
  id: string;
  kind: string;
  recipientPhone: string;
  bodyPreview: string;
  templateName: string;
  templateStatus: string;
  status: string;
  credentialSource: string;
  attempts: number;
  lastError: string;
  createdAt: string;
  processedAt: string;
}

interface QueueSummary {
  queued: number;
  failed: number;
  sent: number;
  suppressed: number;
  templatesApproved: number;
  templatesPending: number;
}

interface TemplateRow {
  id: string;
  name: string;
  languageCode: string;
  category: string;
  status: string;
  lastSyncedAt: string;
}

interface SettingsPayload {
  connection: ConnectionView;
  automation: AutomationRules;
  automationSummary: string;
  queue: QueueSummary;
  templates: TemplateRow[];
  canManage: boolean;
}

interface WhatsAppSettingsSectionProps {
  actorRole?: StaffRole;
}

/* ---------------------------------------------------------------- helpers */

const STATUS_BADGE: Record<string, string> = {
  connected: "bg-emerald-100 text-emerald-800 border-emerald-200",
  pending: "bg-amber-100 text-amber-800 border-amber-200",
  error: "bg-rose-100 text-rose-800 border-rose-200",
  disabled: "bg-slate-200 text-slate-700 border-slate-300",
  not_configured: "bg-slate-100 text-slate-600 border-slate-200",
};

const STATUS_LABEL: Record<string, string> = {
  connected: "Connected",
  pending: "Pending",
  error: "Error",
  disabled: "Disabled",
  not_configured: "Not configured",
};

const QUEUE_BADGE: Record<string, string> = {
  sent: "bg-emerald-100 text-emerald-800",
  queued: "bg-amber-100 text-amber-800",
  sending: "bg-sky-100 text-sky-800",
  failed: "bg-rose-100 text-rose-800",
  suppressed: "bg-slate-200 text-slate-700",
  cancelled: "bg-slate-200 text-slate-600",
};

const TEMPLATE_BADGE: Record<string, string> = {
  approved: "bg-emerald-100 text-emerald-800",
  pending: "bg-amber-100 text-amber-800",
  rejected: "bg-rose-100 text-rose-800",
  paused: "bg-slate-200 text-slate-700",
  unknown: "bg-slate-100 text-slate-600",
};

const DAYS: Array<{ id: number; label: string }> = [
  { id: 1, label: "Mon" },
  { id: 2, label: "Tue" },
  { id: 3, label: "Wed" },
  { id: 4, label: "Thu" },
  { id: 5, label: "Fri" },
  { id: 6, label: "Sat" },
  { id: 7, label: "Sun" },
];

const TIMEZONES = [
  "Africa/Nairobi",
  "Africa/Kampala",
  "Africa/Dar_es_Salaam",
  "Africa/Kigali",
  "Africa/Addis_Ababa",
  "UTC",
];

function timeLabel(iso: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-GB", {
    timeZone: "Africa/Nairobi",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const inputClass =
  "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-800 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-200 disabled:bg-slate-100 disabled:text-slate-500";
const labelClass =
  "mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500";
const cardClass =
  "rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]";

/* -------------------------------------------------------------- component */

/**
 * Per-agency WhatsApp settings.
 *
 * Everything on this card belongs to ONE agency: the connection credentials,
 * the callback URL, the auto-reply rules and the outbound queue. Only the
 * agency owner (CEO) can change the connection — office managers get a read-only
 * view and field agents never see the section at all.
 */
export function WhatsAppSettingsSection({
  actorRole = "agency_owner",
}: WhatsAppSettingsSectionProps) {
  const canManage = actorRole === "agency_owner";

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const [connection, setConnection] = useState<ConnectionView | null>(null);
  const [automation, setAutomation] = useState<AutomationRules | null>(null);
  const [automationSummary, setAutomationSummary] = useState("");
  const [summary, setSummary] = useState<QueueSummary | null>(null);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [copied, setCopied] = useState(false);

  /** Credential inputs are write-only: "" means "keep what is stored". */
  const [form, setForm] = useState({
    provider: "meta_cloud" as ConnectionView["provider"],
    phoneNumberId: "",
    wabaId: "",
    displayPhoneNumber: "",
    apiVersion: "v21.0",
    accessToken: "",
    appSecret: "",
    verifyToken: "",
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setWarning(null);
    try {
      const [settingsRes, queueRes] = await Promise.all([
        fetch("/api/whatsapp/settings", { cache: "no-store" }),
        fetch("/api/whatsapp/queue?limit=25", { cache: "no-store" }),
      ]);
      if (!settingsRes.ok) {
        const data = (await settingsRes.json().catch(() => ({}))) as { error?: string };
        setError(data.error || "Could not load the WhatsApp settings.");
        return;
      }
      const data = (await settingsRes.json()) as SettingsPayload;
      setConnection(data.connection);
      setAutomation(data.automation);
      setAutomationSummary(data.automationSummary ?? "");
      setSummary(data.queue ?? null);
      setTemplates(data.templates ?? []);
      setForm((prev) => ({
        ...prev,
        provider: data.connection.provider,
        phoneNumberId: data.connection.phoneNumberId,
        wabaId: data.connection.wabaId,
        displayPhoneNumber: data.connection.displayPhoneNumber,
        apiVersion: data.connection.apiVersion || "v21.0",
        accessToken: "",
        appSecret: "",
        verifyToken: "",
      }));

      if (queueRes.ok) {
        const queueData = (await queueRes.json()) as {
          items?: QueueItem[];
          summary?: QueueSummary;
        };
        setQueue(queueData.items ?? []);
        if (queueData.summary) setSummary(queueData.summary);
      }
    } catch {
      setError("Could not load the WhatsApp settings.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const post = useCallback(
    async (body: Record<string, unknown>, key: string) => {
      setSaving(key);
      setError(null);
      setNotice(null);
      setWarning(null);
      try {
        const response = await fetch("/api/whatsapp/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
          message?: string;
          connection?: ConnectionView;
          automation?: AutomationRules;
          automationSummary?: string;
          templates?: TemplateRow[];
          synced?: number;
          syncedCount?: number;
          status?: string;
          warning?: string;
        };
        if (!response.ok) {
          setError(data.error || "The change could not be saved.");
          return null;
        }
        if (data.connection) setConnection(data.connection);
        if (data.automation) setAutomation(data.automation);
        if (data.automationSummary) setAutomationSummary(data.automationSummary);
        if (data.templates) setTemplates(data.templates);
        if (data.message) setNotice(data.message);
        return data;
      } catch {
        setError("The change could not be saved.");
        return null;
      } finally {
        setSaving("");
      }
    },
    []
  );

  const saveConnection = async (event: React.FormEvent) => {
    event.preventDefault();
    /**
     * Credential fields are write-only: an empty input means "keep what is
     * stored", so it is omitted rather than sent as `""` (which the API reads
     * as "clear"). Without this, every routine save silently wiped the stored
     * token and the next sync fell back to a stale credential.
     */
    const data = await post(
      {
        action: "save_connection",
        connection: {
          ...form,
          accessToken: form.accessToken || undefined,
          appSecret: form.appSecret || undefined,
          verifyToken: form.verifyToken || undefined,
        },
      },
      "connection"
    );
    if (data) {
      setNotice(
        data.connection?.configured
          ? "Connection saved. Paste the callback URL into Meta if you have not already."
          : "Saved. Add the access token and phone number id to finish connecting."
      );
      setForm((prev) => ({ ...prev, accessToken: "", appSecret: "", verifyToken: "" }));
    }
  };

  const rotateKey = async () => {
    const data = await post({ action: "rotate_key" }, "rotate");
    if (data) setNotice("Callback URL rotated. Update the URL in Meta — the old one is dead.");
  };

  const disconnect = async () => {
    const data = await post({ action: "disconnect" }, "disconnect");
    if (data) setNotice("WhatsApp disconnected. Messages now queue for a wa.me resend.");
  };

  const syncTemplates = async () => {
    const data = await post({ action: "sync_templates" }, "templates");
    if (!data) return;
    /**
     * A `(#100)` "templates unavailable for this account id" response is
     * non-blocking: show the operator a warning, never the rose error banner.
     */
    if (data.status === "templates_unavailable_for_account_id") {
      setWarning(
        data.warning ||
          "Meta did not expose message_templates on the stored account ID; verify template names manually in WhatsApp Manager."
      );
      return;
    }
    const synced = data.syncedCount ?? data.synced ?? 0;
    setNotice(
      synced > 0
        ? `${synced} template(s) synced from this agency's WABA.`
        : "No templates were returned — check the WABA id and token."
    );
  };

  const saveAutomation = async () => {
    if (!automation) return;
    const data = await post({ action: "save_automation", automation }, "automation");
    if (data) setNotice("Auto-reply rules saved for this agency.");
  };

  const queueAction = useCallback(
    async (body: Record<string, unknown>, key: string) => {
      setSaving(key);
      setError(null);
      setNotice(null);
      try {
        const response = await fetch("/api/whatsapp/queue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
          message?: string;
          requeued?: number;
          retry?: { processed: number; sent: number; failed: number; queued: number } | null;
          items?: QueueItem[];
          summary?: QueueSummary;
        };
        if (!response.ok) {
          setError(data.error || "The queue could not be updated.");
          return null;
        }
        if (data.items) setQueue(data.items);
        if (data.summary) setSummary(data.summary);
        if (data.message) setNotice(data.message);
        return data;
      } catch {
        setError("The queue could not be updated.");
        return null;
      } finally {
        setSaving("");
      }
    },
    []
  );

  const retryFailed = useCallback(async () => {
    const data = await queueAction({ action: "requeue_failed" }, "requeue");
    if (data?.requeued || (data?.retry?.processed ?? 0) > 0) {
      // The route has already run the bounded retry worker. Refresh once so
      // the table also reflects any immediate delivery webhook update.
      await load();
    }
  }, [load, queueAction]);

  const copyCallback = async () => {
    if (!connection?.callbackUrl) return;
    try {
      await navigator.clipboard.writeText(connection.callbackUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Copy failed — select the URL and copy it manually.");
    }
  };

  const stats = useMemo(
    () => [
      { label: "Queued", value: summary?.queued ?? 0, tone: "text-amber-700" },
      { label: "Sent", value: summary?.sent ?? 0, tone: "text-emerald-700" },
      { label: "Failed", value: summary?.failed ?? 0, tone: "text-rose-700" },
      { label: "Opt-outs honoured", value: summary?.suppressed ?? 0, tone: "text-slate-700" },
    ],
    [summary]
  );

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-1.5 text-lg font-black tracking-tight text-slate-900">
            <MessageCircle size={18} className="text-emerald-600" />
            WhatsApp
          </h1>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-slate-600">
            This workspace sends through <strong>its own</strong> WhatsApp Business number.
            Messages are never routed through, or answered on behalf of, another agency.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </header>

      {error ? (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] font-semibold text-rose-800">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}
      {warning ? (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11.5px] font-semibold text-amber-900">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span className="flex-1">{warning}</span>
          <button type="button" onClick={() => setWarning(null)} aria-label="Dismiss">
            <X size={12} />
          </button>
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11.5px] font-semibold text-emerald-800"
        >
          <BadgeCheck size={14} className="mt-0.5 shrink-0" />
          <span className="flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
            <X size={12} />
          </button>
        </div>
      ) : null}

      {loading && !connection ? (
        <div className={`${cardClass} flex items-center gap-2 text-[12px] text-slate-500`}>
          <Loader2 size={14} className="animate-spin" /> Loading WhatsApp settings…
        </div>
      ) : null}

      {/* ------------------------------------------------ connection card */}
      {connection ? (
        <div className={cardClass}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900">
              <Plug size={14} className="text-slate-500" /> Business number
            </h2>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                STATUS_BADGE[connection.status] ?? STATUS_BADGE.not_configured
              }`}
            >
              <Smartphone size={10} /> {STATUS_LABEL[connection.status] ?? connection.status}
            </span>
          </div>

          {!connection.keyAvailable ? (
            <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] font-semibold text-amber-900">
              Set <code className="font-mono">WHATSAPP_CONFIG_KEY</code> on the server before
              storing credentials — without an encryption key nothing is saved.
            </p>
          ) : null}

          {connection.credentialSource === "none" && connection.status !== "disabled" ? (
            <p className="mb-3 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-[11px] text-slate-700">
              No working credentials yet. Until this number is connected, receipts, reminders
              and notices queue with a <strong>wa.me</strong> link that staff send by hand.
            </p>
          ) : null}

          {connection.lastError ? (
            <p className="mb-3 flex items-start gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-800">
              <ShieldAlert size={12} className="mt-0.5 shrink-0" /> {connection.lastError}
            </p>
          ) : null}

          <form onSubmit={saveConnection} className="space-y-3">
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="wa-provider">
                  Provider
                </label>
                <select
                  id="wa-provider"
                  className={inputClass}
                  value={form.provider}
                  disabled={!canManage}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      provider: e.target.value as ConnectionView["provider"],
                    }))
                  }
                >
                  <option value="meta_cloud">Meta WhatsApp Cloud API</option>
                  <option value="twilio">Twilio (WhatsApp)</option>
                  <option value="custom">Other / custom gateway</option>
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="wa-display">
                  Display number
                </label>
                <input
                  id="wa-display"
                  className={inputClass}
                  placeholder="+254 7xx xxx xxx"
                  value={form.displayPhoneNumber}
                  disabled={!canManage}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, displayPhoneNumber: e.target.value }))
                  }
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="wa-phone-id">
                  Phone number id
                </label>
                <input
                  id="wa-phone-id"
                  className={inputClass}
                  placeholder="123456789012345"
                  value={form.phoneNumberId}
                  disabled={!canManage}
                  onChange={(e) => setForm((p) => ({ ...p, phoneNumberId: e.target.value }))}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="wa-waba">
                  WhatsApp Business Account id
                </label>
                <input
                  id="wa-waba"
                  className={inputClass}
                  placeholder="1029384756…"
                  value={form.wabaId}
                  disabled={!canManage}
                  onChange={(e) => setForm((p) => ({ ...p, wabaId: e.target.value }))}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="wa-version">
                  Graph API version
                </label>
                <input
                  id="wa-version"
                  className={inputClass}
                  placeholder="v21.0"
                  value={form.apiVersion}
                  disabled={!canManage}
                  onChange={(e) => setForm((p) => ({ ...p, apiVersion: e.target.value }))}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="wa-token">
                  Permanent access token{" "}
                  {connection.hasAccessToken ? (
                    <span className="text-emerald-700">· stored</span>
                  ) : null}
                </label>
                <input
                  id="wa-token"
                  type="password"
                  autoComplete="off"
                  className={inputClass}
                  placeholder={connection.hasAccessToken ? "•••• stored — leave blank to keep" : "EAAG…"}
                  value={form.accessToken}
                  disabled={!canManage}
                  onChange={(e) => setForm((p) => ({ ...p, accessToken: e.target.value }))}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="wa-app-secret">
                  App secret{" "}
                  {connection.hasAppSecret ? (
                    <span className="text-emerald-700">· stored</span>
                  ) : null}
                </label>
                <input
                  id="wa-app-secret"
                  type="password"
                  autoComplete="off"
                  className={inputClass}
                  placeholder={
                    connection.hasAppSecret ? "•••• stored — leave blank to keep" : "Webhook signature key"
                  }
                  value={form.appSecret}
                  disabled={!canManage}
                  onChange={(e) => setForm((p) => ({ ...p, appSecret: e.target.value }))}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="wa-verify-token">
                  Verify token{" "}
                  {connection.hasVerifyToken ? (
                    <span className="text-emerald-700">· stored</span>
                  ) : null}
                </label>
                <input
                  id="wa-verify-token"
                  type="password"
                  autoComplete="off"
                  className={inputClass}
                  placeholder={
                    connection.hasVerifyToken ? "•••• stored — leave blank to keep" : "Any string you choose"
                  }
                  value={form.verifyToken}
                  disabled={!canManage}
                  onChange={(e) => setForm((p) => ({ ...p, verifyToken: e.target.value }))}
                />
              </div>
            </div>

            {connection.callbackUrl ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <p className={labelClass}>Callback URL (paste into Meta)</p>
                <div className="flex items-center gap-1.5">
                  <code className="min-w-0 flex-1 truncate rounded bg-white px-2 py-1 font-mono text-[10.5px] text-slate-700">
                    {connection.callbackUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyCallback()}
                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[10px] font-bold text-slate-700 hover:bg-slate-50"
                  >
                    {copied ? <Check size={10} /> : <ClipboardCopy size={10} />}
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <p className="mt-1 text-[10px] text-slate-500">
                  The key in this URL identifies this agency only. Rotating it kills the old URL.
                </p>
              </div>
            ) : null}

            {canManage ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={saving === "connection"}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {saving === "connection" ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Save size={12} />
                  )}
                  Save connection
                </button>
                {connection.webhookPath ? (
                  <button
                    type="button"
                    onClick={() => void rotateKey()}
                    disabled={saving === "rotate"}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    <RotateCcw size={12} /> Rotate callback URL
                  </button>
                ) : null}
                {connection.status !== "not_configured" && connection.status !== "disabled" ? (
                  <button
                    type="button"
                    onClick={() => void disconnect()}
                    disabled={saving === "disconnect"}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-[11px] font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                  >
                    <Unplug size={12} /> Disconnect
                  </button>
                ) : null}
                {connection.lastEventAt ? (
                  <span className="text-[10px] text-slate-500">
                    Last inbound event {timeLabel(connection.lastEventAt)}
                  </span>
                ) : null}
              </div>
            ) : (
              <p className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-[11px] text-slate-600">
                Read-only: only the agency owner (CEO) can change these credentials.
              </p>
            )}
          </form>
        </div>
      ) : null}

      {/* ------------------------------------------------- automation card */}
      {automation ? (
        <div className={cardClass}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900">
              <Clock size={14} className="text-slate-500" /> Auto-reply rules
            </h2>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
              {automationSummary || "—"}
            </span>
          </div>

          <div className="space-y-3">
            <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-2.5 py-2">
              <span className="text-[11.5px] font-semibold text-slate-800">
                Reply automatically to inbound messages
              </span>
              <input
                type="checkbox"
                className="h-4 w-4 accent-emerald-600"
                checked={automation.autoReplyEnabled}
                disabled={!canManage}
                onChange={(e) =>
                  setAutomation((p) =>
                    p ? { ...p, autoReplyEnabled: e.target.checked } : p
                  )
                }
              />
            </label>

            <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-2.5 py-2">
              <span className="text-[11.5px] font-semibold text-slate-800">
                Enforce business hours
              </span>
              <input
                type="checkbox"
                className="h-4 w-4 accent-emerald-600"
                checked={automation.businessHoursEnabled}
                disabled={!canManage}
                onChange={(e) =>
                  setAutomation((p) =>
                    p ? { ...p, businessHoursEnabled: e.target.checked } : p
                  )
                }
              />
            </label>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div>
                <p className={labelClass}>Business days</p>
                <div className="flex flex-wrap gap-1">
                  {DAYS.map((day) => {
                    const on = automation.businessDays.includes(day.id);
                    return (
                      <button
                        key={day.id}
                        type="button"
                        disabled={!canManage}
                        onClick={() =>
                          setAutomation((p) =>
                            p
                              ? {
                                  ...p,
                                  businessDays: on
                                    ? p.businessDays.filter((d) => d !== day.id)
                                    : [...p.businessDays, day.id].sort((a, b) => a - b),
                                }
                              : p
                          )
                        }
                        className={`rounded-md border px-2 py-1 text-[10.5px] font-bold ${
                          on
                            ? "border-emerald-300 bg-emerald-100 text-emerald-800"
                            : "border-slate-300 bg-white text-slate-600"
                        } disabled:opacity-60`}
                      >
                        {day.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className={labelClass} htmlFor="wa-start">
                    Opens
                  </label>
                  <input
                    id="wa-start"
                    type="time"
                    className={inputClass}
                    value={automation.businessStart}
                    disabled={!canManage}
                    onChange={(e) =>
                      setAutomation((p) => (p ? { ...p, businessStart: e.target.value } : p))
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="wa-end">
                    Closes
                  </label>
                  <input
                    id="wa-end"
                    type="time"
                    className={inputClass}
                    value={automation.businessEnd}
                    disabled={!canManage}
                    onChange={(e) =>
                      setAutomation((p) => (p ? { ...p, businessEnd: e.target.value } : p))
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="wa-tz">
                    Timezone
                  </label>
                  <select
                    id="wa-tz"
                    className={inputClass}
                    value={automation.timezone}
                    disabled={!canManage}
                    onChange={(e) =>
                      setAutomation((p) => (p ? { ...p, timezone: e.target.value } : p))
                    }
                  >
                    {Array.from(new Set([automation.timezone, ...TIMEZONES])).map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="wa-after-hours">
                  After-hours reply
                </label>
                <textarea
                  id="wa-after-hours"
                  rows={3}
                  className={inputClass}
                  value={automation.afterHoursText}
                  disabled={!canManage}
                  onChange={(e) =>
                    setAutomation((p) => (p ? { ...p, afterHoursText: e.target.value } : p))
                  }
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="wa-fallback">
                  Fallback reply (when the assistant has nothing to add)
                </label>
                <textarea
                  id="wa-fallback"
                  rows={3}
                  className={inputClass}
                  value={automation.fallbackText}
                  disabled={!canManage}
                  onChange={(e) =>
                    setAutomation((p) => (p ? { ...p, fallbackText: e.target.value } : p))
                  }
                />
              </div>
            </div>

            <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-2.5 py-2">
              <span className="text-[11.5px] font-semibold text-slate-800">
                Honour opt-out keywords and stop messaging those numbers
              </span>
              <input
                type="checkbox"
                className="h-4 w-4 accent-emerald-600"
                checked={automation.optOutEnabled}
                disabled={!canManage}
                onChange={(e) =>
                  setAutomation((p) => (p ? { ...p, optOutEnabled: e.target.checked } : p))
                }
              />
            </label>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="wa-keywords">
                  Opt-out keywords (comma separated)
                </label>
                <input
                  id="wa-keywords"
                  className={inputClass}
                  value={automation.optOutKeywords.join(", ")}
                  disabled={!canManage}
                  onChange={(e) =>
                    setAutomation((p) =>
                      p
                        ? {
                            ...p,
                            optOutKeywords: e.target.value
                              .split(",")
                              .map((w) => w.trim())
                              .filter(Boolean),
                          }
                        : p
                    )
                  }
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="wa-optout-reply">
                  Opt-out confirmation
                </label>
                <input
                  id="wa-optout-reply"
                  className={inputClass}
                  value={automation.optOutReplyText}
                  disabled={!canManage}
                  onChange={(e) =>
                    setAutomation((p) =>
                      p ? { ...p, optOutReplyText: e.target.value } : p
                    )
                  }
                />
              </div>
            </div>

            {canManage ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void saveAutomation()}
                  disabled={saving === "automation"}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  {saving === "automation" ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <ShieldCheck size={12} />
                  )}
                  Save rules
                </button>
                {automation.updatedByName ? (
                  <span className="text-[10px] text-slate-500">
                    Last saved by {automation.updatedByName} · {timeLabel(automation.updatedAt)}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* ---------------------------------------------------- queue + stats */}
      <div className={cardClass}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900">
            <MessageCircle size={14} className="text-slate-500" /> Outbound queue
          </h2>
          {canManage ? (
            <button
              type="button"
              onClick={() => void retryFailed()}
              disabled={saving === "requeue" || loading}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[10.5px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {saving === "requeue" ? (
                <Loader2 size={11} className="animate-spin" />
              ) : (
                <RefreshCw size={11} />
              )}
              Retry failed
            </button>
          ) : null}
        </div>

        <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {stats.map((stat) => (
            <div key={stat.label} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <p className="text-[9.5px] font-bold uppercase tracking-wide text-slate-500">
                {stat.label}
              </p>
              <p className={`text-base font-black ${stat.tone}`}>{stat.value}</p>
            </div>
          ))}
        </div>

        {queue.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-[11px] text-slate-500">
            Nothing queued yet. Receipts, reminders and notices appear here with their template
            status.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-[11px]">
              <thead>
                <tr className="border-b border-slate-200 text-[9.5px] uppercase tracking-wide text-slate-500">
                  <th className="py-1.5 pr-2 font-bold">Kind</th>
                  <th className="py-1.5 pr-2 font-bold">Recipient</th>
                  <th className="py-1.5 pr-2 font-bold">Template</th>
                  <th className="py-1.5 pr-2 font-bold">Status</th>
                  <th className="py-1.5 pr-2 font-bold">Created</th>
                  <th className="py-1.5 font-bold" />
                </tr>
              </thead>
              <tbody>
                {queue.map((item) => (
                  <tr key={item.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-1.5 pr-2 font-semibold capitalize text-slate-800">
                      {item.kind}
                    </td>
                    <td className="py-1.5 pr-2 font-mono text-[10.5px] text-slate-600">
                      {item.recipientPhone || "—"}
                    </td>
                    <td className="py-1.5 pr-2 text-slate-600">
                      {item.templateName ? (
                        <span className="flex flex-col">
                          <span className="font-mono text-[10px]">{item.templateName}</span>
                          <span
                            className={`mt-0.5 w-fit rounded px-1 text-[9px] font-bold ${
                              TEMPLATE_BADGE[item.templateStatus] ?? TEMPLATE_BADGE.unknown
                            }`}
                          >
                            {item.templateStatus}
                          </span>
                        </span>
                      ) : (
                        <span className="text-slate-400">free text</span>
                      )}
                    </td>
                    <td className="py-1.5 pr-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${
                          QUEUE_BADGE[item.status] ?? "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {item.status}
                      </span>
                      {item.lastError ? (
                        <p className="mt-0.5 max-w-[180px] truncate text-[9px] text-rose-700" title={item.lastError}>
                          {item.lastError}
                        </p>
                      ) : null}
                    </td>
                    <td className="py-1.5 pr-2 text-[10px] text-slate-500">
                      {timeLabel(item.createdAt)}
                    </td>
                    <td className="py-1.5 text-right">
                      {canManage && (item.status === "queued" || item.status === "failed") ? (
                        <button
                          type="button"
                          onClick={() => void queueAction({ action: "cancel", id: item.id }, item.id)}
                          disabled={saving === item.id}
                          className="rounded border border-slate-300 px-1.5 py-0.5 text-[9.5px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {saving === item.id ? "…" : "Cancel"}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ------------------------------------------------------- templates */}
      <div className={cardClass}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[13px] font-bold text-slate-900">Message templates</h2>
          {canManage ? (
            <button
              type="button"
              onClick={() => void syncTemplates()}
              disabled={saving === "templates"}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[10.5px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {saving === "templates" ? (
                <Loader2 size={11} className="animate-spin" />
              ) : (
                <RefreshCw size={11} />
              )}
              Sync from WABA
            </button>
          ) : null}
        </div>
        {templates.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-[11px] text-slate-500">
            No templates synced yet. Sync after connecting the number to see each template&apos;s
            approval status.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {templates.map((template) => (
              <li key={template.id} className="flex items-center justify-between gap-2 py-1.5">
                <span className="min-w-0">
                  <span className="block truncate font-mono text-[11px] text-slate-800">
                    {template.name}
                  </span>
                  <span className="text-[9.5px] uppercase tracking-wide text-slate-500">
                    {template.languageCode} · {template.category.toLowerCase()}
                  </span>
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${
                    TEMPLATE_BADGE[template.status] ?? TEMPLATE_BADGE.unknown
                  }`}
                >
                  {template.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <TemplateCopyCard />
      {/* Broadcast & Campaigns — agency owners only (canManage gate). */}
      {canManage ? <BroadcastCampaignsPanel scope="agency" /> : null}
    </section>
  );
}
