"use client";

import { useEffect, useState } from "react";
import { HOUSE_ALERT_CHANNEL_LABELS, HOUSE_ALERT_CHANNELS, type HouseAlertChannel, type HouseAlertStatus } from "@/lib/marketplace/house-alerts";

export function HouseAlertOptIn({ optedIn, channels, onOptIn, onChannels }: {
  optedIn: boolean; channels: HouseAlertChannel[]; onOptIn: (value: boolean) => void; onChannels: (value: HouseAlertChannel[]) => void;
}) {
  return (
    <fieldset className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-slate-800">
      <legend className="px-1 text-xs font-extrabold text-emerald-900">House-match alerts (optional)</legend>
      <label className="flex cursor-pointer items-start gap-2 text-xs font-semibold">
        <input type="checkbox" checked={optedIn} onChange={(event) => onOptIn(event.target.checked)} className="mt-0.5 h-4 w-4 accent-emerald-700" />
        <span>Notify me when a new matching house is published.<span className="mt-1 block font-normal text-slate-600">You can pause or unsubscribe from every alert.</span></span>
      </label>
      {optedIn ? (
        <div className="mt-3 flex flex-wrap gap-3" role="group" aria-label="Alert channels">
          {HOUSE_ALERT_CHANNELS.map((channel) => (
            <label key={channel} className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold">
              <input type="checkbox" checked={channels.includes(channel)} onChange={(event) => onChannels(event.target.checked ? [...channels, channel] : channels.filter((value) => value !== channel))} className="h-4 w-4 accent-emerald-700" />
              {HOUSE_ALERT_CHANNEL_LABELS[channel]}
            </label>
          ))}
          <p className="w-full text-[11px] text-slate-600">Choose at least one channel. Web Push is tried first when enabled; it may ask for browser permission.</p>
        </div>
      ) : null}
    </fieldset>
  );
}

interface Preferences { status: HouseAlertStatus; channels: HouseAlertChannel[]; pushSubscriptions?: number; webPushConfigured?: boolean; vapidPublicKey?: string }

function toKey(key: string): Uint8Array<ArrayBuffer> {
  const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - key.length % 4) % 4));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function responseData<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Could not update house alerts. Please try again.");
  return data as T;
}

export function HouseAlertManager({ token, apiBase = "" }: { token: string; apiBase?: string }) {
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const endpoint = `${apiBase.replace(/\/$/, "")}/api/public/house-alerts`;

  useEffect(() => {
    let active = true;
    void fetch(endpoint, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store" })
      .then(responseData<Preferences>).then((data) => { if (active) setPreferences(data); })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : "Could not load alerts."); });
    return () => { active = false; };
  }, [endpoint, token]);

  async function change(action: "pause" | "unsubscribe" | "resume") {
    setBusy(action); setError(""); setNotice("");
    try {
      const data = await responseData<Preferences>(await fetch(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, action }) }));
      setPreferences((old) => ({ ...old, ...data }));
      setNotice(action === "pause" ? "Alerts paused. You can resume whenever you like." : action === "unsubscribe" ? "Unsubscribed from all house-match alerts." : "House-match alerts resumed.");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not update alerts."); }
    finally { setBusy(""); }
  }

  async function enablePush() {
    setBusy("push"); setError(""); setNotice("");
    try {
      if (!window.isSecureContext || !("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error("This browser does not support Web Push. Try an installed browser or choose WhatsApp/SMS.");
      if (!preferences?.vapidPublicKey) throw new Error("Web Push is not configured yet. You can still choose WhatsApp or SMS.");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("Browser notifications were not allowed. You can enable them in browser settings.");
      const registration = await navigator.serviceWorker.getRegistration("/") || await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(preferences.vapidPublicKey) });
      await responseData(await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, action: "subscribe", subscription: subscription.toJSON() }) }));
      setPreferences((old) => old ? { ...old, pushSubscriptions: 1 } : old);
      setNotice("Web Push enabled on this browser.");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not enable Web Push."); }
    finally { setBusy(""); }
  }

  return (
    <div className="space-y-3 text-sm text-slate-800" aria-live="polite">
      <p>Manage your Ambua Nest Realty house-match alerts. Pause temporarily or unsubscribe from every channel.</p>
      {error ? <p role="alert" className="rounded-xl bg-rose-50 p-3 text-xs font-semibold text-rose-700">{error}</p> : null}
      {notice ? <p className="rounded-xl bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">{notice}</p> : null}
      {!preferences && !error ? <p className="text-xs text-slate-500">Loading alert preferences…</p> : null}
      {preferences ? (
        <>
          <p className="rounded-xl bg-slate-100 p-3 text-xs"><strong>Status:</strong> {preferences.status === "active" ? "Active" : preferences.status === "paused" ? "Paused" : "Unsubscribed"}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void change("pause")} disabled={Boolean(busy) || preferences.status !== "active"} className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold disabled:opacity-40">Pause alerts</button>
            <button type="button" onClick={() => void change("unsubscribe")} disabled={Boolean(busy) || preferences.status === "unsubscribed"} className="rounded-xl border border-rose-300 px-3 py-2 text-xs font-bold text-rose-700 disabled:opacity-40">Unsubscribe</button>
            <button type="button" onClick={() => void change("resume")} disabled={Boolean(busy) || preferences.status === "active"} className="rounded-xl bg-[#0f3d2e] px-3 py-2 text-xs font-bold text-white disabled:opacity-40">Resume alerts</button>
          </div>
          {preferences.status === "active" && preferences.channels.includes("web_push") ? <button type="button" onClick={() => void enablePush()} disabled={Boolean(busy) || !preferences.webPushConfigured} className="w-full rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 disabled:opacity-50">{busy === "push" ? "Enabling…" : preferences.pushSubscriptions ? "Enable Web Push on this browser" : "Enable Web Push on this browser"}</button> : null}
          {preferences.status === "active" && preferences.channels.includes("web_push") && !preferences.webPushConfigured ? <p className="text-xs text-slate-500">Web Push is not configured yet. WhatsApp or SMS can still be selected when you submit a request.</p> : null}
        </>
      ) : null}
    </div>
  );
}
