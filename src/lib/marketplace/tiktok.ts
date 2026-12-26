/**
 * TikTok integration for the Eldoret video marketplace.
 *
 * Pure helpers (no database) that are safe to import from client components
 * and from the `tsx --test` suites. The only I/O lives in
 * `resolveTikTokShortLink`, which takes an injectable `fetch` and is restricted
 * to TikTok hosts over https with redirects followed manually (no SSRF pivot).
 *
 *   Handles   — `@name` / `name` / `https://www.tiktok.com/@name` → `name`
 *   Videos    — `https://www.tiktok.com/@user/video/{id}`, `/video/{id}`,
 *               `/v/{id}.html`, and share links `vm.tiktok.com/…` / `vt.tiktok.com/…`
 *               (resolved on the server to the canonical URL above).
 *   Embeds    — `https://www.tiktok.com/player/v1/{id}?controls=1&rel=0`
 */

/** TikTok usernames: 2–24 chars of letters, digits, `_` and `.`. */
export const TIKTOK_HANDLE_PATTERN = /^[A-Za-z0-9._]{2,24}$/;
/** Numeric post ids (current TikTok ids are 19 digits; accept a safe range). */
export const TIKTOK_VIDEO_ID_PATTERN = /^[0-9]{10,25}$/;

const WEB_HOSTS = new Set(["tiktok.com", "www.tiktok.com", "m.tiktok.com"]);
const SHORT_HOSTS = new Set(["vm.tiktok.com", "vt.tiktok.com"]);
const MAX_LINK_LENGTH = 600;
const MAX_REDIRECT_HOPS = 3;
const RESOLVE_TIMEOUT_MS = 5000;

/**
 * Normalises a TikTok username. Returns the handle without `@`, `""` for an
 * empty input (= disconnect), or `null` when the value is not a valid handle.
 */
export function normalizeTikTokHandle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return "";
  const profile = /^(?:https?:\/\/)?(?:www\.|m\.)?tiktok\.com\/@([^/?#\s]+)\/?(?:[?#].*)?$/i.exec(value);
  if (profile) value = profile[1];
  value = value.replace(/^@+/, "");
  return TIKTOK_HANDLE_PATTERN.test(value) ? value : null;
}

/** Canonical public profile URL, e.g. `https://www.tiktok.com/@ambuanestrealty`. */
export function tiktokProfileUrl(handle: string | null | undefined): string {
  const normalized = normalizeTikTokHandle(handle ?? "");
  return normalized ? `https://www.tiktok.com/@${normalized}` : "";
}

/** Canonical video URL (handle optional — TikTok redirects `/video/{id}`). */
export function tiktokVideoUrl(videoId: string, handle?: string | null): string {
  if (!TIKTOK_VIDEO_ID_PATTERN.test(videoId)) return "";
  const normalized = normalizeTikTokHandle(handle ?? "");
  return normalized ? `https://www.tiktok.com/@${normalized}/video/${videoId}` : `https://www.tiktok.com/video/${videoId}`;
}

/** Embed Player iframe source (`controls` on, related videos off). */
export function tiktokEmbedUrl(videoId: string | null | undefined): string {
  if (!videoId || !TIKTOK_VIDEO_ID_PATTERN.test(videoId)) return "";
  return `https://www.tiktok.com/player/v1/${videoId}?controls=1&rel=0`;
}

export type TikTokLinkParse =
  | { kind: "canonical"; videoId: string; handle: string }
  | { kind: "short"; url: string }
  | { kind: "invalid"; error: string };

const NOT_A_VIDEO = "That TikTok link does not point to a video. Use a link like https://www.tiktok.com/@username/video/1234567890123456789";

/**
 * Syntactic parse of a pasted TikTok link. Never performs I/O. Short share
 * links come back as `kind: "short"` and must go through
 * `resolveTikTokShortLink`.
 */
export function parseTikTokVideoLink(raw: unknown): TikTokLinkParse {
  if (typeof raw !== "string") return { kind: "invalid", error: "Paste a TikTok video link." };
  const value = raw.trim();
  if (!value) return { kind: "invalid", error: "Paste a TikTok video link." };
  if (value.length > MAX_LINK_LENGTH) return { kind: "invalid", error: "That link is too long." };

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return { kind: "invalid", error: "That is not a valid link." };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { kind: "invalid", error: "TikTok links must use https." };
  if (url.username || url.password || url.port) return { kind: "invalid", error: "That is not a plain TikTok link." };

  const host = url.hostname.toLowerCase();
  if (SHORT_HOSTS.has(host)) {
    return { kind: "short", url: `https://${host}${url.pathname}` };
  }
  if (!WEB_HOSTS.has(host)) {
    return { kind: "invalid", error: "Only TikTok links (tiktok.com or vm.tiktok.com) are accepted." };
  }

  const path = url.pathname;
  // `/t/{code}` is TikTok's own short redirect on the web host.
  if (/^\/t\/[A-Za-z0-9]+\/?$/.test(path)) return { kind: "short", url: `https://www.tiktok.com${path}` };

  const withHandle = /^\/@([A-Za-z0-9._]{2,24})\/video\/([0-9]{10,25})\/?$/.exec(path);
  if (withHandle) return { kind: "canonical", handle: withHandle[1], videoId: withHandle[2] };

  const bare = /^\/(?:video|v)\/([0-9]{10,25})(?:\.html)?\/?$/.exec(path);
  if (bare) return { kind: "canonical", handle: "", videoId: bare[1] };

  return { kind: "invalid", error: NOT_A_VIDEO };
}

export type TikTokVideoResolution =
  | { ok: true; videoId: string; handle: string; videoUrl: string }
  | { ok: false; error: string };

/**
 * Follows a TikTok share link (`vm.tiktok.com/…`) manually, one hop at a time,
 * and only ever to TikTok hosts over https. Returns the canonical video.
 */
export async function resolveTikTokShortLink(
  shortUrl: string,
  fetchImpl: typeof fetch = fetch,
  maxHops = MAX_REDIRECT_HOPS
): Promise<TikTokLinkParse> {
  let current = shortUrl;
  for (let hop = 0; hop <= maxHops; hop += 1) {
    let response: Response;
    try {
      response = await fetchImpl(current, {
        method: "GET",
        redirect: "manual",
        headers: { Accept: "text/html,*/*;q=0.5", "User-Agent": "AmbuaNestRealty-Marketplace/1.0" },
        signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
      });
    } catch {
      return { kind: "invalid", error: "Could not open that TikTok link. Check it and try again." };
    }
    await response.body?.cancel().catch(() => undefined);

    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      let next: string;
      try {
        next = new URL(location, current).toString();
      } catch {
        return { kind: "invalid", error: "TikTok returned an unexpected redirect." };
      }
      const parsed = parseTikTokVideoLink(next);
      if (parsed.kind === "canonical") return parsed;
      if (parsed.kind === "short") {
        current = parsed.url;
        continue;
      }
      return parsed;
    }
    return { kind: "invalid", error: "Could not find the video behind that TikTok link. Paste the full video link instead." };
  }
  return { kind: "invalid", error: "That TikTok link redirects too many times." };
}

/**
 * Full server-side resolution: parse, follow share links, and return the
 * canonical `{ videoId, handle, videoUrl }` that gets stored.
 */
/** Hosts allowed for strict https-only TikTok URLs (growth spec §0/§2). */
export const STRICT_TIKTOK_HOSTS = new Set([
  "tiktok.com",
  "www.tiktok.com",
  "m.tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com",
]);

export type StrictTikTokUrlResult = { ok: true; url: string } | { ok: false; error: string };

/**
 * Strict validator for user-supplied TikTok URLs stored/displayed as links:
 * https-only, exact allowlisted hosts, no credentials, no port, no
 * whitespace/backslash tricks, and the path must look like a TikTok video
 * or short share link. Rejects `javascript:`, `data:`, look-alike hosts
 * (`tiktok.com.evil.com`, `evil-tiktok.com`) and userinfo host spoofs
 * (`https://www.tiktok.com@evil.com/…`). Resolution to a canonical video
 * still goes through `resolveTikTokVideo` server-side.
 */
export function validateTikTokUrlStrict(raw: unknown): StrictTikTokUrlResult {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, error: "Paste a TikTok video link." };
  const value = raw.trim();
  if (value.length > MAX_LINK_LENGTH) return { ok: false, error: "That link is too long." };
  if (/[\s\\]/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) {
    return { ok: false, error: "That is not a valid TikTok link." };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: "That is not a valid TikTok link." };
  }
  if (url.protocol !== "https:") return { ok: false, error: "TikTok links must use https://." };
  if (url.username || url.password || url.port) return { ok: false, error: "That is not a plain TikTok link." };
  const host = url.hostname.toLowerCase();
  if (!STRICT_TIKTOK_HOSTS.has(host)) {
    return { ok: false, error: "Only TikTok links (tiktok.com or vm.tiktok.com) over https are accepted." };
  }
  const path = url.pathname;
  const isShortHost = SHORT_HOSTS.has(host);
  const looksLikeVideo =
    /^\/(?:@([A-Za-z0-9._]{2,24})\/)?(?:video|v)\/([0-9]{10,25})(?:\.html)?\/?$/.test(path) ||
    /^\/t\/[A-Za-z0-9]+\/?$/.test(path) ||
    (isShortHost && /^\/[A-Za-z0-9]+\/?$/.test(path));
  if (!looksLikeVideo) return { ok: false, error: NOT_A_VIDEO };
  return { ok: true, url: `https://${host}${path}` };
}

/** Boolean form of `validateTikTokUrlStrict` for quick guards. */
export function isStrictTikTokUrl(raw: unknown): boolean {
  return validateTikTokUrlStrict(raw).ok;
}

export async function resolveTikTokVideo(raw: unknown, fetchImpl: typeof fetch = fetch): Promise<TikTokVideoResolution> {
  const parsed = parseTikTokVideoLink(raw);
  const resolved = parsed.kind === "short" ? await resolveTikTokShortLink(parsed.url, fetchImpl) : parsed;
  if (resolved.kind !== "canonical") {
    return { ok: false, error: resolved.kind === "invalid" ? resolved.error : NOT_A_VIDEO };
  }
  return {
    ok: true,
    videoId: resolved.videoId,
    handle: resolved.handle,
    videoUrl: tiktokVideoUrl(resolved.videoId, resolved.handle),
  };
}
