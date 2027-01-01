/**
 * Shared normalisation for Meta Graph credentials.
 *
 * A Meta access token is an opaque ASCII string with no whitespace. Dashboard
 * and chat copy-paste routinely adds a `Bearer ` prefix (the header form),
 * wrapping quotes, a trailing newline or non-breaking spaces. Sent as-is, those
 * produce `Authorization: Bearer Bearer EAA…` and Meta answers
 * "Invalid OAuth access token - Cannot parse access token".
 *
 * Both the save path (encrypt) and every read path (decrypt → Graph call) run
 * through `normalizeAccessToken`, so a value saved before this fix and one saved
 * after it behave identically. It only removes formatting noise; it never
 * changes the token's characters.
 */
import crypto from "crypto";

const INVISIBLE_SPACE = /[\u00a0\u1680\u2000-\u200d\u2028\u2029\u202f\u205f\u3000\ufeff]/g;
const WRAPPING_QUOTES = /^[\"'`\u2018\u2019\u201c\u201d\u00ab\u00bb]+|[\"'`\u2018\u2019\u201c\u201d\u00ab\u00bb]+$/g;
const BEARER_PREFIX = /^bearer\s+/i;
const ALL_WHITESPACE = /\s+/g;

export function normalizeAccessToken(value: string | null | undefined): string {
  if (!value) return "";
  let token = value.normalize("NFKC").replace(INVISIBLE_SPACE, "").trim();
  // Peel quotes and a `Bearer ` prefix in any order, since a paste can contain
  // either one first, e.g. `"Bearer EAAB…"` or `Bearer "EAAB…"`.
  for (let i = 0; i < 4; i += 1) {
    const before = token;
    token = token.replace(WRAPPING_QUOTES, "").trim().replace(BEARER_PREFIX, "");
    if (token === before) break;
  }
  // Access tokens never contain whitespace, so any embedded newline/space is
  // a copy-paste artefact.
  return token.replace(ALL_WHITESPACE, "");
}

/** Log-safe identity of a token: length + truncated SHA-256, never the token. */
export function accessTokenFingerprint(value: string | null | undefined): string {
  const token = normalizeAccessToken(value);
  if (!token) return "none";
  const digest = crypto.createHash("sha256").update(token).digest("hex").slice(0, 12);
  return `len=${token.length} sha256=${digest}`;
}

const GRAPH_VERSION = /^v\d+\.\d+$/;

/**
 * Graph API version as used in the URL path (`v21.0`). Accepts `21.0`,
 * ` v21.0 `, `https://graph.facebook.com/v21.0/` and similar; anything that
 * still does not look like a version falls back to the platform default
 * instead of being interpolated into a request URL.
 */
export function normalizeGraphApiVersion(value: string | null | undefined, fallback: string): string {
  let version = (value ?? "").trim();
  version = version.replace(/^https?:\/\/graph\.facebook\.com\//i, "").replace(/^\/+|\/+$/g, "");
  if (/^\d+\.\d+$/.test(version)) version = `v${version}`;
  return GRAPH_VERSION.test(version) ? version : fallback;
}
