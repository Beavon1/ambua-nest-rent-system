/**
 * WebAuthn Passkeys ("Fingerprint / Face Scan") server core.
 *
 * Design notes
 * ------------
 *   • Relying Party: `portal.ambuanestrealty.co.ke` in production, `localhost`
 *     in development. Origin is checked against the RP, never trusted from a
 *     client header.
 *   • Only platform authenticators are requested
 *     (`authenticatorAttachment: "platform"`) with
 *     `userVerification: "required"` — a fingerprint, Face Scan or equivalent
 *     device unlock is mandatory, never a bare presence tap.
 *   • Challenges are single-use and carried in a 5-minute HMAC-signed
 *     httpOnly cookie (`ambua_passkey_challenge`). The signature binds the
 *     challenge to its purpose (`register` | `login`), actor key and expiry;
 *     the cookie is cleared on verification so a captured value cannot be
 *     replayed. HMAC material comes from `WEBAUTHN_CHALLENGE_SECRET`, falling
 *     back to `WHATSAPP_OTP_HMAC_KEY` (see `security-env.ts`).
 *   • This module never logs a challenge, signature, credential id, public
 *     key or any PII. Session minting remains in the API routes using
 *     `createSession` / `withSessionCookie`, so passkey logins produce the
 *     exact same `ambua_session` + `ambua_refresh` cookies as password,
 *     access-code and WhatsApp OTP sign-in.
 */
import crypto from "crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { WebAuthnCredentialRow } from "@/db/schema";
import { getWebauthnChallengeSecret } from "./security-env";

export const PASSKEY_RP_ID_PRODUCTION = "portal.ambuanestrealty.co.ke";
export const PASSKEY_RP_ID_DEVELOPMENT = "localhost";
export const PASSKEY_RP_NAME = "Ambua Nest Realty";
export const PASSKEY_CHALLENGE_COOKIE = "ambua_passkey_challenge";
export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60 * 1000;

export type PasskeyPurpose = "register" | "login";
export type PasskeyScope = "admin" | "scout_only";

type Env = Record<string, string | undefined>;

function envOf(env?: Env): Env {
  return env ?? process.env;
}

/** Fixed RP ID per environment (production domain, localhost in dev). */
export function webauthnRpId(env?: Env): string {
  return envOf(env).NODE_ENV === "production"
    ? PASSKEY_RP_ID_PRODUCTION
    : PASSKEY_RP_ID_DEVELOPMENT;
}

/**
 * Expected WebAuthn origin. In production only the canonical HTTPS portal is
 * accepted; in development only loopback origins are accepted. The value is
 * derived from the request URL, never from an untrusted header.
 */
export function webauthnExpectedOrigin(
  requestOrigin: string,
  env?: Env
): string {
  if (envOf(env).NODE_ENV === "production") {
    return `https://${PASSKEY_RP_ID_PRODUCTION}`;
  }
  try {
    const url = new URL(requestOrigin);
    if (
      (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
      (url.protocol === "http:" || url.protocol === "https:")
    ) {
      return url.origin;
    }
  } catch {
    // Fall through to the local default.
  }
  return "http://localhost:3000";
}

/**
 * Stable, prefixed actor key for the session that owns a passkey.
 * Returns null for any identity that is not allowed to use passkeys, so an
 * unexpected session shape fails closed.
 */
export function passkeyActorKey(input: {
  role: string;
  userId?: string;
  agencyId?: string;
}): string | null {
  const agencyId = (input.agencyId ?? "").trim();
  const userId = (input.userId ?? "").trim();
  if (!agencyId) return null;
  if (input.role === "admin") {
    if (userId) return `staff:${userId}`;
    return `agency:${agencyId}`;
  }
  if (input.role === "scout_only" && userId) return `scout:${userId}`;
  return null;
}

/**
 * Actor key bound into a login challenge cookie: the requested scope when a
 * sign-in surface is role-specific (e.g. `/scout/login`), or `"discoverable"`
 * for a discoverable passkey prompt. Verification checks this against the
 * stored credential's `session_scope`, so an admin challenge cannot be used to
 * authenticate a scout credential (or vice versa).
 */
export function passkeyLoginChallengeActorKey(scope?: PasskeyScope): string {
  return scope ?? "discoverable";
}

/** Strict scope matching the actor key. */
export function passkeyScopeForRole(role: string): PasskeyScope | null {
  if (role === "admin") return "admin";
  if (role === "scout_only") return "scout_only";
  return null;
}

/** 32-byte stable user handle (no PII, derived from the actor key). */
export function passkeyUserHandle(actorKey: string): Uint8Array<ArrayBuffer> {
  const digest = crypto.createHash("sha256").update(`ambua-passkey-user:${actorKey}`).digest();
  const out = new Uint8Array(new ArrayBuffer(digest.byteLength));
  out.set(digest);
  return out;
}

/** Non-PII `user.name` sent to the authenticator. */
export function passkeyUserName(actorKey: string): string {
  const scope = actorKey.split(":")[0] || "actor";
  const digest = crypto.createHash("sha256").update(actorKey).digest("hex").slice(0, 12);
  return `ambua-${scope}-${digest}`;
}

function challengeHmacKey(secret: string): Buffer {
  return crypto
    .createHash("sha256")
    .update(`ambua-passkey-challenge-hmac-v1:${secret}`)
    .digest();
}

interface ChallengePayload {
  c: string; // challenge
  p: PasskeyPurpose;
  a: string; // actor key
  e: number; // expiry (epoch ms)
}

/**
 * Signs a short-lived, single-use challenge cookie. The HMAC binds the
 * challenge to its purpose, actor and expiry so a register cookie cannot be
 * used to log in, and one actor's cookie cannot be used for another.
 */
export function signPasskeyChallenge(input: {
  challenge: string;
  purpose: PasskeyPurpose;
  actorKey: string;
  now?: number;
  ttlMs?: number;
  env?: Env;
}): string | null {
  const secret = getWebauthnChallengeSecret(input.env);
  if (!secret || !input.challenge || !input.actorKey) return null;
  const now = input.now ?? Date.now();
  const payload: ChallengePayload = {
    c: input.challenge,
    p: input.purpose,
    a: input.actorKey,
    e: now + (input.ttlMs ?? PASSKEY_CHALLENGE_TTL_MS),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = crypto
    .createHmac("sha256", challengeHmacKey(secret))
    .update(`ambua-passkey-challenge-v1.${encoded}`)
    .digest("base64url");
  return `${encoded}.${signature}`;
}

/** Verifies and decodes a signed challenge cookie; null on any mismatch. */
export function verifyPasskeyChallenge(
  cookie: string | null | undefined,
  input: {
    purpose: PasskeyPurpose;
    actorKey: string;
    now?: number;
    env?: Env;
  }
): string | null {
  const secret = getWebauthnChallengeSecret(input.env);
  const value = (cookie ?? "").trim();
  if (!secret || !value) return null;
  const parts = value.split(".");
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  const expected = crypto
    .createHmac("sha256", challengeHmacKey(secret))
    .update(`ambua-passkey-challenge-v1.${encoded}`)
    .digest("base64url");
  const a = Buffer.from(signature, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as ChallengePayload;
    if (payload.p !== input.purpose || payload.a !== input.actorKey) return null;
    if (typeof payload.e !== "number" || payload.e <= (input.now ?? Date.now())) return null;
    if (typeof payload.c !== "string" || !payload.c) return null;
    return payload.c;
  } catch {
    return null;
  }
}

function cookieHeader(name: string, value: string, maxAgeSeconds: number, production: boolean): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
    production ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/** Attaches the signed challenge cookie to an options response. */
export function withPasskeyChallengeCookie(
  response: Response,
  token: string,
  env?: Env
): Response {
  const production = envOf(env).NODE_ENV === "production";
  response.headers.append(
    "Set-Cookie",
    cookieHeader(
      PASSKEY_CHALLENGE_COOKIE,
      token,
      Math.floor(PASSKEY_CHALLENGE_TTL_MS / 1000),
      production
    )
  );
  return response;
}

/** Clears the challenge cookie (called on every verify attempt, single use). */
export function clearPasskeyChallengeCookie(response: Response, env?: Env): Response {
  const production = envOf(env).NODE_ENV === "production";
  response.headers.append("Set-Cookie", cookieHeader(PASSKEY_CHALLENGE_COOKIE, "", 0, production));
  return response;
}

/** Strips control characters and enforces a short, safe device label. */
export function sanitizePasskeyDeviceName(raw: unknown): string {
  const clean = (typeof raw === "string" ? raw : "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return clean || "This device";
}

/** Converts a stored credential row to SimpleWebAuthn's authenticator shape. */
export function toWebAuthnCredential(row: WebAuthnCredentialRow) {
  return {
    id: row.credentialId,
    publicKey: new Uint8Array(Buffer.from(row.publicKey, "base64url")),
    counter: row.counter,
    transports: Array.isArray(row.transports) ? row.transports : [],
  };
}

export async function buildRegistrationOptions(input: {
  actorKey: string;
  rpID: string;
  existing: WebAuthnCredentialRow[];
}) {
  return generateRegistrationOptions({
    rpName: PASSKEY_RP_NAME,
    rpID: input.rpID,
    userID: passkeyUserHandle(input.actorKey),
    userName: passkeyUserName(input.actorKey),
    userDisplayName: PASSKEY_RP_NAME,
    attestationType: "none",
    authenticatorSelection: {
      authenticatorAttachment: "platform",
      residentKey: "preferred",
      userVerification: "required",
    },
    excludeCredentials: input.existing.map((row) => ({
      id: row.credentialId,
      transports: row.transports,
    })),
  });
}

export async function buildAuthenticationOptions(input: {
  rpID: string;
  credentials: WebAuthnCredentialRow[];
  /** When omitted, discoverable (resident) credentials are used. */
  discoverable?: boolean;
}) {
  return generateAuthenticationOptions({
    rpID: input.rpID,
    userVerification: "required",
    ...(input.discoverable || !input.credentials.length
      ? {}
      : {
          allowCredentials: input.credentials.map((row) => ({
            id: row.credentialId,
            transports: row.transports,
          })),
        }),
  });
}

export async function checkRegistrationResponse(input: {
  response: RegistrationResponseJSON;
  challenge: string;
  origin: string;
  rpID: string;
}) {
  return verifyRegistrationResponse({
    response: input.response,
    expectedChallenge: input.challenge,
    expectedOrigin: input.origin,
    expectedRPID: input.rpID,
    requireUserVerification: true,
  });
}

export async function checkAuthenticationResponse(input: {
  response: AuthenticationResponseJSON;
  challenge: string;
  origin: string;
  rpID: string;
  credential: WebAuthnCredentialRow;
}) {
  return verifyAuthenticationResponse({
    response: input.response,
    expectedChallenge: input.challenge,
    expectedOrigin: input.origin,
    expectedRPID: input.rpID,
    credential: toWebAuthnCredential(input.credential),
    requireUserVerification: true,
  });
}
