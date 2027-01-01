/**
 * AES-256-GCM for the per-agency WhatsApp channel access tokens.
 *
 * THE RULE THIS FILE ENCODES
 *
 *   Stored Meta access tokens are encrypted with `WHATSAPP_TOKEN_ENC_KEY`
 *   ONLY. That key is never derived from — and never allowed to equal — the
 *   webhook signing secret (`META_APP_SECRET` / `WHATSAPP_APP_SECRET`), the
 *   OTP HMAC key (`WHATSAPP_OTP_HMAC_KEY`) or the public site's
 *   `ASSISTANT_OTP_SECRET`. Three secrets, three jobs:
 *
 *     • a leaked webhook secret must not decrypt every agency's Meta token;
 *     • an OTP HMAC oracle must not become a token-decryption oracle;
 *     • rotating one must never silently invalidate the other.
 *
 *   If the key is missing, too short, or matches one of those other secrets,
 *   this module FAILS CLOSED: `tokenEncryptionAvailable()` is false, nothing is
 *   encrypted, and nothing decrypts. A channel row with an unreadable token
 *   behaves exactly like an unconfigured channel — messages queue as wa.me
 *   links instead of borrowing another workspace's credentials.
 *
 * Key versions
 *
 *   Ciphertext is `v1.<keyVersion>.<iv>.<tag>.<ciphertext>` (base64url). The
 *   version is part of the envelope AND part of the derivation, so a rotation
 *   that bumps `WHATSAPP_TOKEN_ENC_KEY_VERSION` re-wraps rows without any
 *   ambiguity about which key produced a stored value.
 *
 * Nothing here touches the database, the network or the request. It is safe to
 * import from a route, a server library and `tsx --test`.
 */
import crypto from "crypto";

export const TOKEN_KEY_ENV = "WHATSAPP_TOKEN_ENC_KEY";
export const TOKEN_VERSION_ENV = "WHATSAPP_TOKEN_ENC_KEY_VERSION";
export const TOKEN_ENVELOPE_PREFIX = "v1";
export const MIN_TOKEN_KEY_LENGTH = 32;

/**
 * Secrets that must never double as the token key. Compared by value, so a
 * deployment that pasted the app secret into both variables is caught instead
 * of quietly weakening both.
 */
export const FORBIDDEN_TOKEN_KEY_ENVS = [
  "META_APP_SECRET",
  "WHATSAPP_APP_SECRET",
  "WHATSAPP_OTP_HMAC_KEY",
  "ASSISTANT_OTP_SECRET",
  "WHATSAPP_CONFIG_KEY",
] as const;

type Env = Record<string, string | undefined>;

function envOf(env?: Env): Env {
  return env ?? process.env;
}

/** The configured key version (1 when unset/junk). */
export function tokenKeyVersion(env?: Env): number {
  const raw = (envOf(env)[TOKEN_VERSION_ENV] ?? "").trim();
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

export interface TokenKeyStatus {
  /** TRUE only when a usable, dedicated key exists. */
  available: boolean;
  keyVersion: number;
  /** Log-safe explanation; never contains key material. */
  reason: string;
}

/**
 * Whether token encryption can run right now.
 *
 * `reason` is safe to log: it names the variable, never the value.
 */
export function tokenKeyStatus(env?: Env): TokenKeyStatus {
  const map = envOf(env);
  const material = (map[TOKEN_KEY_ENV] ?? "").trim();
  const keyVersion = tokenKeyVersion(map);

  if (!material) {
    return {
      available: false,
      keyVersion,
      reason: `${TOKEN_KEY_ENV} is not configured; per-agency WhatsApp tokens cannot be stored or read.`,
    };
  }
  if (material.length < MIN_TOKEN_KEY_LENGTH) {
    return {
      available: false,
      keyVersion,
      reason: `${TOKEN_KEY_ENV} is shorter than ${MIN_TOKEN_KEY_LENGTH} characters.`,
    };
  }
  for (const name of FORBIDDEN_TOKEN_KEY_ENVS) {
    const other = (map[name] ?? "").trim();
    if (other && other === material) {
      return {
        available: false,
        keyVersion,
        reason: `${TOKEN_KEY_ENV} must not reuse ${name}; use a dedicated secret.`,
      };
    }
  }
  return { available: true, keyVersion, reason: "" };
}

/** TRUE when a dedicated, non-reused token key is configured. */
export function tokenEncryptionAvailable(env?: Env): boolean {
  return tokenKeyStatus(env).available;
}

function deriveKey(material: string, keyVersion: number): Buffer {
  return crypto
    .createHash("sha256")
    .update(`ambua-wa-channel-token:v1:${keyVersion}:${material}`)
    .digest();
}

function rawKey(env?: Env): string {
  return (envOf(env)[TOKEN_KEY_ENV] ?? "").trim();
}

/**
 * Encrypts a channel access token.
 *
 * Throws when the key is not usable: silently storing plaintext (or a token
 * encrypted with a borrowed secret) is worse than refusing the write, and the
 * Settings UI reports `keyAvailable: false` so an operator can fix it.
 */
export function encryptChannelToken(
  plain: string | null | undefined,
  options: { keyVersion?: number; env?: Env } = {}
): string {
  const value = (plain ?? "").trim();
  if (!value) return "";
  const status = tokenKeyStatus(options.env);
  if (!status.available) throw new Error(`[whatsapp-token] ${status.reason}`);
  const keyVersion = options.keyVersion ?? status.keyVersion;
  const key = deriveKey(rawKey(options.env), keyVersion);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    TOKEN_ENVELOPE_PREFIX,
    String(keyVersion),
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export interface DecryptedChannelToken {
  token: string;
  keyVersion: number;
}

/**
 * Decrypts a stored channel token.
 *
 * Returns `null` — never throws, never logs the value — when the envelope is
 * malformed, the key was rotated, or GCM authentication fails. Callers treat
 * that as "channel not usable", which is the safe direction.
 */
export function decryptChannelTokenResult(
  stored: string | null | undefined,
  options: { env?: Env } = {}
): DecryptedChannelToken | null {
  const value = (stored ?? "").trim();
  if (!value) return null;
  if (!tokenEncryptionAvailable(options.env)) return null;
  const parts = value.split(".");
  if (parts.length !== 5 || parts[0] !== TOKEN_ENVELOPE_PREFIX) return null;
  const keyVersion = Number.parseInt(parts[1] ?? "", 10);
  if (!Number.isFinite(keyVersion) || keyVersion <= 0) return null;
  try {
    const iv = Buffer.from(parts[2], "base64url");
    const tag = Buffer.from(parts[3], "base64url");
    const ciphertext = Buffer.from(parts[4], "base64url");
    const key = deriveKey(rawKey(options.env), keyVersion);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const token = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
    return token ? { token, keyVersion } : null;
  } catch {
    return null;
  }
}

/** Decrypted token, or "" when it cannot be read. */
export function decryptChannelToken(
  stored: string | null | undefined,
  options: { env?: Env } = {}
): string {
  return decryptChannelTokenResult(stored, options)?.token ?? "";
}

/**
 * Why a stored ciphertext could not be used. Log-safe: every value is a
 * category, never key material or the token.
 *
 *  - `legacy_envelope`  → the row holds a 4-part `v1.iv.tag.ct` value, i.e. it
 *    was written by the legacy `whatsapp-crypto` module (wrong key, wrong
 *    column). Re-saving the token through the channel UI fixes it.
 *  - `auth_failed`     → it IS our 5-part envelope but the current
 *    `WHATSAPP_TOKEN_ENC_KEY` cannot open it (key rotated without bumping
 *    `WHATSAPP_TOKEN_ENC_KEY_VERSION`, or the row came from another deploy).
 *  - `key_unavailable` → no usable token key is configured at all.
 */
export type StoredTokenIssue =
  | ""
  | "empty"
  | "key_unavailable"
  | "legacy_envelope"
  | "malformed_envelope"
  | "bad_key_version"
  | "auth_failed"
  | "empty_plaintext";

export interface StoredTokenDiagnosis {
  issue: StoredTokenIssue;
  keyVersion: number;
  readable: boolean;
}

/**
 * Classifies a stored channel ciphertext. Pure and side-effect free, so the
 * resolver can log exactly why a channel with a token was skipped instead of
 * silently borrowing the legacy connection's credentials.
 */
export function diagnoseChannelToken(
  stored: string | null | undefined,
  options: { env?: Env } = {}
): StoredTokenDiagnosis {
  const value = (stored ?? "").trim();
  if (!value) return { issue: "empty", keyVersion: 0, readable: false };
  if (!tokenEncryptionAvailable(options.env)) {
    return { issue: "key_unavailable", keyVersion: tokenKeyVersion(options.env), readable: false };
  }
  const parts = value.split(".");
  // 4-part envelope = the legacy module's format, not ours.
  if (parts.length === 4 && parts[0] === TOKEN_ENVELOPE_PREFIX) {
    return { issue: "legacy_envelope", keyVersion: 0, readable: false };
  }
  if (parts.length !== 5 || parts[0] !== TOKEN_ENVELOPE_PREFIX) {
    return { issue: "malformed_envelope", keyVersion: 0, readable: false };
  }
  const keyVersion = Number.parseInt(parts[1] ?? "", 10);
  if (!Number.isFinite(keyVersion) || keyVersion <= 0) {
    return { issue: "bad_key_version", keyVersion: 0, readable: false };
  }
  const result = decryptChannelTokenResult(value, options);
  if (!result || !result.token) {
    return { issue: result ? "empty_plaintext" : "auth_failed", keyVersion, readable: false };
  }
  return { issue: "", keyVersion: result.keyVersion, readable: true };
}

/** `EAAB…9f2c` style preview that is safe to render in the admin UI. */
export function maskChannelToken(plain: string | null | undefined): string {
  const value = (plain ?? "").trim();
  if (!value) return "";
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

/** TRUE when a ciphertext is stored (without decrypting it). */
export function hasChannelToken(stored: string | null | undefined): boolean {
  return Boolean((stored ?? "").trim());
}
