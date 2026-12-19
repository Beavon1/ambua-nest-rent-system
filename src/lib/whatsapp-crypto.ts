/**
 * Encryption for per-agency WhatsApp credentials.
 *
 * Tokens are stored AES-256-GCM encrypted (`iv.tag.ciphertext`, base64url) so a
 * database dump, a backup file or the `/super-admin` console can never reveal
 * an agency's Meta access token. The key is derived from the deployment secret:
 *
 *   WHATSAPP_CONFIG_KEY  (preferred, 32+ random chars)
 *   SESSION_SECRET | AUTH_SECRET | ADMIN_ACCESS_CODE  (fallbacks)
 *
 * Rotating the key invalidates every stored token, which is why the resolution
 * helper reports `keyAvailable: false` instead of throwing: the agency simply
 * re-enters its token.
 */
import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const PREFIX = "v1";

function rawKeyMaterial(): string {
  return (
    process.env.WHATSAPP_CONFIG_KEY?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    process.env.AUTH_SECRET?.trim() ||
    process.env.ADMIN_ACCESS_CODE?.trim() ||
    ""
  );
}

/** True when a key is configured (production should always set one). */
export function encryptionKeyAvailable(): boolean {
  return rawKeyMaterial().length >= 8;
}

function derivedKey(): Buffer | null {
  const material = rawKeyMaterial();
  if (material.length < 8) return null;
  return crypto.createHash("sha256").update(`ambua-wa-config:${material}`).digest();
}

/** Encrypts a secret. Returns "" for blank input (column default). */
export function encryptSecret(plain: string | null | undefined): string {
  const value = (plain ?? "").trim();
  if (!value) return "";
  const key = derivedKey();
  if (!key) {
    throw new Error(
      "WhatsApp credential encryption key is not configured (set WHATSAPP_CONFIG_KEY)."
    );
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    PREFIX,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

/**
 * Decrypts a stored secret. Returns "" when the value is blank, malformed or was
 * encrypted with a rotated key — callers treat that as "not configured".
 */
export function decryptSecret(stored: string | null | undefined): string {
  const value = (stored ?? "").trim();
  if (!value) return "";
  const key = derivedKey();
  if (!key) return "";
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== PREFIX) return "";
  try {
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const ciphertext = Buffer.from(parts[3], "base64url");
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

/** `EAAB…9f2c` style preview — safe to render in the UI. */
export function maskSecret(plain: string | null | undefined): string {
  const value = (plain ?? "").trim();
  if (!value) return "";
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

/** True when a stored ciphertext exists (without decrypting it). */
export function hasStoredSecret(stored: string | null | undefined): boolean {
  return Boolean((stored ?? "").trim());
}
