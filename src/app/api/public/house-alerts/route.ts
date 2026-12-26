import type { NextRequest } from "next/server";
import { z } from "zod";
import { withHouseAlertDatabaseReady } from "@/db/bootstrap";
import { preflight, publicJson } from "@/lib/marketplace/cors";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { houseAlertVapidConfig } from "@/lib/marketplace/house-alert-delivery";
import { HOUSE_ALERT_STATUSES } from "@/lib/marketplace/house-alerts";
import { houseAlertPreferences, registerHouseAlertPush, removeHouseAlertPush, setHouseAlertStatus } from "@/lib/marketplace/house-alert-server";

export const dynamic = "force-dynamic";
const METHODS = "GET, POST, PATCH, DELETE, OPTIONS";
const statusSchema = z.object({ token: z.string().min(32).max(100), action: z.enum(["pause", "unsubscribe", "resume", "active", "paused", "unsubscribed"]) });
const pushSchema = z.object({ token: z.string().min(32).max(100), action: z.enum(["subscribe", "unsubscribe_push"]), endpoint: z.string().max(2048).optional(), subscription: z.unknown().optional() });

function tokenOf(request: NextRequest, body?: Record<string, unknown>) {
  const header = request.headers.get("authorization") ?? "";
  return typeof body?.token === "string" ? body.token : request.nextUrl.searchParams.get("token") ?? request.nextUrl.searchParams.get("alert_token") ?? (header.startsWith("Bearer ") ? header.slice(7) : "");
}

function limited(request: NextRequest) {
  const limit = checkRateLimit({ key: "public-house-alerts", limit: 60, windowMs: 10 * 60_000, identity: clientIpFromRequest(request) });
  return limit.ok ? null : publicJson(request, { error: "Too many requests. Try again shortly.", code: "RATE_LIMITED" }, { status: 429, methods: METHODS });
}

export async function OPTIONS(request: NextRequest) { return preflight(request, METHODS); }

export async function GET(request: NextRequest) {
  const denied = limited(request);
  if (denied) return denied;
  const token = tokenOf(request);
  const vapid = houseAlertVapidConfig();
  if (!token) return publicJson(request, { webPushConfigured: vapid.configured, vapidPublicKey: vapid.publicKey }, { methods: METHODS });
  return withHouseAlertDatabaseReady(async () => {
    const preferences = await houseAlertPreferences(token);
    if (!preferences) return publicJson(request, { error: "Alert link is invalid or expired.", code: "ALERT_LINK_INVALID" }, { status: 404, methods: METHODS });
    return publicJson(request, { ...preferences, webPushConfigured: vapid.configured, vapidPublicKey: vapid.publicKey }, { methods: METHODS });
  });
}

async function mutate(request: NextRequest, method: "status" | "push", provided?: Record<string, unknown> | null) {
  const denied = limited(request);
  if (denied) return denied;
  const body = provided !== undefined ? provided : await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return publicJson(request, { error: "Invalid request." }, { status: 400, methods: METHODS });
  const input = { ...body, token: tokenOf(request, body) };
  if (method === "status") {
    const parsed = statusSchema.safeParse(input);
    if (!parsed.success) return publicJson(request, { error: "Choose pause, unsubscribe or resume.", code: "ALERT_ACTION_INVALID" }, { status: 400, methods: METHODS });
    return withHouseAlertDatabaseReady(async () => {
      const status = parsed.data.action === "pause" ? "paused" : parsed.data.action === "unsubscribe" ? "unsubscribed" : parsed.data.action === "resume" ? "active" : parsed.data.action;
      if (!(HOUSE_ALERT_STATUSES as readonly string[]).includes(status)) return publicJson(request, { error: "Invalid alert status." }, { status: 400, methods: METHODS });
      const preferences = await setHouseAlertStatus(parsed.data.token, status as typeof HOUSE_ALERT_STATUSES[number]);
      if (!preferences) return publicJson(request, { error: "Alert link is invalid or expired.", code: "ALERT_LINK_INVALID" }, { status: 404, methods: METHODS });
      return publicJson(request, { ok: true, ...preferences }, { methods: METHODS });
    });
  }
  const parsed = pushSchema.safeParse(input);
  if (!parsed.success) return publicJson(request, { error: "Invalid push subscription action." }, { status: 400, methods: METHODS });
  return withHouseAlertDatabaseReady(async () => {
    if (parsed.data.action === "unsubscribe_push") {
      const ok = await removeHouseAlertPush(parsed.data.token, parsed.data.endpoint);
      return publicJson(request, ok ? { ok: true } : { error: "Alert link or endpoint is invalid.", code: "ALERT_LINK_INVALID" }, { status: ok ? 200 : 404, methods: METHODS });
    }
    const result = await registerHouseAlertPush(parsed.data.token, parsed.data.subscription);
    return publicJson(request, result.ok ? { ok: true } : { error: result.error }, { status: result.ok ? 200 : result.status, methods: METHODS });
  });
}

export async function PATCH(request: NextRequest) { return mutate(request, "status"); }
export async function DELETE(request: NextRequest) { return mutate(request, "push"); }
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const action = body?.action;
  if (action === "subscribe" || action === "unsubscribe_push") return mutate(request, "push", body);
  return mutate(request, "status", body);
}
