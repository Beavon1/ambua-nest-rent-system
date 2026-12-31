"use client";

import React, { useEffect, useState } from "react";
import { Download, X } from "lucide-react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** Detect whether the page is running as an installed PWA (standalone). */
function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  // Chromium: display-mode media query.
  if (window.matchMedia?.("(display-mode: standalone)")?.matches) return true;
  // iOS Safari: navigator.standalone is true after "Add to Home Screen".
  if ((navigator as unknown as { standalone?: boolean }).standalone === true) return true;
  return false;
}

/** Detect iPhone / iPad (including iPadOS which identifies as Mac with touch). */
function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPod|iPad/i.test(ua)) return true;
  // iPadOS 13+ reports as Mac but has touch — distinguish from desktop Mac.
  if (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) return true;
  return false;
}

/**
 * Detect in-app browsers that cannot install a PWA.
 *
 * Covers every host the desk is shared from: Instagram, Facebook (FBAN / FBAV /
 * FB_IAB / FB4A), LINE, WeChat, WhatsApp, TikTok (including its older
 * `musical_ly` and the Bytedance webview marker) and X/Twitter.
 */
function isInAppBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /Instagram|FBAN|FBAV|FB_IAB|FB4A|Line\/|WeChat|MicroMessenger|WhatsApp|TikTok|musical_ly|BytedanceWebview|Twitter/i.test(
    ua
  );
}

/**
 * "Install App" button with full iOS / iPadOS / Chromium / Android support.
 *
 * - Chromium / Android: uses the native `beforeinstallprompt` event for
 *   one-tap install.
 * - iPhone / iPad (including iPadOS touch-Mac): opens a concise 3-step
 *   Safari guide modal (Open in Safari → Share → Add to Home Screen → Add).
 * - Hidden when the page is already running standalone (installed PWA).
 * - Hidden on in-app browsers that cannot install PWAs.
 */
export function PwaInstallButton({ className }: { className?: string }) {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [showIosGuide, setShowIosGuide] = useState(false);
  // Platform detection computed once at render; the values are static per-device
  // and never change during the component lifetime, so useEffect/setState is not
  // needed (and would trip react-hooks/set-state-in-effect).
  const standalone = isStandalone();
  const ios = isIosDevice();
  const inApp = isInAppBrowser();

  useEffect(() => {
    const handler = (event: Event) => {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  // Nothing to show once the app is installed.
  if (standalone) return null;

  const iosDevice = ios;
  /**
   * In-app browsers cannot install anything themselves, so the CTA stays
   * visible there and opens the step-by-step guide (open in Safari → Share →
   * Add to Home Screen → Add). Chromium/Android keep the native prompt.
   */
  const canInstall = deferred || iosDevice || inApp;
  if (!canInstall) return null;

  return (
    <>
      <button
        type="button"
        className={
          className ??
          "inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-forest transition hover:bg-emerald-50"
        }
        onClick={() => {
          if (iosDevice || inApp) {
            setShowIosGuide(true);
          } else if (deferred) {
            deferred.prompt().catch(() => null);
            deferred.userChoice.catch(() => null).then(() => setDeferred(null));
          }
        }}
      >
        <Download className="h-4 w-4" aria-hidden="true" />
        Install App on this phone
      </button>

      {showIosGuide ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Install Ambua Nest Realty on your iPhone"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            className="w-full max-w-md rounded-t-3xl bg-white p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between">
              <h3 className="text-lg font-extrabold text-forest">Install Ambua Nest Realty</h3>
              <button
                type="button"
                onClick={() => setShowIosGuide(false)}
                className="rounded-full p-1 text-neutral-500 hover:bg-neutral-100"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <ol className="space-y-3 text-sm text-neutral-700">
              <li className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-bold text-forest">1</span>
                <span>
                  {inApp
                    ? iosDevice
                      ? "Open this page in Safari (tap the compass icon, or copy the link and paste it into Safari)."
                      : "Open this page in your browser — tap the menu (⋮) and choose Open in browser, or paste the link into Chrome or Safari."
                    : "If you're already in Safari, skip to step 2."}
                </span>
              </li>
              <li className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-bold text-forest">2</span>
                <span>Tap the <strong>Share</strong> button (square with arrow ↑) at the bottom of Safari.</span>
              </li>
              <li className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-bold text-forest">3</span>
                <span>Scroll down and tap <strong>Add to Home Screen</strong>, then confirm with <strong>Add</strong>.</span>
              </li>
            </ol>
            <p className="mt-4 text-xs text-neutral-500">Ambua Nest Realty will appear on your home screen like a native app.</p>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="mt-4 w-full rounded-xl bg-forest py-3 text-sm font-bold text-white transition hover:bg-emerald-800"
            >
              Got it
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
