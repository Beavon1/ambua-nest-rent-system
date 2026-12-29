import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withNotificationDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { pushSubscriptions } from "@/db/schema";
import { resolveActorContext } from "@/lib/rbac";
import {
  validateNotificationPreferences,
  normalizeNotificationRole,
  normalizeNotificationPlatform,
} from "@/lib/notifications/preferences";
import { upsertPushSubscription, deletePushSubscription } from "@/lib/notifications/dispatch";
import { fcmConfig } from "@/lib/notifications/fcm";

export const dynamic = "force-dynamic";

/**
 * FCM push-subscription registry (web PWA + Android APK/WebView).
 *
 * GET    → whether FCM is configured + this device's current registration.
 * POST   → register/refresh one device token (upsert keyed on the token).
 * DELETE → remove one device token (?token=…) or every token for the caller.
 *
 * The same endpoint serves the public tenant house-feed PWA and the
 * Android WebView bridge, so tenants/scouts/admins register here. Public
 * callers are accepted (like the public booking route) but every payload is
 * validated and the token bounded; single-room preferences are rejected.
 */
const postSchema = z.object({
  fcmToken: z.string().min(32).max(4096),
  role: z.string().optional(),
  platform: z.string().optional(),
  preferredAreas: z.array(z.string()).optional(),
  unitTypes: z.array(z.string()).optional(),
  promoOptIn: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  const actor = await resolveActorContext(request);
  const config = fcmConfig();
  let registered = 0;
  try {
    const rows = await db
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, actor.userId || ""), eq(pushSubscriptions.role, normalizeNotificationRole(actor.accountType ?? actor.role) || "tenant")))
      .limit(100);
    registered = rows.length;
  } catch {
    // Schema may still be bootstrapping; registration itself repairs it.
  }
  return Response.json(
    {
      configured: config.configured,
      missing: config.missing,
      registered,
      supportedPlatforms: ["web", "android"],
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: NextRequest) {
  return withNotificationDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return Response.json({ error: "Invalid JSON body.", code: "BODY_INVALID" }, { status: 400 });
    }
    const honeypot = (body as Record<string, unknown>).website;
    if (typeof honeypot === "string" && honeypot.trim()) {
      return Response.json({ error: "Rejected.", code: "HONEYPOT" }, { status: 400 });
    }
    const parsed = postSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "A valid fcmToken is required.", code: "TOKEN_INVALID" }, { status: 400 });
    }
    const actor = await resolveActorContext(request, body as Record<string, unknown>);

    // Sessioned admins/scouts keep their role; anonymous callers (public
    // house feed) are tenants by definition.
    const sessionRole = normalizeNotificationRole(actor.accountType ?? actor.role);
    const requested = validateNotificationPreferences({
      role: sessionRole || parsed.data.role,
      platform: parsed.data.platform,
      preferredAreas: parsed.data.preferredAreas,
      unitTypes: parsed.data.unitTypes,
      promoOptIn: parsed.data.promoOptIn,
    });
    if (!requested.ok) {
      return Response.json({ error: requested.error, code: requested.code }, { status: 400 });
    }
    const result = await upsertPushSubscription({
      userId: actor.userId || "",
      role: requested.role,
      fcmToken: parsed.data.fcmToken,
      platform: normalizeNotificationPlatform(parsed.data.platform),
      preferredAreas: requested.preferredAreas,
      promoOptIn: requested.promoOptIn,
    });
    if (!result.ok) {
      return Response.json({ error: result.error, code: "SUBSCRIPTION_FAILED" }, { status: 500 });
    }
    return Response.json({ ok: true, role: requested.role, platform: requested.platform || "web" }, { headers: { "Cache-Control": "no-store" } });
  });
}

export async function DELETE(request: NextRequest) {
  return withNotificationDatabaseReady(async () => {
    const url = new URL(request.url);
    const token = (url.searchParams.get("token") ?? "").trim();
    if (token) {
      const removed = await deletePushSubscription(token);
      return Response.json({ ok: true, removed }, { headers: { "Cache-Control": "no-store" } });
    }
    const actor = await resolveActorContext(request);
    if (!actor.userId) {
      return Response.json({ error: "Authentication required to remove all devices.", code: "AUTH_REQUIRED" }, { status: 401 });
    }
    const removed = await db
      .delete(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, actor.userId))
      .returning({ id: pushSubscriptions.id });
    return Response.json({ ok: true, removed: removed.length }, { headers: { "Cache-Control": "no-store" } });
  });
}
