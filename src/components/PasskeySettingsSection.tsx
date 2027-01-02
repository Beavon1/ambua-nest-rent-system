"use client";

import React, { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import {
  AlertCircle,
  CheckCircle2,
  Fingerprint,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";

function subscribeNoop() {
  return () => undefined;
}
function passkeySupportedSnapshot() {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function";
}
function passkeySupportedServerSnapshot() {
  return false;
}

interface PasskeyDevice {
  id: string;
  deviceName: string;
  transports: string[];
  scope: string;
  createdAt: string;
}

/**
 * "Fingerprint / Face Scan Login" — device management for platform passkeys.
 * Add this device (platform authenticator, user verification required) and
 * remove any registered device. Password login stays available as a fallback.
 */
export function PasskeySettingsSection() {
  const [devices, setDevices] = useState<PasskeyDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const supported = useSyncExternalStore(
    subscribeNoop,
    passkeySupportedSnapshot,
    passkeySupportedServerSnapshot
  );

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/passkey/credentials", { cache: "no-store" });
      const json = (await res.json().catch(() => ({}))) as {
        credentials?: PasskeyDevice[];
        error?: string;
      };
      if (res.ok) setDevices(json.credentials ?? []);
      else setError(json.error || "Could not load your registered devices.");
    } catch {
      setError("Network error while loading your registered devices.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of this actor's registered passkey devices
    if (supported) void load();
  }, [supported, load]);

  const addDevice = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const optionsRes = await fetch("/api/auth/passkey/register/options", {
        method: "POST",
        cache: "no-store",
      });
      const optionsJson = (await optionsRes.json().catch(() => ({}))) as {
        optionsJSON?: PublicKeyCredentialCreationOptionsJSON;
        error?: string;
      };
      if (!optionsRes.ok || !optionsJson.optionsJSON) {
        throw new Error(optionsJson.error || "Could not start passkey registration.");
      }

      let response: RegistrationResponseJSON;
      try {
        response = await startRegistration({ optionsJSON: optionsJson.optionsJSON });
      } catch {
        throw new Error("Fingerprint / Face Scan setup was cancelled or not recognised.");
      }

      const deviceName =
        typeof navigator !== "undefined" && navigator.userAgent.includes("Mac")
          ? "This Mac"
          : typeof navigator !== "undefined" && navigator.userAgent.includes("iPhone")
            ? "This iPhone"
            : typeof navigator !== "undefined" && navigator.userAgent.includes("Android")
              ? "This Android device"
              : "This device";

      const verifyRes = await fetch("/api/auth/passkey/register/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ response, deviceName }),
        cache: "no-store",
      });
      const verifyJson = (await verifyRes.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!verifyRes.ok || !verifyJson.ok) {
        throw new Error(verifyJson.error || "Could not complete passkey registration.");
      }
      setNotice("Fingerprint / Face Scan is now enabled on this device.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add this device.");
    } finally {
      setBusy(false);
    }
  };

  const removeDevice = async (id: string) => {
    setError(null);
    setNotice(null);
    setRemovingId(id);
    try {
      const res = await fetch("/api/auth/passkey/credentials", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) throw new Error(json.error || "Could not remove that device.");
      setNotice("Passkey removed from that device.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove that device.");
    } finally {
      setRemovingId(null);
    }
  };

  if (!supported) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <h2 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
          <Fingerprint className="h-4 w-4 text-forest" />
          Fingerprint / Face Scan Login
        </h2>
        <p className="mt-2 text-[11.5px] leading-relaxed text-slate-500">
          This browser or device does not support passkeys. Continue using your password, access
          code or WhatsApp verification code.
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-forest">
            <Fingerprint className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">Fingerprint / Face Scan Login</h2>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600">
              Use your device&apos;s fingerprint or face scan to sign in without typing a password.
              Your biometric data never leaves this device.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void addDevice()}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-xl bg-forest px-3 py-2 text-[11.5px] font-bold text-white hover:bg-emerald-900 disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          Add this device
        </button>
      </div>

      {error ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] font-semibold text-rose-800">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11.5px] font-semibold text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {notice}
        </p>
      ) : null}

      {loading ? (
        <p className="text-[11px] text-slate-500">Loading registered devices…</p>
      ) : devices.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-3 text-[11.5px] text-slate-600">
          No passkeys registered yet. Tap <span className="font-bold">Add this device</span> to enable
          Fingerprint / Face Scan sign-in.
        </p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {devices.map((device) => (
            <li key={device.id} className="flex items-center justify-between gap-2 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-[12px] font-bold text-slate-900">{device.deviceName}</p>
                <p className="text-[10.5px] text-slate-500">
                  Added {new Date(device.createdAt).toLocaleDateString()} · {device.scope === "scout_only" ? "Scout Portal" : "Agency console"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void removeDevice(device.id)}
                disabled={removingId === device.id}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[10.5px] font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-60"
              >
                {removingId === device.id ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Trash2 className="h-3 w-3" />
                )}
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      <p className="text-[10px] leading-relaxed text-slate-500">
        Password, access-code and WhatsApp verification sign-in remain available if you lose this
        device. Removing a passkey signs it out immediately.
      </p>
    </section>
  );
}

export default PasskeySettingsSection;
