/**
 * Production environment guards for Ambua Nest Realty.
 *
 * Two secrets decide whether the security-sensitive endpoints are allowed to
 * run at all:
 *
 *   1. Passkey challenge HMAC — `WEBAUTHN_CHALLENGE_SECRET` (preferred), or
 *      `WHATSAPP_OTP_HMAC_KEY` as a deployment fallback when the dedicated
 *      variable has not been added yet. A dedicated secret is preferred so a
 *      rotation of the WhatsApp OTP key does not invalidate in-flight passkey
 *      challenges and a compromise of one domain cannot forge the other's
 *      signed cookies.
 *   2. WhatsApp subscription handshake — `WHATSAPP_VERIFY_TOKEN` or one of the
 *      accepted aliases in `whatsapp-verify.ts`. When none is set in production
 *      the verification route answers 503 (never a guessable fallback).
 *
 * Nothing here logs, returns or stores secret values — only variable names and
 * booleans. Call `assertProductionSecurityEnv()` once at startup/health time
 * for a single, log-safe diagnostic.
 */
import { whatsappOtpKeyStatus, WHATSAPP_OTP_KEY_ENV } from "./whatsapp-otp";
import { configuredVerifyTokens } from "./whatsapp-verify";

export const WEBAUTHN_CHALLENGE_SECRET_ENV = "WEBAUTHN_CHALLENGE_SECRET";
export const MIN_CHALLENGE_SECRET_LENGTH = 32;

export type ChallengeSecretSource =
  | "webauthn_challenge_secret"
  | "whatsapp_otp_hmac_key"
  | "none";

type Env = Record<string, string | undefined>;

function envOf(env?: Env): Env {
  return env ?? process.env;
}

/** Secrets the passkey challenge key must never reuse. */
const FORBIDDEN_CHALLENGE_KEY_ENVS = [
  "WHATSAPP_TOKEN_ENC_KEY",
  "META_APP_SECRET",
  "WHATSAPP_APP_SECRET",
  "WHATSAPP_CONFIG_KEY",
  "ASSISTANT_OTP_SECRET",
] as const;

/**
 * Returns the HMAC material for 5-minute single-use WebAuthn challenge cookies,
 * or null when the deployment is not configured (callers fail closed with 503).
 * Prefers the dedicated `WEBAUTHN_CHALLENGE_SECRET`.
 */
export function getWebauthnChallengeSecret(env?: Env): string | null {
  const map = envOf(env);
  const dedicated = (map[WEBAUTHN_CHALLENGE_SECRET_ENV] ?? "").trim();
  if (dedicated.length >= MIN_CHALLENGE_SECRET_LENGTH) {
    for (const name of FORBIDDEN_CHALLENGE_KEY_ENVS) {
      if ((map[name] ?? "").trim() === dedicated) return null;
    }
    return dedicated;
  }
  // Fallback for existing deployments that already have the OTP key set.
  const otp = (map[WHATSAPP_OTP_KEY_ENV] ?? "").trim();
  if (otp.length >= MIN_CHALLENGE_SECRET_LENGTH && whatsappOtpKeyStatus(map).available) {
    return otp;
  }
  return null;
}

/** Which variable supplied the challenge key (never the value). */
export function webauthnChallengeSecretSource(env?: Env): ChallengeSecretSource {
  const map = envOf(env);
  const dedicated = (map[WEBAUTHN_CHALLENGE_SECRET_ENV] ?? "").trim();
  if (dedicated.length >= MIN_CHALLENGE_SECRET_LENGTH && getWebauthnChallengeSecret(map)) {
    return "webauthn_challenge_secret";
  }
  if ((map[WHATSAPP_OTP_KEY_ENV] ?? "").trim().length >= MIN_CHALLENGE_SECRET_LENGTH &&
      getWebauthnChallengeSecret(map)) {
    return "whatsapp_otp_hmac_key";
  }
  return "none";
}

export interface ProductionSecurityEnvStatus {
  production: boolean;
  ready: boolean;
  challengeSecretSource: ChallengeSecretSource;
  challengeSecretReady: boolean;
  whatsappVerifyTokenReady: boolean;
  /** Names of missing variables only — safe for logs and /api/health. */
  missing: string[];
}

/** Evaluates production readiness without revealing any secret value. */
export function productionSecurityEnvStatus(
  env?: Env,
  nodeEnv: string = envOf(env).NODE_ENV ?? ""
): ProductionSecurityEnvStatus {
  const map = envOf(env);
  const production = nodeEnv === "production";
  const source = webauthnChallengeSecretSource(map);
  const verifyReady = configuredVerifyTokens(map as NodeJS.ProcessEnv).length > 0 || production === false;
  const missing: string[] = [];
  if (source === "none") {
    missing.push(`${WEBAUTHN_CHALLENGE_SECRET_ENV} (or ${WHATSAPP_OTP_KEY_ENV})`);
  }
  if (production && !configuredVerifyTokens(map as NodeJS.ProcessEnv).length) {
    missing.push("WHATSAPP_VERIFY_TOKEN");
  }
  return {
    production,
    ready: !missing.length,
    challengeSecretSource: source,
    challengeSecretReady: source !== "none",
    whatsappVerifyTokenReady: verifyReady,
    missing,
  };
}

const globalForSecurityEnv = globalThis as typeof globalThis & {
  __ambuaSecurityEnvWarned?: boolean;
};

/**
 * Emits one log-safe startup diagnostic in production when required secrets are
 * absent. Passkey routes and webhook verification fail closed independently;
 * this only makes the misconfiguration visible in Render logs and /api/health.
 */
export function assertProductionSecurityEnv(
  env?: Env,
  nodeEnv: string = envOf(env).NODE_ENV ?? ""
): ProductionSecurityEnvStatus {
  const status = productionSecurityEnvStatus(env, nodeEnv);
  if (status.production && !status.ready && !globalForSecurityEnv.__ambuaSecurityEnvWarned) {
    globalForSecurityEnv.__ambuaSecurityEnvWarned = true;
    console.error(
      "[Security Env] Missing required production configuration:",
      status.missing.join(", "),
      "— passkey and/or webhook verification endpoints will answer 503."
    );
  }
  return status;
}
