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

/**
 * Shape checks used to answer "is this value actually a Meta access token?".
 *
 * Meta answers a malformed credential with `401 / code 190 / Cannot parse
 * access token`, which is unhelpful when the value came out of a column that
 * may hold a double-encrypted envelope, a JWT from a login flow, or a token
 * an operator pasted truncated. These shapes let the sync path log WHICH one
 * it is without ever logging the value.
 */
const BASE64URL_RUN = /^[A-Za-z0-9_-]+$/;
/** `header.payload.signature` — a login/id token, never a Graph access token. */
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
/** This module's own envelope: `v1.<keyVersion>.<iv>.<tag>.<ciphertext>`. */
const CHANNEL_ENVELOPE_SHAPE =
  /^v1\.\d+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
/** The legacy module's envelope: `v1.<iv>.<tag>.<ciphertext>`. */
const LEGACY_ENVELOPE_SHAPE =
  /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * `meta` is the only healthy value. Everything else is a diagnosis an operator
 * can act on; `short` is the truncation case.
 */
export type AccessTokenShape =
  | "meta"
  | "empty"
  | "jwt"
  | "channel_envelope"
  | "legacy_envelope"
  | "short"
  | "unparseable";

export interface AccessTokenAudit {
  shape: AccessTokenShape;
  length: number;
  /** Same value as `accessTokenFingerprint`, repeated so a log line is self-contained. */
  fingerprint: string;
  /** Log-safe sentence; `""` when the value looks like a real Meta token. */
  warning: string;
}

/**
 * Classifies a credential without ever returning it. `source` is a short
 * label ("sync", "channel", "legacy") used only inside `warning`.
 */
export function auditAccessToken(
  value: string | null | undefined,
  source = "token"
): AccessTokenAudit {
  const token = normalizeAccessToken(value);
  const fingerprint = accessTokenFingerprint(token);
  if (!token) {
    return { shape: "empty", length: 0, fingerprint, warning: `${source}: token is empty.` };
  }
  if (JWT_SHAPE.test(token)) {
    return {
      shape: "jwt",
      length: token.length,
      fingerprint,
      warning: `${source}: value is a JWT/login token, not a Graph access token.`,
    };
  }
  if (CHANNEL_ENVELOPE_SHAPE.test(token)) {
    return {
      shape: "channel_envelope",
      length: token.length,
      fingerprint,
      warning:
        `${source}: double-encrypted — the stored plaintext is itself a ` +
        `v1.<keyVersion>.<iv>.<tag>.<ciphertext> envelope; it was encrypted twice.`,
    };
  }
  if (LEGACY_ENVELOPE_SHAPE.test(token)) {
    return {
      shape: "legacy_envelope",
      length: token.length,
      fingerprint,
      warning:
        `${source}: value is a legacy v1.<iv>.<tag>.<ciphertext> envelope, not a token.`,
    };
  }
  if (token.length < 20) {
    return {
      shape: "short",
      length: token.length,
      fingerprint,
      warning: `${source}: suspiciously short (${token.length} chars) — truncated?`,
    };
  }
  if (!BASE64URL_RUN.test(token)) {
    return {
      shape: "unparseable",
      length: token.length,
      fingerprint,
      warning: `${source}: contains characters Meta cannot parse.`,
    };
  }
  if (!/^EA/.test(token)) {
    return {
      shape: "unparseable",
      length: token.length,
      fingerprint,
      warning: `${source}: does not start with EA… like a Meta access token.`,
    };
  }
  return { shape: "meta", length: token.length, fingerprint, warning: "" };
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
