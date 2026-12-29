/**
 * Ambua Nest Realty — Firebase Cloud Messaging service worker.
 *
 * Registered by the web PWA (`src/lib/notifications/client.ts`) with scope /.
 * The Firebase web config is fetched from `/api/notifications/config` at
 * activation time so no secrets or build-time templating live in this file.
 *
 * Guardrails honoured here:
 *  - Notifications only ever link to www.ambuanestrealty.co.ke paths.
 *  - Payment/Till/viewing-fee copy is never injected client-side.
 *  - The official Ambua Nest Realty desk line stays 0722712935 (the server
 *     puts it in the copy — this worker never rewrites it).
 */

const APP_PREFIX = "ambua-nest-fcm-";
let firebaseReady = null;

function allowedOrigin(url) {
  try {
    const parsed = new URL(url, self.location.origin);
    return parsed.origin === self.location.origin || /(^|\.)ambuanestrealty\.co\.ke$/.test(parsed.hostname);
  } catch {
    return false;
  }
}

function sanitizeCopy(value, fallback) {
  if (typeof value !== "string" || !value.trim()) return fallback || "";
  // Defence in depth: strip payment instructions should a payload ever carry them.
  return value
    .replace(/9597373/g, "")
    .replace(/viewing\s*fee[^.]{0,80}/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

async function ensureFirebase() {
  if (firebaseReady) return firebaseReady;
  firebaseReady = (async () => {
    const response = await fetch("/api/notifications/config", { cache: "no-store" });
    if (!response.ok) throw new Error("config unavailable");
    const config = await response.json();
    if (!config || !config.apiKey) throw new Error("web config missing");
    importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js");
    importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js");
    firebase.initializeApp({
      apiKey: config.apiKey,
      authDomain: config.authDomain,
      projectId: config.projectId,
      messagingSenderId: config.messagingSenderId,
      appId: config.appId,
    });
    const messaging = firebase.messaging();

    messaging.onBackgroundMessage((payload) => {
      const notification = payload.notification || {};
      const link = (payload.fcmOptions && payload.fcmOptions.link) || (payload.data && payload.data.url) || "/houses";
      const safeLink = allowedOrigin(link) ? link : "/houses";
      self.registration.showNotification(sanitizeCopy(notification.title, "Ambua Nest Realty"), {
        body: sanitizeCopy(notification.body, "Open the feed for the latest verified listings."),
        icon: notification.icon || "/icons/icon-192.png",
        badge: notification.badge || "/icons/icon-192.png",
        tag: notification.tag || `${APP_PREFIX}${Date.now()}`,
        data: { url: safeLink },
      });
    });

    return { configured: true };
  })().catch((error) => {
    firebaseReady = null;
    throw error;
  });
  return firebaseReady;
}

self.addEventListener("install", (event) => {
  event.waitUntil(ensureFirebase().catch(() => undefined));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  // Fallback for payloads delivered before Firebase init finished: parse the
  // webpush JSON directly so the user never misses a go-live alert.
  let parsed = {};
  try {
    parsed = event.data ? event.data.json() : {};
  } catch {
    parsed = {};
  }
  const direct = parsed.notification || {};
  if (direct.title || direct.body) {
    const link = (parsed.fcmOptions && parsed.fcmOptions.link) || "/houses";
    event.waitUntil(
      self.registration.showNotification(sanitizeCopy(direct.title, "Ambua Nest Realty"), {
        body: sanitizeCopy(direct.body, ""),
        icon: direct.icon || "/icons/icon-192.png",
        badge: direct.badge || "/icons/icon-192.png",
        tag: direct.tag || `${APP_PREFIX}${Date.now()}`,
        data: { url: allowedOrigin(link) ? link : "/houses" },
      })
    );
    return;
  }
  event.waitUntil(
    ensureFirebase()
      .then(() => undefined)
      .catch(() => self.registration.showNotification("Ambua Nest Realty", {
        body: "Open the feed for the latest verified listings.",
        icon: "/icons/icon-192.png",
        data: { url: "/houses" },
      }))
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/houses";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        const clientUrl = new URL(client.url, self.location.origin);
        const target = new URL(url, self.location.origin);
        if (clientUrl.origin === self.location.origin && "focus" in client) {
          client.navigate(target.href).catch(() => client.focus());
          return client.focus();
        }
      }
      return self.clients.openWindow(new URL(url, self.location.origin).href);
    })
  );
});
