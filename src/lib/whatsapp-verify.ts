/**
 * Meta WhatsApp `hub.*` subscription handshake — ONE implementation shared by
 * every WhatsApp callback route.
 *
 * Why this module exists
 * ----------------------
 * The handshake used to be re-implemented per entry point, and each copy read a
 * slightly different environment variable and compared the token with plain
 * `===`. A token that Render stores with a trailing newline, wrapping quotes or
 * a non-breaking space then compared unequal and Meta got a 403 even though the
 * dashboard "looked" right. The two routes also disagreed about which variable
 * names count (`/api/whatsapp/webhook` only honoured
 * `WHATSAPP_VERIFY_TOKEN`, while `/api/webhooks/whatsapp` also honoured
 * `WHATSAPP_WEBHOOK_VERIFY_TOKEN`).
 *
 * Every side of the comparison is therefore normalised here (Unicode NFKC,
 * invisible/hostile whitespace collapsed, wrapping quotes stripped, trimmed),
 * the configured token is read from every accepted variable name, and the
 * comparison is timing-safe.
 *
 * Nothing privileged is ever logged: `fingerprint()` prints the length and a
 * truncated SHA-256 of the token, which is enough to prove "the value the
 * deployment holds is not the value Meta sent" without leaking either.
 */
import crypto from "crypto";

/**
 * Accepted variable names for the shared verify token, in priority order.
 * Render currently sets `WHATSAPP_VERIFY_TOKEN`; the aliases keep an older
 * deployment (or a reused `render.yaml`) working instead of silently 403-ing.
 */
export const WHATSAPP_VERIFY_TOKEN_ENV_KEYS = [
  "WHATSAPP_VERIFY_TOKEN",
  "WHATSAPP_WEBHOOK_VERIFY_TOKEN",
  "META_WHATSAPP_VERIFY_TOKEN",
  "WHATSAPP_HUB_VERIFY_TOKEN",
] as const;

/**
 * Characters that look like nothing but break an equality check: NBSP and the
 * other Unicode spaces, zero-width joiner/non-joiner, BOM, and the round
 * quotation marks a copy-paste from Word or WhatsApp introduces.
 */
const INVISIBLE_SPACE = /[\u00a0\u1680\u2000-\u200d\u2028\u2029\u202f\u205f\u3000\ufeff]/g;
const WRAPPING_QUOTES = /^["'`\u2018\u2019\u201c\u201d\u00ab\u00bb]+|["'`\u2018\u2019\u201c\u201d\u00ab\u00bb]+$/g;

/**
 * Normalises one side of the handshake so configuration formatting can never
 * decide whether Meta's subscription succeeds.
 *
 * Deliberately conservative: case is preserved and interior characters are
 * never reordered, so this can only remove noise a human did not intend to
 * type — it cannot turn a wrong token into a right one.
 */
export function normalizeVerifyToken(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .normalize("NFKC")
    .replace(INVISIBLE_SPACE, "")
    // Trim first: a dashboard paste often ends in `"…"\r\n`, and the closing
    // quote is only at the end of the string once the newline is gone.
    .trim()
    .replace(WRAPPING_QUOTES, "")
    .trim();
}

/** Log-safe identity of a token: length + truncated SHA-256, never the token. */
export function verifyTokenFingerprint(token: string | null | undefined): string {
  const value = normalizeVerifyToken(token);
  if (!value) return "none";
  const digest = crypto.createHash("sha256").update(value).digest("hex").slice(0, 12);
  return `len=${value.length} sha256=${digest}`;
}

/** Every distinct, non-empty platform verify token this process can see. */
export function configuredVerifyTokens(
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const tokens: string[] = [];
  for (const key of WHATSAPP_VERIFY_TOKEN_ENV_KEYS) {
    const token = normalizeVerifyToken(env[key]);
    if (token && !tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}

/** Which accepted variables are actually populated (for the debug log). */
export function presentVerifyTokenEnvKeys(
  env: NodeJS.ProcessEnv = process.env
): string[] {
  return WHATSAPP_VERIFY_TOKEN_ENV_KEYS.filter(
    (key) => normalizeVerifyToken(env[key]).length > 0
  );
}

function timingSafeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export type VerifyFailureReason =
  | "not_configured"
  | "bad_mode"
  | "missing_challenge"
  | "token_mismatch";

export interface VerifyHandshakeResult {
  ok: boolean;
  /** HTTP status the route should answer with when `ok` is false. */
  status: number;
  challenge?: string;
  reason?: VerifyFailureReason;
  /** Log-safe description of both sides of the comparison. */
  diagnostics: {
    mode: string;
    challengePresent: boolean;
    provided: string;
    expected: string[];
    envKeysPresent: string[];
    usedLegacyFallback: boolean;
  };
}

/**
 * Evaluates Meta's `GET ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…`.
 *
 * `agencyTokens` lets a per-agency callback URL accept the agency's own stored
 * token in addition to the platform one.
 */
export function evaluateVerifyHandshake(
  params: { get(name: string): string | null },
  options: {
    agencyTokens?: Array<string | null | undefined>;
    env?: NodeJS.ProcessEnv;
    /** Only an explicit, non-production caller may fall back to the legacy token. */
    allowLegacyFallback?: boolean;
    /** Production hard guard: unset WHATSAPP_VERIFY_TOKEN (or aliases) ⇒ 503. */
    production?: boolean;
  } = {}
): VerifyHandshakeResult {
  const env = options.env ?? process.env;
  const production = options.production ?? env.NODE_ENV === "production";
  const mode = (params.get("hub.mode") ?? "").trim();
  const provided = normalizeVerifyToken(params.get("hub.verify_token"));
  const challenge = params.get("hub.challenge") ?? "";

  const expected: string[] = [];
  for (const candidate of options.agencyTokens ?? []) {
    const token = normalizeVerifyToken(candidate);
    if (token && !expected.includes(token)) expected.push(token);
  }
  for (const token of configuredVerifyTokens(env)) {
    if (!expected.includes(token)) expected.push(token);
  }

  let usedLegacyFallback = false;
  if (!expected.length && options.allowLegacyFallback && !production) {
    expected.push("ambua-nest-verify");
    usedLegacyFallback = true;
  }

  const diagnostics = {
    mode,
    challengePresent: challenge.length > 0,
    provided: verifyTokenFingerprint(provided),
    expected: expected.map((token) => verifyTokenFingerprint(token)),
    envKeysPresent: presentVerifyTokenEnvKeys(env),
    usedLegacyFallback,
  };

  if (!expected.length) {
    // In production an unset verify token is a deployment misconfiguration,
    // not a bad request: answer 503 and never accept the legacy fallback.
    return { ok: false, status: 503, reason: "not_configured", diagnostics };
  }
  if (mode !== "subscribe") {
    return { ok: false, status: 403, reason: "bad_mode", diagnostics };
  }
  if (!challenge) {
    return { ok: false, status: 403, reason: "missing_challenge", diagnostics };
  }
  if (!provided || !expected.some((token) => timingSafeEqual(token, provided))) {
    return { ok: false, status: 403, reason: "token_mismatch", diagnostics };
  }
  return { ok: true, status: 200, challenge, diagnostics };
}

/**
 * One-line, log-safe trace of a handshake attempt.
 *
 * Grep Render for `[WA Verify Debug]`. A `token_mismatch` line where
 * `provided.sha256` differs from every `expected.sha256` proves the runtime
 * value is not the value being sent — i.e. fix the environment, not the code.
 */
export function formatVerifyDebugLine(result: VerifyHandshakeResult): string {
  const { diagnostics: d } = result;
  return [
    "[WA Verify Debug]",
    `outcome=${result.ok ? "ok" : (result.reason ?? "failed")}`,
    `mode=${d.mode || "missing"}`,
    `challenge=${d.challengePresent ? "present" : "missing"}`,
    `provided(${d.provided})`,
    `expected=[${d.expected.join(" | ")}]`,
    `env=[${d.envKeysPresent.join(",") || "none"}]`,
    d.usedLegacyFallback ? "legacyFallback=true" : "",
  ]
    .filter(Boolean)
    .join(" ");
}
