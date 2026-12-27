/**
 * TikTok caption preview resolution (server-safe, injectable fetch).
 *
 * Resolves a pasted/shared TikTok link to its canonical video, reads the
 * caption through TikTok's allowlisted oEmbed endpoint, and parses it into
 * pre-fillable listing fields. Nothing is saved: the listing forms receive
 * the parsed fields, the user reviews/edits them, and publish still goes
 * through the full Anti-Scam Audit Gate on the create endpoint.
 *
 * When oEmbed cannot be reached (TikTok down, rate-limited) but the user
 * shared the caption text itself, the shared text is parsed as a fallback
 * and flagged with `oembedWarning` so the form can say so honestly.
 */
import {
  extractTikTokUrlFromText,
  hasCaptionSignal,
  mergeParsedCaptions,
  parseTikTokCaption,
  type ParsedTikTokCaption,
} from "./caption-parser";
import { fetchTikTokOEmbed } from "./tiktok-audit";
import { resolveTikTokVideo } from "./tiktok";

export interface TikTokCaptionPreviewInput {
  /** Pasted TikTok link (any alias the forms/share sheet send). */
  tiktokUrl?: unknown;
  url?: unknown;
  /** Shared caption text, used as a supplement/fallback to oEmbed. */
  text?: unknown;
  title?: unknown;
}

export interface TikTokCaptionPreview {
  /** Canonical TikTok video URL. */
  videoUrl: string;
  tiktokVideoUrl: string;
  videoId: string;
  /** Creator handle of the resolved video ("" when TikTok did not say). */
  handle: string;
  authorHandle: string;
  authorName: string;
  /** Caption text the fields were parsed from (oEmbed title preferred). */
  caption: string;
  parsed: ParsedTikTokCaption;
  /** Set when fields came from shared text because oEmbed was unreachable. */
  oembedWarning?: string;
}

/** Flat shape returned by both preview endpoints (`/api/scout/parse-tiktok`,
 *  `/api/marketplace/parse-tiktok`) so the two forms share one type. */
export interface TikTokCaptionPreviewResponse extends Omit<TikTokCaptionPreview, "parsed"> {
  ok: true;
  parsed: ParsedTikTokCaption;
  /** The pre-fillable listing fields, mirrored flat for convenience. */
  fields: {
    title: string;
    unitType: ParsedTikTokCaption["unitType"];
    monthlyRentKes: number | null;
    depositKes: number | null;
    viewingFeeKes: number | null;
    estate: string;
    eldoretArea: ParsedTikTokCaption["eldoretArea"];
    landmark: string;
  };
  title: string;
  unitType: ParsedTikTokCaption["unitType"];
  monthlyRentKes: number | null;
  depositKes: number | null;
  viewingFeeKes: number | null;
  estate: string;
  eldoretArea: ParsedTikTokCaption["eldoretArea"];
  landmark: string;
  missingFields: string[];
}

export class TikTokCaptionPreviewError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "TikTokCaptionPreviewError";
    this.code = code;
    this.status = status;
  }
}

function asText(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.slice(0, maxLength) : "";
}

/**
 * Resolve `input` and parse its caption. Throws `TikTokCaptionPreviewError`
 * with an HTTP-ready code/status when there is no usable TikTok link, the
 * link does not resolve, or neither oEmbed nor shared text yields a caption.
 */
export async function resolveTikTokCaptionPreview(
  input: TikTokCaptionPreviewInput,
  fetchImpl: typeof fetch = fetch
): Promise<TikTokCaptionPreview> {
  const sharedText = [asText(input.title, 500), asText(input.text, 4000)]
    .filter(Boolean)
    .join("\n");
  const rawUrl =
    extractTikTokUrlFromText(input.tiktokUrl) ||
    extractTikTokUrlFromText(input.url) ||
    extractTikTokUrlFromText(sharedText);
  if (!rawUrl) {
    throw new TikTokCaptionPreviewError(
      "TIKTOK_URL_REQUIRED",
      400,
      "Paste a TikTok video link first, then auto-fill from its caption."
    );
  }

  const resolved = await resolveTikTokVideo(rawUrl, fetchImpl);
  if (!resolved.ok) {
    throw new TikTokCaptionPreviewError("TIKTOK_LINK_INVALID", 400, resolved.error);
  }

  const sharedParsed = sharedText.trim() ? parseTikTokCaption(sharedText) : null;

  try {
    const metadata = await fetchTikTokOEmbed(resolved.videoUrl, fetchImpl);
    const oembedParsed = parseTikTokCaption(metadata.title);
    const merged = sharedParsed ? mergeParsedCaptions(oembedParsed, sharedParsed) : oembedParsed;
    const authorHandle = String(metadata.author_unique_id || metadata.authorHandle || resolved.handle || "");
    return {
      videoUrl: resolved.videoUrl,
      tiktokVideoUrl: resolved.videoUrl,
      videoId: resolved.videoId,
      handle: authorHandle,
      authorHandle,
      authorName: String(metadata.author_nickname || metadata.authorNickname || ""),
      caption: merged.caption || String(metadata.title ?? ""),
      parsed: merged,
    };
  } catch (error) {
    if (sharedParsed && hasCaptionSignal(sharedParsed)) {
      return {
        videoUrl: resolved.videoUrl,
        tiktokVideoUrl: resolved.videoUrl,
        videoId: resolved.videoId,
        handle: resolved.handle,
        authorHandle: resolved.handle,
        authorName: "",
        caption: sharedParsed.caption,
        parsed: sharedParsed,
        oembedWarning:
          "TikTok's caption service could not be reached just now, so these fields were filled from the text you shared. Please review them carefully before publishing.",
      };
    }
    const detail = error instanceof Error ? error.message : "TikTok oEmbed could not be reached.";
    throw new TikTokCaptionPreviewError(
      "TIKTOK_OEMBED_FAILED",
      502,
      `Could not read that TikTok caption just now (${detail}). Paste the link again in a moment, or fill the listing in manually — publishing still checks the video.`
    );
  }
}

/**
 * Build the flat endpoint response from a resolved preview.
 *
 * Guardrail: a viewing fee is never auto-populated from a TikTok caption, so
 * the fee is stripped here (the forms strip it again) — the publisher enters
 * one explicitly if they want a figure shown.
 */
export function tikTokCaptionPreviewResponse(preview: TikTokCaptionPreview): TikTokCaptionPreviewResponse {
  const parsed: ParsedTikTokCaption = { ...preview.parsed, viewingFeeKes: null };
  return {
    ...preview,
    ok: true,
    parsed,
    fields: {
      title: parsed.title,
      unitType: parsed.unitType,
      monthlyRentKes: parsed.monthlyRentKes,
      depositKes: parsed.depositKes,
      viewingFeeKes: null,
      estate: parsed.estate,
      eldoretArea: parsed.eldoretArea,
      landmark: parsed.landmark,
    },
    title: parsed.title,
    unitType: parsed.unitType,
    monthlyRentKes: parsed.monthlyRentKes,
    depositKes: parsed.depositKes,
    viewingFeeKes: null,
    estate: parsed.estate,
    eldoretArea: parsed.eldoretArea,
    landmark: parsed.landmark,
    missingFields: parsed.missingFields,
  };
}
