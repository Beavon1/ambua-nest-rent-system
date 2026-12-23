"use client";

import { useEffect, useRef } from "react";

const PX_PER_MM = 96 / 25.4;

/**
 * Print button of the 80mm receipt. Browsers ignore an automatic page length,
 * so the page is set to the measured length of the slip: the printer then cuts
 * right after the last line instead of feeding a full A4 length.
 */
export function ThermalPrintButton({ targetId }: { targetId: string }) {
  const style = useRef<HTMLStyleElement | null>(null);

  useEffect(() => {
    const fit = () => {
      const slip = document.getElementById(targetId);
      if (!slip) return;
      const height = Math.ceil(slip.scrollHeight / PX_PER_MM) + 8;
      style.current ??= document.body.appendChild(document.createElement("style"));
      style.current.textContent = `@media print { @page { size: 80mm ${Math.max(80, height)}mm; margin: 2mm; } }`;
    };
    fit();
    void document.fonts?.ready.then(fit);
    window.addEventListener("beforeprint", fit);
    return () => {
      window.removeEventListener("beforeprint", fit);
      style.current?.remove();
      style.current = null;
    };
  }, [targetId]);

  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="tap-target rounded-xl bg-forest px-5 py-2.5 text-sm font-bold text-white hover:bg-forest-deep"
    >
      Print 80mm receipt
    </button>
  );
}
