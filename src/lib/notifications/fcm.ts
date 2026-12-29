/**
 * Firebase Cloud Messaging (FCM) — server-side push dispatcher.
 *
 * Serves BOTH surfaces with one code path:
 *   - Web PWA: service worker `public/firebase-messaging-sw.js` receives
 *     background messages; foreground pages render them via the
 *     onForegroundMessage hook.
 *   - Android APK/WebView: the native FCM SDK delivers the same payloads.
 *
 * Configuration (server env only — never exposed to the client bundle):
 *   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
 *
 * When the env vars are absent every helper degrades to
 * `{ kind: "unconfigured" }` — notification fan-out must never break the
 * request that triggered it. firebase-admin is imported lazily via dynamic
 * `import()` so the Next.js build and edge/tooling never load it eagerly.
 */
import { firebaseConfig } from "./config";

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

export function fcmConfig(env: Partial<Record<string, string>> = process.env) {
  return firebaseConfig(env);
}

type MessagingLike = {
  sendEachForNotification: (
    notifications: Array<{
      notification: { title: string; body: string; imageUrl?: string };
      token: string;
      webpush?: { notification?: Record<string, unknown>; fcmOptions?: { link?: string } };
      android?: { notification?: Record<string, unknown> };
    }>
  ) => Promise<{
    successCount: number;
    failureCount: number;
    responses: Array<{ success: boolean; error?: { code?: string; message?: string } }>;
  }>;
};

interface TokenLike {
  notification: { title: string; body: string };
  token: string;
  webpush?: { notification?: Record<string, unknown>; fcmOptions?: { link?: string } };
  android?: { notification?: Record<string, unknown> };
}

type FcmModule = { getMessaging: (app?: unknown) => MessagingLike };

type AppModule = { initializeApp: (opts: Record<string, unknown>) => unknown; getApps: () => unknown[] };

type CredentialModule = {
  cert: (input: { projectId: string; clientEmail: string; privateKey: string }) => unknown;
};

const globalForFcm = globalThis as typeof globalThis & {
  __ambuaNestFcmMessaging?: Promise<MessagingLike | null>;
};

function initMessaging(): Promise<MessagingLike | null> {
  return (async () => {
    const config = fcmConfig();
    if (!config.configured) return null;
    try {
      const appModule = (await import("firebase-admin/app")) as unknown as AppModule;
      const fcmModule = (await import("firebase-admin/messaging")) as unknown as FcmModule;
      // initializeApp is idempotent: reuse the default app when one exists so
      // hot reloads never accumulate app instances.
      const apps = appModule.getApps();
      if (!apps.length) {
        const credentialModule = (await import("firebase-admin/app")) as unknown as CredentialModule;
        appModule.initializeApp({
          credential: credentialModule.cert({
            projectId: config.projectId,
            clientEmail: config.clientEmail,
            privateKey: config.privateKey,
          }),
        });
      }
      return fcmModule.getMessaging();
    } catch (error) {
      console.error("[fcm] messaging init failed:", error instanceof Error ? error.message : "unknown error");
      return null;
    }
  })();
}

/**
 * Lazily resolves an authenticated messaging client, or null when the
 * deployment has no Firebase credentials. The promise is cached on
 * globalThis so a warm server keeps a single SDK instance.
 */
export function getFcmMessaging(): Promise<MessagingLike | null> {
  if (!globalForFcm.__ambuaNestFcmMessaging) {
    globalForFcm.__ambuaNestFcmMessaging = initMessaging();
  }
  return globalForFcm.__ambuaNestFcmMessaging;
}

function invalidTokenError(error: unknown): boolean {
  const code = (error as { code?: string; errorInfo?: { code?: string } })?.code
    ?? (error as { errorInfo?: { code?: string } })?.errorInfo?.code
    ?? "";
  return code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token";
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

  const messaging = await getFcmMessaging();
  if (!messaging) {
    return { kind: "unconfigured", sentCount: 0, invalidTokens: [], error: "FCM credentials are not configured." };
  }

  const messages: TokenLike[] = active.map((token) => {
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
  });

  try {
    const batch = await messaging.sendEachForNotification(messages as never);
    const invalidTokens: string[] = [];
    batch.responses.forEach((response, index) => {
      if (!response.success && response.error && invalidTokenError(response.error)) {
        invalidTokens.push(active[index]);
      }
    });
    if (batch.failureCount > batch.successCount && batch.successCount === 0) {
      return {
        kind: "failed",
        sentCount: 0,
        invalidTokens,
        error: batch.responses[0]?.error?.message || "FCM rejected every message.",
      };
    }
    return { kind: "sent", sentCount: batch.successCount, invalidTokens };
  } catch (error) {
    return {
      kind: "failed",
      sentCount: 0,
      invalidTokens: [],
      error: error instanceof Error ? error.message : "FCM send failed",
    };
  }
}
