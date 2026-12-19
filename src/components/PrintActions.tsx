"use client";

import React from "react";
import { Printer, Copy, Check } from "lucide-react";

/**
 * Print / download toolbar for A4 documents.
 *
 * `window.print()` is the download path: every modern browser offers
 * "Save as PDF" in the print dialog, so the agency and the landlord can both
 * keep a stamped A4 copy without any extra PDF service.
 */
export function PrintActions({
  copyText,
  copyLabel = "Copy verification link",
  compact = false,
}: {
  copyText?: string;
  copyLabel?: string;
  /** Shrinks the toolbar for the 80mm thermal receipt. */
  compact?: boolean;
}) {
  const [copied, setCopied] = React.useState(false);

  return (
    <div className="no-print flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => window.print()}
        className={
          compact
            ? "inline-flex items-center gap-1 rounded-md bg-[#064E3B] px-2 py-1 text-[9px] font-bold text-white"
            : "inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-3 py-2 text-[12px] font-bold text-white shadow-sm hover:bg-[#053c2e]"
        }
      >
        <Printer className={compact ? "h-3 w-3" : "h-4 w-4"} /> Print / Save as A4 PDF
      </button>
      {copyText && (
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(copyText);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch {
              setCopied(false);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-[12px] font-bold text-slate-700 hover:bg-slate-50"
        >
          {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
          {copied ? "Copied" : copyLabel}
        </button>
      )}
    </div>
  );
}
