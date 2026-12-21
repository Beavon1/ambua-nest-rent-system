"use client";

import React, { useEffect, useState } from "react";
import { Download } from "lucide-react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/**
 * "Install App" button driven by the browser's `beforeinstallprompt` event.
 * Renders nothing until the browser says the PWA is installable (criteria:
 * manifest + service worker + HTTPS — all shipped globally), so tenants on
 * browsers without install support simply don't see a dead button; the
 * manual instructions beside it cover them.
 */
export function PwaInstallButton({ className }: { className?: string }) {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const handler = (event: Event) => {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  if (!deferred) return null;

  return (
    <button
      type="button"
      className={
        className ??
        "inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-[#064E3B] transition hover:bg-emerald-50"
      }
      onClick={async () => {
        await deferred.prompt().catch(() => null);
        const choice = await deferred.userChoice.catch(() => null);
        if (choice) setDeferred(null);
      }}
    >
      <Download className="h-4 w-4" aria-hidden="true" />
      Install App on this phone
    </button>
  );
}
