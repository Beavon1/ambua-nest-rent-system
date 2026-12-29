/**
 * Firebase Cloud Messaging (FCM) — server-side push dispatcher.
 *
 * Serves BOTH surfaces with one code path:
 *   - Web PWA: service worker `public/firebase-messaging-sw.js` receives
 *     background messages; foreground pages render them via the
 *     onForegroundMessage hook.
 *   - Android APK/WebView: the native FCM SDK delivers the same payloads.
 *
 * Transport: FCM HTTP v1 API, called directly with native `fetch`. The
 * service-account JWT is RS256-signed with Node's built-in `crypto` and
 * exchanged at Google's OAuth2 token endpoint for a short-lived access token,
 * which is cached per warm server instance. No firebase-admin / gRPC stack is
 * loaded, which keeps the production dependency tree small.
 *
 * Configuration (server env only — never exposed to the client bundle):
 *   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
 *
 * When the env vars are absent every helper degrades to
 * `{ kind: "unconfigured" }` — notification fan-out must never break the
 * request that triggered it.
 */
import { createSign } from "node:crypto";
import { firebaseConfig, type FirebaseServiceConfig } from "./config";

interface FcmMessageInput {
  title: string;
  body: string;
  /** In-app deep link or path the client opens on tap. */
  url?: string;
  /** Collapse key so repeat events replace instead of stacking. */
  tag?: string;
}

export interface FcmSendResult {
  kind: "sent" | "failed" | "unconfigured";
  sentCount: number;
  invalidTokens: string[];
  error?: string;
}

const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const JWT_LIFETIME_SECONDS = 3600;
/** Refresh the access token this long before it actually expires. */
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** Concurrent FCM requests per fan-out batch. */
const SEND_CONCURRENCY = 20;
const REQUEST_TIMEOUT_MS = 10_000;

export function fcmConfig(env: Partial<Record<string, string>> = process.env) {
  return firebaseConfig(env);
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/**
 * Builds the signed service-account assertion used in the OAuth2 JWT bearer
 * grant (RFC 7523). Exported for tests.
 */
export function buildServiceAccountJwt(
  config: Pick<FirebaseServiceConfig, "clientEmail" | "privateKey">,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): string {
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: config.clientEmail,
    scope: FCM_SCOPE,
    aud: OAUTH_TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + JWT_LIFETIME_SECONDS,
  };
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(config.privateKey);
  return `${unsigned}.${base64url(signature)}`;
}

type CachedAccessToken = { token: string; expiresAt: number };

const globalForFcm = globalThis as typeof globalThis & {
  __ambuaNestFcmAccessToken?: Promise<CachedAccessToken>;
};

async function requestAccessToken(config: FirebaseServiceConfig): Promise<CachedAccessToken> {
  const assertion = buildServiceAccountJwt(config);
  const response = await fetch(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const payload = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !payload.access_token) {
    throw new Error(
      `OAuth token exchange failed (${response.status}${payload.error ? `: ${payload.error}` : ""})`
    );
  }
  const lifetimeMs = (payload.expires_in ?? JWT_LIFETIME_SECONDS) * 1000;
  return { token: payload.access_token, expiresAt: Date.now() + lifetimeMs };
}

/**
 * Returns a valid OAuth2 access token for FCM, reusing the cached one until
 * shortly before expiry. A failed exchange is evicted so the next call retries.
 */
export async function getFcmAccessToken(config: FirebaseServiceConfig = fcmConfig()): Promise<string> {
  const cached = await globalForFcm.__ambuaNestFcmAccessToken;
  if (cached && cached.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) {
    return cached.token;
  }
  const pending = requestAccessToken(config);
  globalForFcm.__ambuaNestFcmAccessToken = pending;
  try {
    return (await pending).token;
  } catch (error) {
    if (globalForFcm.__ambuaNestFcmAccessToken === pending) {
      globalForFcm.__ambuaNestFcmAccessToken = undefined;
    }
    throw error;
  }
}

interface FcmV1Message {
  token: string;
  notification: { title: string; body: string };
  webpush?: { notification?: Record<string, unknown>; fcmOptions?: { link?: string } };
  android?: { notification?: Record<string, unknown> };
}

function buildMessage(token: string, input: FcmMessageInput): FcmV1Message {
  const webpushNotification: Record<string, unknown> = {
    title: input.title,
    body: input.body,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    ...(input.tag ? { tag: input.tag } : {}),
  };
  return {
    token,
    notification: { title: input.title, body: input.body },
    webpush: {
      notification: webpushNotification,
      ...(input.url ? { fcmOptions: { link: input.url } } : {}),
    },
    android: {
      notification: {
        ...(input.tag ? { tag: input.tag } : {}),
        clickAction: input.url ?? "/",
      },
    },
  };
}

/**
 * True when FCM says the device token is dead and should be deleted:
 * 404 NOT_FOUND with errorCode UNREGISTERED, or a malformed/unknown
 * registration token rejected with INVALID_ARGUMENT.
 */
export function isInvalidFcmTokenResponse(
  status: number,
  body: { error?: { status?: string; message?: string; details?: Array<{ errorCode?: string }> } } | null
): boolean {
  const errorCodes = (body?.error?.details ?? []).map((detail) => detail.errorCode ?? "");
  if (status === 404 && (errorCodes.includes("UNREGISTERED") || body?.error?.status === "NOT_FOUND")) {
    return true;
  }
  if (errorCodes.includes("UNREGISTERED")) return true;
  return (
    status === 400 &&
    body?.error?.status === "INVALID_ARGUMENT" &&
    /registration token/i.test(body?.error?.message ?? "")
  );
}

type SendOutcome = { ok: true } | { ok: false; invalid: boolean; message: string };

async function sendOne(
  projectId: string,
  accessToken: string,
  message: FcmV1Message
): Promise<SendOutcome> {
  const response = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ message }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.ok) return { ok: true };
  const body = (await response.json().catch(() => null)) as Parameters<typeof isInvalidFcmTokenResponse>[1];
  return {
    ok: false,
    invalid: isInvalidFcmTokenResponse(response.status, body),
    message: body?.error?.message || `FCM responded ${response.status}`,
  };
}

/**
 * Sends one notification to many device tokens. Dead/invalid tokens are
 * reported in `invalidTokens` so the caller can delete the stale rows.
 * Never throws: provider outages surface as `{ kind: "failed" }`.
 */
export async function sendFcmToTokens(
  tokens: readonly string[],
  input: FcmMessageInput
): Promise<FcmSendResult> {
  const active = tokens.map((token) => (typeof token === "string" ? token.trim() : "")).filter(Boolean);
  if (!active.length) return { kind: "unconfigured", sentCount: 0, invalidTokens: [] };

  const config = fcmConfig();
  if (!config.configured) {
    return { kind: "unconfigured", sentCount: 0, invalidTokens: [], error: "FCM credentials are not configured." };
  }

  let accessToken: string;
  try {
    accessToken = await getFcmAccessToken(config);
  } catch (error) {
    console.error("[fcm] auth failed:", error instanceof Error ? error.message : "unknown error");
    return {
      kind: "failed",
      sentCount: 0,
      invalidTokens: [],
      error: error instanceof Error ? error.message : "FCM authentication failed",
    };
  }

  const outcomes: SendOutcome[] = [];
  try {
    for (let start = 0; start < active.length; start += SEND_CONCURRENCY) {
      const chunk = active.slice(start, start + SEND_CONCURRENCY);
      const settled = await Promise.all(
        chunk.map((token) =>
          sendOne(config.projectId, accessToken, buildMessage(token, input)).catch(
            (error: unknown): SendOutcome => ({
              ok: false,
              invalid: false,
              message: error instanceof Error ? error.message : "FCM send failed",
            })
          )
        )
      );
      outcomes.push(...settled);
    }
  } catch (error) {
    return {
      kind: "failed",
      sentCount: 0,
      invalidTokens: [],
      error: error instanceof Error ? error.message : "FCM send failed",
    };
  }

  const invalidTokens: string[] = [];
  let sentCount = 0;
  outcomes.forEach((outcome, index) => {
    if (outcome.ok) sentCount += 1;
    else if (outcome.invalid) invalidTokens.push(active[index]);
  });

  if (sentCount === 0) {
    const firstFailure = outcomes.find((outcome) => !outcome.ok);
    return {
      kind: "failed",
      sentCount: 0,
      invalidTokens,
      error: firstFailure && !firstFailure.ok ? firstFailure.message : "FCM rejected every message.",
    };
  }
  return { kind: "sent", sentCount, invalidTokens };
}
