"use client";

/**
 * Shared "TikTok link → listing fields" behaviour for the Scout Portal
 * listing form and the Agent Workspace listing form.
 *
 * Two modes, both triggered by one tap (or a pasted link into a still-empty
 * form):
 *
 *   * Caption-only (no `importEndpoint`, the Agent Workspace): the form's
 *     preview endpoint (`/api/marketplace/parse-tiktok`) resolves the link
 *     and reads the caption via oEmbed. Nothing is downloaded or stored —
 *     the form attaches the TikTok link itself, so the listing publishes
 *     with `videoUrl` empty and `tiktokVideoId` populated, and the public
 *     feed plays TikTok's embed player. No R2 storage is required.
 *   * Import (Scout Portal): `POST /api/scout/import-tiktok` additionally
 *     downloads the clean MP4 into the marketplace bucket, handed to the
 *     form through `onVideoImported` like a manual upload.
 *
 * Fields the user already edited are never overwritten
 * (`buildCaptionAutoFillPatch`), the viewing fee is never auto-filled from a
 * TikTok caption (see `TIKTOK_IMPORT_FEE_NOTE`), and publishing still runs the
 * full Anti-Scam Audit Gate server-side.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { api, errorText, quietButton } from "@/components/ui-kit";
import {
  CAPTION_AUTOFILL_BANNER,
  CAPTION_MISSING_RENT_LABEL,
  buildCaptionAutoFillPatch,
  hasCaptionSignal,
  parseTikTokCaption,
  type CaptionAutoFillCurrent,
  type CaptionAutoFillPatch,
} from "@/lib/marketplace/caption-parser";
import { parseTikTokVideoLink } from "@/lib/marketplace/tiktok";
import type { TikTokCaptionPreviewResponse } from "@/lib/marketplace/caption-preview";
import {
  TIKTOK_IMPORT_BUTTON,
  TIKTOK_IMPORT_FALLBACK_HINT,
  TIKTOK_IMPORT_PROGRESS,
  TIKTOK_IMPORT_SUCCESS,
  type ImportedTikTokMedia,
  type TikTokImportResponse,
} from "@/lib/marketplace/tiktok-import-contract";

/** Caption preview endpoint used only as a fallback when no import route is set. */
const DEFAULT_PREVIEW_LABEL = "Reading TikTok caption…";

export interface TikTokAutoFillOptions {
  /** Preview endpoint for this portal (`/api/scout/parse-tiktok` | `/api/marketplace/parse-tiktok`). */
  endpoint: string;
  /** Import endpoint for this portal (`/api/scout/import-tiktok` | `/api/marketplace/import-tiktok`). */
  importEndpoint?: string;
  /** Snapshot of the form's current patch-relevant values. */
  getCurrent: () => CaptionAutoFillCurrent;
  /** Apply an approved patch to the form's state setters. */
  applyPatch: (patch: CaptionAutoFillPatch) => void;
  /** TRUE while the form is still blank (nothing typed that auto-fill could overwrite). */
  isEmptyForm: () => boolean;
  /**
   * Attach the imported MP4 (and cover) to the form exactly like a manual
   * upload. Called only after the server stored the file.
   */
  onVideoImported?: (media: ImportedTikTokMedia) => void;
  /**
   * The imported video no longer matches the field (link edited or cleared):
   * detach it so a listing never references another post's MP4.
   */
  onVideoCleared?: () => void;
}

export type TikTokImportState = "idle" | "importing" | "imported" | "error";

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
  /** The stored MP4/cover returned by the import endpoint (null until imported). */
  importedVideo: ImportedTikTokMedia | null;
  /** Drives the form's progress state. */
  importState: TikTokImportState;
  /** "Extracting and importing video..." while the MP4 downloads + uploads. */
  progressLabel: string;
  /** One-click + share-target entry point: import the video and pre-fill fields. */
  runAutoFill: (url: string, sharedText?: string) => Promise<boolean>;
  /** Parse shared text locally (share arrived without a usable link). */
  applyLocalCaption: (text: string) => boolean;
  /** URL onChange handler: keeps the manual value, schedules auto-fill for an empty form. */
  handleUrlChange: (value: string, setter: (value: string) => void) => void;
  /** Forget an attached import (e.g. the link was replaced or cleared). */
  clearImportedVideo: () => void;
}

/**
 * Guardrail: a viewing fee is never auto-populated from a TikTok caption —
 * the scout decides whether a figure is shown on the public card.
 */
function withoutViewingFee(patch: CaptionAutoFillPatch): CaptionAutoFillPatch {
  const next: CaptionAutoFillPatch = { ...patch };
  delete next.viewingFeeKes;
  return next;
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
  const [importedVideo, setImportedVideo] = useState<ImportedTikTokMedia | null>(null);
  const [importState, setImportState] = useState<TikTokImportState>("idle");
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

  const applyParsed = useCallback(
    (
      parsed: Parameters<typeof buildCaptionAutoFillPatch>[0],
      warning = "",
      media: ImportedTikTokMedia | null = null
    ) => {
      const patch = withoutViewingFee(
        buildCaptionAutoFillPatch(parsed, optionsRef.current.getCurrent(), touchedRef.current)
      );
      optionsRef.current.applyPatch(patch);
      setMissingFields(patch.missingFields);
      setEstateNote(parsed.estate && !parsed.eldoretArea && !touchedRef.current.has("eldoretArea") ? parsed.estate : "");
      setAutoFilled(true);
      setAutoFillError("");
      const warnings = [warning].filter(Boolean);
      if (media) warnings.push(TIKTOK_IMPORT_SUCCESS);
      setAutoFillWarning(warnings.join(" "));
      if (media) {
        setImportedVideo(media);
        setImportState("imported");
        optionsRef.current.onVideoImported?.(media);
      }
    },
    []
  );

  const runAutoFill = useCallback(async (url: string, sharedText = ""): Promise<boolean> => {
    const target = url.trim();
    if (!target || busyRef.current) return false;
    busyRef.current = true;
    setAutoFillBusy(true);
    setAutoFillError("");
    const importEndpoint = optionsRef.current.importEndpoint;
    // Only the import mode downloads/stores an MP4; caption-only mode just
    // reads the caption, so it never enters the "importing" progress state.
    if (importEndpoint) setImportState("importing");
    try {
      if (importEndpoint) {
        // One round-trip: extract the clean MP4, store it, parse the caption.
        const imported = await api<TikTokImportResponse>(importEndpoint, {
          method: "POST",
          body: JSON.stringify({ tiktokUrl: target, text: sharedText }),
        });
        lastFilledUrlRef.current = imported.tiktokVideoUrl || target;
        applyParsed(
          imported.parsed,
          (imported.warnings ?? []).filter((note) => note !== TIKTOK_IMPORT_FALLBACK_HINT).join(" "),
          {
            videoUrl: imported.videoUrl,
            videoKey: imported.videoKey,
            coverUrl: imported.coverUrl,
            coverKey: imported.coverKey,
            durationSeconds: imported.durationSeconds,
          }
        );
        return true;
      }

      // Caption-only preview (no import route configured on this portal).
      const preview = await api<TikTokCaptionPreviewResponse>(optionsRef.current.endpoint, {
        method: "POST",
        body: JSON.stringify({ tiktokUrl: target, text: sharedText }),
      });
      lastFilledUrlRef.current = preview.tiktokVideoUrl || target;
      applyParsed(preview.parsed, preview.oembedWarning ?? "");
      setImportState("idle");
      return true;
    } catch (err) {
      // A share that carried caption text can still pre-fill locally when the
      // import fails; the user then attaches the MP4 through "Upload video".
      const message = errorText(err);
      setImportState("error");
      if (sharedText.trim()) {
        const local = parseTikTokCaption(sharedText);
        if (hasCaptionSignal(local)) {
          applyParsed(
            local,
            "We filled what we could from the text you shared. Please review every field carefully before publishing."
          );
        }
      }
      setAutoFillError(importEndpoint ? `${message} ${TIKTOK_IMPORT_FALLBACK_HINT}`.trim() : message);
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
    setImportState("idle");
    return true;
  }, [applyParsed]);

  const clearImportedVideo = useCallback(() => {
    setImportedVideo(null);
    setImportState("idle");
    lastFilledUrlRef.current = "";
    optionsRef.current.onVideoCleared?.();
  }, []);

  const handleUrlChange = useCallback(
    (value: string, setter: (value: string) => void) => {
      setter(value);
      if (timerRef.current) clearTimeout(timerRef.current);
      const trimmed = value.trim();
      if (!trimmed) {
        // A cleared link must not leave a stale MP4 attached to the listing.
        clearImportedVideo();
        return;
      }
      if (trimmed === lastFilledUrlRef.current) return;
      // A different link than the one we imported: never attach that post's MP4
      // to another video's listing.
      if (lastFilledUrlRef.current) clearImportedVideo();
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
    [runAutoFill, clearImportedVideo]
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
    importedVideo,
    importState,
    progressLabel: importState === "importing" ? TIKTOK_IMPORT_PROGRESS : DEFAULT_PREVIEW_LABEL,
    runAutoFill,
    applyLocalCaption,
    handleUrlChange,
    clearImportedVideo,
  };
}

/** The one-click button rendered next to the TikTok URL field in both forms. */
export function TikTokAutoFillButton({
  onClick,
  disabled,
  busy,
  importing,
  label = TIKTOK_IMPORT_BUTTON,
}: {
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  importing?: boolean;
  /** Idle label; caption-only forms pass "Auto-fill from TikTok caption". */
  label?: string;
}) {
  return (
    <button type="button" disabled={disabled || busy} onClick={onClick} className={quietButton}>
      <Sparkles className="h-4 w-4 text-forest" />
      {busy ? (importing ? TIKTOK_IMPORT_PROGRESS : DEFAULT_PREVIEW_LABEL) : label}
    </button>
  );
}

/**
 * Post-import status: the exact review prompt, the native-player confirmation,
 * any field the caption could not supply (e.g. the monthly rent) and any estate
 * that still needs the closest listed area picked.
 */
export function TikTokAutoFillBanner({
  show,
  missingFields,
  estateNote,
  warning,
  error,
  importState = "idle",
}: {
  show: boolean;
  missingFields: string[];
  estateNote: string;
  warning: string;
  error: string;
  importState?: TikTokImportState;
}) {
  if (importState === "importing") {
    return (
      <div role="status" aria-live="polite" className="space-y-1 rounded-xl bg-sky-50 p-3 ring-1 ring-sky-200">
        <p className="flex items-center gap-2 text-sm font-bold text-sky-900">
          <Sparkles className="h-4 w-4 text-sky-700" /> {TIKTOK_IMPORT_PROGRESS}
        </p>
        <p className="text-xs text-sky-800">
          Downloading the clean MP4 from TikTok and storing it for this listing. Keep this page open — usually a few seconds.
        </p>
      </div>
    );
  }
  if (error) {
    return <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p>;
  }
  if (!show) return null;
  const rentMissing = missingFields.includes(CAPTION_MISSING_RENT_LABEL);
  return (
    <div role="status" className="space-y-1 rounded-xl bg-emerald-50 p-3 ring-1 ring-emerald-200">
      <p className="text-sm font-bold text-emerald-900">{CAPTION_AUTOFILL_BANNER}</p>
      {importState === "imported" ? (
        <p className="text-xs font-bold text-emerald-800">✓ {TIKTOK_IMPORT_SUCCESS}</p>
      ) : null}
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
