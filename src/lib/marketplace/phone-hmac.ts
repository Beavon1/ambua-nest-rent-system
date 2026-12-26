/**
 * Strict HMAC-SHA256 phone hashing for marketplace contact data.
 *
 * Raw client/landlord phone numbers must never be used as lookup keys in
 * public or scout-facing payloads. Instead we store and compare a keyed
 * HMAC-SHA256 digest (`phone_hmac`) computed over the canonical Kenyan number
 * (`254XXXXXXXXX`). The digest uses the exact same domain separator
 * (`phone:v1:`) and secret resolution order as the client-blacklist hashes in
 * `trust-server.ts`, so a house-request HMAC and a blacklist `phone_hash` for
 * the same number are directly comparable — pitches can be hard-blocked by an
 * ACTIVE blacklist flag without ever exposing the raw number.
 *
 * The secret is server-side only: `PHONE_HMAC_SECRET`, falling back to the
 * deployment auth secrets (`AUTH_SECRET`, then `SESSION_SECRET`). In
 * production an unset secret falls back to a labelled dev key and warns once
 * (mirroring `trust-server.ts`) so a misconfigured deploy degrades to the
 * pre-existing behaviour instead of taking the request board down; set
 * `PHONE_HMAC_SECRET` on Render for strict keying. Rotating the secret resets
 * dedupe/blacklist matching history, which is an acceptable failure mode.
 *
 * Comparisons use `crypto.timingSafeEqual` (constant-time) so digest checks
 * never leak prefix information through timing.
 */
import crypto from "crypto";
import { normalizeKenyanPhone } from "@/lib/phone";

const DOMAIN = "phone:v1:";
const DEV_FALLBACK_KEY = "ambua-nest-unkeyed-phone-hash";

let warnedUnkeyed = false;

/** Server-side HMAC secret. Never imported by client components. */
export function phoneHmacSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret =
    (env.PHONE_HMAC_SECRET ?? "").trim() ||
    (env.AUTH_SECRET ?? "").trim() ||
    (env.SESSION_SECRET ?? "").trim();
  if (secret) return secret;
  if (env.NODE_ENV === "production" && !warnedUnkeyed) {
    warnedUnkeyed = true;
    console.warn(
      "[phone-hmac] PHONE_HMAC_SECRET/AUTH_SECRET/SESSION_SECRET is unset; phone HMACs are unkeyed. Set PHONE_HMAC_SECRET."
    );
  }
  return DEV_FALLBACK_KEY;
}

/**
 * Keyed HMAC-SHA256 hex digest of a phone number in any Kenyan notation.
 * Returns "" when the number cannot be normalised. Pass `secret` explicitly
 * in tests; production callers use `serverPhoneHmac`.
 */
export function hmacPhone(rawPhone: string, secret: string): string {
  const canonical = normalizeKenyanPhone((rawPhone ?? "").trim());
  if (!canonical || !secret) return "";
  return crypto.createHmac("sha256", secret).update(`${DOMAIN}${canonical}`).digest("hex");
}

/** Server wrapper: resolves the deployment secret, then hashes. */
export function serverPhoneHmac(rawPhone: string): string {
  if (!normalizeKenyanPhone((rawPhone ?? "").trim())) return "";
  return hmacPhone(rawPhone, phoneHmacSecret());
}

/** Constant-time equality for two hex digests (length is not secret). */
export function phoneHmacEquals(left: string, right: string): boolean {
  const a = Buffer.from(left ?? "", "utf8");
  const b = Buffer.from(right ?? "", "utf8");
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * True when `rawPhone` hashes (under `secret`, or the server secret when
 * omitted) to `expectedHex`. Comparison is constant-time.
 */
export function verifyPhoneHmac(rawPhone: string, expectedHex: string, secret?: string): boolean {
  if (!expectedHex) return false;
  const actual = secret !== undefined ? hmacPhone(rawPhone, secret) : serverPhoneHmac(rawPhone);
  return phoneHmacEquals(actual, expectedHex);
}

/** Short, non-reversible admin reference for a digest (never the raw phone). */
export function phoneHmacRef(hex: string): string {
  return (hex ?? "").slice(0, 10);
}
