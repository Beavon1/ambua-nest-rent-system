import { NextRequest } from "next/server";
import { resolveActorContext } from "@/lib/rbac";
import { fcmConfig } from "@/lib/notifications/fcm";

export const dynamic = "force-dynamic";

/**
 * Public Firebase *web* configuration for the PWA service worker.
 *
 * Only identifying values are returned (apiKey for a Firebase web app is a
 * public identifier, exactly like the NEXT_PUBLIC_ build-time equivalent).
 * The service-account credentials (FIREBASE_PRIVATE_KEY etc.) NEVER leave
 * the server — `configured` is the only server-side signal exposed.
 */
export async function GET(_request: NextRequest) {
  void resolveActorContext(_request).catch(() => null);
  const serverConfig = fcmConfig();
  const webConfig = {
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "",
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || "",
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || serverConfig.projectId,
    messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID ?? "",
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? "",
    /**
     * Web Push certificate key. The browser push client reads it from here when
     * the NEXT_PUBLIC_ build-time value was not baked in, so the service worker
     * can subscribe without a false "missing Firebase web config" banner.
     * A VAPID key is public by design (it is sent to FCM with every subscribe).
     */
    vapidKey:
      process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY ??
      process.env.FIREBASE_VAPID_KEY ??
      "",
  };
  return Response.json(webConfig, {
    headers: {
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}
