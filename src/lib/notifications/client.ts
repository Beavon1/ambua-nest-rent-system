"use client";

/**
 * Client-side FCM registration for the web PWA (and Android WebView bridge).
 *
 * Web PWA:
 *   1. request NotificationPermission,
 *   2. register `/firebase-messaging-sw.js`,
 *   3. `getToken` from the firebase JS SDK (lazy `import()` so the SDK is
 *      never in the initial bundle),
 *   4. POST the token to `/api/notifications/push-subscriptions`.
 *
 * Android APK/WebView:
 *   The native layer exposes `window.AmbuaNestAndroid.getFcmToken()` (sync or
 *   Promise). The bridge token is POSTed directly — no JS SDK involved.
 *
 * Required public env (safe to expose — they identify, not authorise):
 *   NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_PROJECT_ID,
 *   NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID, NEXT_PUBLIC_FIREBASE_APP_ID,
 *   NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN (optional), NEXT_PUBLIC_FIREBASE_VAPID_KEY (optional)
 */

export interface PushRegistrationInput {
  role?: string;
  platform?: "web" | "android";
  preferredAreas?: string[];
  promoOptIn?: boolean;
}

export interface PushRegistrationResult {
  ok: boolean;
  source: "web-sdk" | "android-bridge" | "denied" | "unsupported" | "error";
  token?: string;
  error?: string;
}

interface AndroidBridge {
  getFcmToken?: () => string | Promise<string> | undefined;
}

function androidBridge(): AndroidBridge | null {
  const bridge = (globalThis as { AmbuaNestAndroid?: AndroidBridge }).AmbuaNestAndroid;
  return bridge && typeof bridge.getFcmToken === "function" ? bridge : null;
}

export function notificationsSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window && "serviceWorker" in navigator;
}

export function notificationPermissionState(): NotificationPermission | "unsupported" {
  if (!notificationsSupported()) return "unsupported";
  return Notification.permission;
}

/** Public web config from build-time NEXT_PUBLIC_ env vars (identifying only). */
export function firebaseWebConfig():
  | { apiKey: string; projectId: string; messagingSenderId: string; appId: string; authDomain?: string }
  | null {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "";
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "";
  const messagingSenderId = process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID ?? "";
  const appId = process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? "";
  if (!apiKey || !projectId || !messagingSenderId || !appId) return null;
  return {
    apiKey,
    projectId,
    messagingSenderId,
    appId,
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`,
  };
}

let cachedVapidKey: string | null = null;

/**
 * Web Push certificate key.
 *
 * Prefers the build-time NEXT_PUBLIC_FIREBASE_VAPID_KEY; when the deployment
 * only sets FIREBASE_VAPID_KEY server-side, `/api/notifications/config` exposes
 * it so the browser can still subscribe instead of showing a false "missing
 * Firebase web config" banner. A VAPID key is a public identifier.
 */
async function resolveVapidKey(): Promise<string | undefined> {
  const buildTime = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY?.trim();
  if (buildTime) return buildTime;
  if (cachedVapidKey !== null) return cachedVapidKey || undefined;
  try {
    const res = await fetch("/api/notifications/config", { cache: "no-store" });
    if (!res.ok) {
      cachedVapidKey = "";
      return undefined;
    }
    const json = (await res.json()) as { vapidKey?: string };
    cachedVapidKey = (json.vapidKey ?? "").trim();
    return cachedVapidKey || undefined;
  } catch {
    cachedVapidKey = "";
    return undefined;
  }
}

async function getWebToken(): Promise<string | null> {
  const config = firebaseWebConfig();
  if (!config) return null;
  try {
    const [{ initializeApp, getApps, getApp }, messagingModule] = await Promise.all([
      import("firebase/app"),
      import("firebase/messaging"),
    ]);
    const app = getApps().length ? getApp() : initializeApp(config);
    const messaging = messagingModule.getMessaging(app);
    const registration = await navigator.serviceWorker.register("/firebase-messaging-sw.js", { scope: "/" });
    const vapidKey = await resolveVapidKey();
    const token = await messagingModule.getToken(messaging, {
      vapidKey,
      serviceWorkerRegistration: registration,
    });
    return token || null;
  } catch (error) {
    console.error("[notifications] web token failed:", error instanceof Error ? error.message : "unknown error");
    return null;
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  if (!notificationsSupported()) return "unsupported";
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/** Registers the current device (web SDK token or Android bridge token). */
export async function enablePushNotifications(
  input: PushRegistrationInput = {}
): Promise<PushRegistrationResult> {
  if (typeof window === "undefined") {
    return { ok: false, source: "unsupported", error: "Client-side only." };
  }

  // 1) Android WebView/APK bridge first — the native FCM SDK owns the token.
  const bridge = androidBridge();
  if (bridge?.getFcmToken) {
    try {
      const token = await bridge.getFcmToken();
      if (token) return await postRegistration(token, { ...input, platform: "android" }, "android-bridge");
    } catch (error) {
      return {
        ok: false,
        source: "error",
        error: error instanceof Error ? error.message : "Android bridge failed",
      };
    }
  }

  // 2) Web PWA path.
  if (!notificationsSupported()) {
    return { ok: false, source: "unsupported", error: "This browser does not support notifications." };
  }
  const permission = await requestNotificationPermission();
  if (permission !== "granted") {
    return { ok: false, source: "denied", error: "Notification permission was not granted." };
  }
  const token = await getWebToken();
  if (!token) {
    return {
      ok: false,
      source: "error",
      error: "Push is not configured for this deployment (missing Firebase web config).",
    };
  }
  return await postRegistration(token, { ...input, platform: "web" }, "web-sdk");
}

async function postRegistration(
  token: string,
  input: PushRegistrationInput,
  source: "web-sdk" | "android-bridge"
): Promise<PushRegistrationResult> {
  try {
    const response = await fetch("/api/notifications/push-subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fcmToken: token,
        role: input.role,
        platform: input.platform ?? "web",
        preferredAreas: input.preferredAreas ?? [],
        promoOptIn: input.promoOptIn ?? false,
      }),
    });
    const data = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    if (!response.ok) {
      return { ok: false, source, token, error: data.error ?? `Registration failed (HTTP ${response.status})` };
    }
    return { ok: true, source, token };
  } catch (error) {
    return {
      ok: false,
      source,
      token,
      error: error instanceof Error ? error.message : "Registration request failed",
    };
  }
}

/** Removes this device's token from the registry (e.g. on opt-out). */
export async function disablePushNotifications(token: string): Promise<boolean> {
  try {
    const response = await fetch(`/api/notifications/push-subscriptions?token=${encodeURIComponent(token)}`, {
      method: "DELETE",
    });
    return response.ok;
  } catch {
    return false;
  }
}
