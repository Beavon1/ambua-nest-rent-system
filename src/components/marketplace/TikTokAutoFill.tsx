"use client";

/**
 * Shared "Auto-fill from TikTok caption" behaviour for the Scout Portal
 * listing form and the Agent Workspace listing form.
 *
 * Both forms keep their manual link-paste flow exactly as before. This hook
 * only *adds* pre-fill: it asks the authenticated preview endpoint
 * (`/api/scout/parse-tiktok` or `/api/marketplace/parse-tiktok`) for the
 * caption-parsed fields and applies the ones the user has not edited yet
 * (see `buildCaptionAutoFillPatch`). It also auto-triggers, debounced, when
 * a valid TikTok link is pasted into a still-empty form, and can parse
 * shared text locally when a share brought text but no usable link.
 * Publishing is untouched — the create endpoints still run the Anti-Scam
 * Audit Gate.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { api, errorText, quietButton } from "@/components/ui-kit";
import {
  CAPTION_AUTOFILL_BANNER,
  CAPTION_AUTOFILL_BUTTON,
  CAPTION_MISSING_RENT_LABEL,
  buildCaptionAutoFillPatch,
  hasCaptionSignal,
  parseTikTokCaption,
  type CaptionAutoFillCurrent,
  type CaptionAutoFillPatch,
} from "@/lib/marketplace/caption-parser";
import { parseTikTokVideoLink } from "@/lib/marketplace/tiktok";
import type { TikTokCaptionPreviewResponse } from "@/lib/marketplace/caption-preview";

export interface TikTokAutoFillOptions {
  /** Preview endpoint for this portal (`/api/scout/parse-tiktok` | `/api/marketplace/parse-tiktok`). */
  endpoint: string;
  /** Snapshot of the form's current patch-relevant values. */
  getCurrent: () => CaptionAutoFillCurrent;
  /** Apply an approved patch to the form's state setters. */
  applyPatch: (patch: CaptionAutoFillPatch) => void;
  /** TRUE while the form is still blank (nothing typed that auto-fill could overwrite). */
  isEmptyForm: () => boolean;
}

export interface TikTokAutoFill {
  touchedFields: ReadonlySet<string>;
  markTouched: (field: string) => void;
  autoFillBusy: boolean;
  autoFilled: boolean;
  missingFields: string[];
  autoFillError: string;
  autoFillWarning: string;
  /** Estate named in the caption that has no canonical area to select ("" = none). */
  estateNote: string;
  /** One-click + share-target entry point: resolve the link and pre-fill. */
  runAutoFill: (url: string, sharedText?: string) => Promise<boolean>;
  /** Parse shared text locally (share arrived without a usable link). */
  applyLocalCaption: (text: string) => boolean;
  /** URL onChange handler: keeps the manual value, schedules auto-fill for an empty form. */
  handleUrlChange: (value: string, setter: (value: string) => void) => void;
}

export function useTikTokAutoFill(options: TikTokAutoFillOptions): TikTokAutoFill {
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const [touchedFields, setTouchedFields] = useState<ReadonlySet<string>>(new Set());
  const touchedRef = useRef<ReadonlySet<string>>(touchedFields);
  const [autoFillBusy, setAutoFillBusy] = useState(false);
  const busyRef = useRef(false);
  const [autoFilled, setAutoFilled] = useState(false);
  const [missingFields, setMissingFields] = useState<string[]>([]);
  const [autoFillError, setAutoFillError] = useState("");
  const [autoFillWarning, setAutoFillWarning] = useState("");
  const [estateNote, setEstateNote] = useState("");
  const lastFilledUrlRef = useRef("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const markTouched = useCallback((field: string) => {
    if (touchedRef.current.has(field)) return;
    const next = new Set(touchedRef.current);
    next.add(field);
    touchedRef.current = next;
    setTouchedFields(next);
    if (field === "eldoretArea") setEstateNote("");
  }, []);

  const applyParsed = useCallback((parsed: Parameters<typeof buildCaptionAutoFillPatch>[0], warning = "") => {
    const patch = buildCaptionAutoFillPatch(parsed, optionsRef.current.getCurrent(), touchedRef.current);
    optionsRef.current.applyPatch(patch);
    setMissingFields(patch.missingFields);
    setEstateNote(parsed.estate && !parsed.eldoretArea && !touchedRef.current.has("eldoretArea") ? parsed.estate : "");
    setAutoFilled(true);
    setAutoFillError("");
    setAutoFillWarning(warning);
  }, []);

  const runAutoFill = useCallback(async (url: string, sharedText = ""): Promise<boolean> => {
    const target = url.trim();
    if (!target || busyRef.current) return false;
    busyRef.current = true;
    setAutoFillBusy(true);
    setAutoFillError("");
    try {
      const preview = await api<TikTokCaptionPreviewResponse>(optionsRef.current.endpoint, {
        method: "POST",
        body: JSON.stringify({ tiktokUrl: target, text: sharedText }),
      });
      lastFilledUrlRef.current = preview.tiktokVideoUrl || target;
      applyParsed(preview.parsed, preview.oembedWarning ?? "");
      return true;
    } catch (err) {
      // A share that carried caption text can still pre-fill locally when
      // TikTok's caption service is unreachable; the saved listing is still
      // fully audited at publish time.
      if (sharedText.trim()) {
        const local = parseTikTokCaption(sharedText);
        if (hasCaptionSignal(local)) {
          applyParsed(
            local,
            "We filled what we could from the text you shared. Please review every field carefully before publishing."
          );
          return true;
        }
      }
      setAutoFillError(errorText(err));
      return false;
    } finally {
      busyRef.current = false;
      setAutoFillBusy(false);
    }
  }, [applyParsed]);

  const applyLocalCaption = useCallback((text: string): boolean => {
    const parsed = parseTikTokCaption(text);
    if (!hasCaptionSignal(parsed)) {
      setAutoFillError("We received shared text, but no TikTok link or listing details were in it. Paste the TikTok video link to auto-fill.");
      return false;
    }
    applyParsed(parsed);
    return true;
  }, [applyParsed]);

  const handleUrlChange = useCallback(
    (value: string, setter: (value: string) => void) => {
      setter(value);
      if (timerRef.current) clearTimeout(timerRef.current);
      const trimmed = value.trim();
      if (!trimmed || trimmed === lastFilledUrlRef.current) return;
      const link = parseTikTokVideoLink(trimmed);
      if (link.kind === "invalid") return;
      // Auto-trigger only for a link pasted into a still-empty form; manual
      // typing into a form already in progress uses the button instead, so
      // nothing the user already edited can be overwritten.
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (!optionsRef.current.isEmptyForm()) return;
        void runAutoFill(trimmed);
      }, 800);
    },
    [runAutoFill]
  );

  return {
    touchedFields,
    markTouched,
    autoFillBusy,
    autoFilled,
    missingFields,
    autoFillError,
    autoFillWarning,
    estateNote,
    runAutoFill,
    applyLocalCaption,
    handleUrlChange,
  };
}

/** The one-click button rendered next to the TikTok URL field in both forms. */
export function TikTokAutoFillButton({
  onClick,
  disabled,
  busy,
}: {
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <button type="button" disabled={disabled || busy} onClick={onClick} className={quietButton}>
      <Sparkles className="h-4 w-4 text-forest" />
      {busy ? "Reading TikTok caption…" : CAPTION_AUTOFILL_BUTTON}
    </button>
  );
}

/**
 * Post-auto-fill banner: exact review prompt plus, in plain English, any
 * field the caption could not supply (e.g. the monthly rent) and any estate
 * that still needs the closest listed area picked.
 */
export function TikTokAutoFillBanner({
  show,
  missingFields,
  estateNote,
  warning,
  error,
}: {
  show: boolean;
  missingFields: string[];
  estateNote: string;
  warning: string;
  error: string;
}) {
  if (error) {
    return <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p>;
  }
  if (!show) return null;
  const rentMissing = missingFields.includes(CAPTION_MISSING_RENT_LABEL);
  return (
    <div role="status" className="space-y-1 rounded-xl bg-emerald-50 p-3 ring-1 ring-emerald-200">
      <p className="text-sm font-bold text-emerald-900">{CAPTION_AUTOFILL_BANNER}</p>
      {warning ? <p className="text-xs font-semibold text-emerald-800">{warning}</p> : null}
      {missingFields.length ? (
        <p className="text-xs font-semibold text-amber-800">
          Still needed: {missingFields.join(", ")}.
          {rentMissing ? " Monthly rent was not mentioned in the TikTok caption, so please add it before publishing." : ""}
        </p>
      ) : (
        <p className="text-xs text-emerald-800">Title, rent and area look filled in — just review and tap Publish.</p>
      )}
      {estateNote ? (
        <p className="text-xs text-emerald-800">
          Your caption mentions {estateNote}, which is not a listed area yet. Pick the closest listed area above; your title still shows {estateNote}.
        </p>
      ) : null}
    </div>
  );
}
