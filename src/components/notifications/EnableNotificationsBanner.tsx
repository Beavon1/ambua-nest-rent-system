"use client";

import { useCallback, useEffect, useState } from "react";
import { ELDORET_AREAS, ALL_AREAS_SELECTION } from "@/lib/marketplace/constants";
import { isSingleRoomUnitInput } from "@/lib/marketplace/unit-categories";
import { enablePushNotifications, notificationPermissionState } from "@/lib/notifications/client";

export interface EnableNotificationsBannerProps {
  /** Who the device belongs to — defaults to the public house-feed tenant. */
  role?: "admin" | "scout" | "tenant";
  /** Compact variant for inline settings rows. */
  compact?: boolean;
}

type BannerState = "idle" | "working" | "enabled" | "denied" | "unsupported" | "error";

/**
 * "Enable Alerts" banner for FCM push (web PWA + Android WebView/APK).
 *
 * The subscriber picks their preferred Eldoret areas and can opt into
 * promotional broadcasts. Single rooms are rejected in validation, matching
 * the marketplace-wide rule. Copy here never mentions payments, Till numbers
 * or viewing fees — alerts link back to the verified public feed.
 */
export function EnableNotificationsBanner({ role = "tenant", compact = false }: EnableNotificationsBannerProps) {
  const [state, setState] = useState<BannerState>("idle");
  const [message, setMessage] = useState("");
  const [permission, setPermission] = useState<string>("default");
  const [areas, setAreas] = useState<string[]>([ALL_AREAS_SELECTION]);
  const [promoOptIn, setPromoOptIn] = useState(false);
  const [showOptions, setShowOptions] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPermission(notificationPermissionState()), 0);
    return () => clearTimeout(timer);
  }, []);

  const toggleArea = (area: string) => {
    setAreas((current) => {
      if (area === ALL_AREAS_SELECTION) return [ALL_AREAS_SELECTION];
      const next = current.includes(area) ? current.filter((item) => item !== area) : [...current.filter((a) => a !== ALL_AREAS_SELECTION), area];
      return next.length ? next : [ALL_AREAS_SELECTION];
    });
  };

  const enable = useCallback(async () => {
    setState("working");
    setMessage("");
    const result = await enablePushNotifications({
      role,
      preferredAreas: areas,
      promoOptIn,
    });
    if (result.ok) {
      setState("enabled");
      setPermission("granted");
      setMessage(
        result.source === "android-bridge"
          ? "Alerts enabled on this device."
          : "Alerts enabled — you will be notified the moment a matching listing goes live."
      );
      return;
    }
    if (result.source === "denied") {
      setState("denied");
      setMessage("Notifications are blocked in your browser settings. Re-enable them to get alerts.");
      return;
    }
    if (result.source === "unsupported") {
      setState("unsupported");
      setMessage("This device cannot receive push alerts.");
      return;
    }
    setState("error");
    setMessage(result.error || "Could not enable alerts. Try again shortly.");
  }, [areas, promoOptIn, role]);

  if (state === "enabled" && !showOptions) {
    return (
      <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
        <p className="text-sm font-semibold text-emerald-900">Alerts enabled</p>
        <p className="mt-0.5 text-xs text-emerald-800">{message}</p>
        <button
          type="button"
          onClick={() => setShowOptions(true)}
          className="mt-2 text-[11px] font-bold text-emerald-900 underline underline-offset-2"
        >
          Adjust preferences
        </button>
      </div>
    );
  }

  const blocked = permission === "denied" || state === "denied";

  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-slate-900">Get instant alerts</p>
          <p className="mt-0.5 text-xs text-slate-600">
            Bedsitters, 1–5 bedroom units, own compounds and commercial shops — verified listings only.
            {" "}Questions? Call the Ambua Nest Realty desk on 0722712935.
          </p>
        </div>
        <button
          type="button"
          onClick={enable}
          disabled={state === "working"}
          className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-700 disabled:opacity-60"
        >
          {state === "working" ? "Enabling…" : "Enable Alerts"}
        </button>
      </div>

      {(blocked || state === "error" || state === "unsupported") && message ? (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">{message}</p>
      ) : null}

      {!compact ? (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => setShowOptions((value) => !value)}
            className="text-[11px] font-bold text-slate-600 underline underline-offset-2"
          >
            {showOptions ? "Hide alert preferences" : "Alert preferences"}
          </button>
          {showOptions ? (
            <div className="mt-3 space-y-3">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Preferred areas</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAreas([ALL_AREAS_SELECTION])}
                    className={`rounded-full px-3 py-1 text-[11px] font-bold ${areas[0] === ALL_AREAS_SELECTION ? "bg-slate-900 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
                  >
                    All Eldoret Areas
                  </button>
                  {ELDORET_AREAS.map((area) => (
                    <button
                      key={area}
                      type="button"
                      onClick={() => toggleArea(area)}
                      className={`rounded-full px-3 py-1 text-[11px] font-bold ${areas.includes(area) ? "bg-slate-900 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
                    >
                      {area}
                    </button>
                  ))}
                </div>
              </div>
              <label className="flex items-start gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={promoOptIn}
                  onChange={(event) => setPromoOptIn(event.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5"
                />
                <span>
                  Also alert me about new promotions and campaigns. You can reply{" "}
                  <span className="font-bold">STOP</span> to any WhatsApp broadcast to opt out instantly.
                </span>
              </label>
              <button
                type="button"
                onClick={enable}
                disabled={state === "working"}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-700 disabled:opacity-60"
              >
                {state === "working" ? "Saving…" : "Save preferences & enable"}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
