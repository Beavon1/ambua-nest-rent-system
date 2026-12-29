import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { withNotificationDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { pushSubscriptions, whatsappSubscribers } from "@/db/schema";
import { resolveActorContext, requireRoles } from "@/lib/rbac";
import { isPlatformOwnerActor } from "@/lib/marketplace/server";
import { writeAuditLog } from "@/lib/audit";
import {
  broadcastRecipientMatches,
  normalizeNotificationAreas,
  notificationDeskSignature,
  DESK_PHONE,
  PROMO_STOP_KEYWORDS,
} from "@/lib/notifications/preferences";
import { notificationCopyViolations, sanitizeNotificationCopy } from "@/lib/notifications/config";
import { sendFcmToTokens } from "@/lib/notifications/fcm";
import { dispatchWhatsApp, type DispatchWhatsAppResult } from "@/lib/whatsapp-dispatch";
import { resolvePlatformAgencyId } from "@/lib/notifications/dispatch";

export const dynamic = "force-dynamic";

/**
 * Broadcast & Campaigns — admin-only API.
 *
 * GET  → subscriber counts per channel/role so the panel can show reach.
 * POST → send a campaign to OPTED-IN subscribers filtered by role and/or
 *        Eldoret area, over FCM push, WhatsApp, or both.
 *
 * Guardrails enforced server-side:
 *  - Only opted-in WhatsApp rows (promo_opt_in = TRUE, opted_out_at IS NULL).
 *  - Copy is scanned: any M-Pesa Till number, personal payment credential or
 *    viewing-fee mention is rejected with 400 before anything is sent.
 *  - The official desk line (0722712935) is appended to free-text bodies.
 *  - Recipients who reply STOP / UNSUBSCRIBE are suppressed immediately.
 *  - Push fan-out is capped per send; WhatsApp uses per-recipient idempotency
 *    keys so a retry never double-messages anyone.
 */
const postSchema = z.object({
  channels: z.array(z.enum(["push", "whatsapp"])).min(1).max(2),
  roles: z.array(z.enum(["admin", "scout", "tenant"])).max(3).default([]),
  areas: z.array(z.string()).max(80).default([]),
  unitTypes: z.array(z.string()).max(20).default([]),
  message: z.string().min(3).max(900),
  templateName: z.string().max(80).optional(),
  templateParameters: z.array(z.string()).max(10).optional(),
});

export interface BroadcastCounts {
  push: { total: number; byRole: Record<string, number> };
  whatsapp: { total: number; byRole: number | Record<string, number> };
}

export async function GET(request: NextRequest) {
  return withNotificationDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "manage broadcast campaigns");
    if (denied) return denied;

    const pushRows = await db
      .select({ role: pushSubscriptions.role })
      .from(pushSubscriptions);
    const waRows = await db
      .select({ role: whatsappSubscribers.role, phone: whatsappSubscribers.phone })
      .from(whatsappSubscribers)
      .where(and(eq(whatsappSubscribers.promoOptIn, true), isNull(whatsappSubscribers.optedOutAt)));

    const byRole = (rows: Array<{ role: string }>) =>
      rows.reduce<Record<string, number>>((acc, row) => {
        acc[row.role] = (acc[row.role] ?? 0) + 1;
        return acc;
      }, {});

    return Response.json(
      {
        push: { total: pushRows.length, byRole: byRole(pushRows) },
        whatsapp: { total: waRows.length, byRole: byRole(waRows) },
        stopKeywords: PROMO_STOP_KEYWORDS,
        deskPhone: DESK_PHONE,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

interface BroadcastOutcome {
  channels: Record<string, { targeted: number; sent: number; failed: number; unconfigured?: boolean; error?: string }>;
  campaignKey: string;
}

export async function POST(request: NextRequest) {
  return withNotificationDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "manage broadcast campaigns");
    if (denied) return denied;

    const body = await request.json().catch(() => null);
    const parsed = postSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "Invalid broadcast payload.", code: "BROADCAST_INVALID" }, { status: 400 });
    }
    const input = parsed.data;

    // Guardrail: reject forbidden copy outright (defence in depth — the panel
    // warns, but the server decides).
    const violations = notificationCopyViolations(input.message);
    if (violations.length) {
      return Response.json(
        { error: `Broadcast copy rejected: it contains ${violations.join(", ")}. Payments and viewing fees are never mentioned in notifications.`, code: "COPY_REJECTED" },
        { status: 400 }
      );
    }

    const areas = normalizeNotificationAreas(input.areas);
    const unitTypes = [...new Set(
      input.unitTypes
        .map((raw) => raw.trim().toUpperCase())
        .filter((value) =>
          ["BEDSITTER", "STUDIO", "1BR", "2BR", "3BR", "4BR", "5BR", "OWN_COMPOUND", "SHOP"].includes(value)
        )
    )];
    const filter = { roles: input.roles, areas, unitTypes };
    const campaignKey = `campaign:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

    // Message bodies always carry the official desk contact and are sanitized.
    const messageBody = sanitizeNotificationCopy(
      `${input.message.trim()} ${notificationDeskSignature()} Reply STOP to opt out.`.replace(/\s{2,}/g, " ")
    );

    const outcome: BroadcastOutcome = { channels: {}, campaignKey };

    // ---- FCM push channel -------------------------------------------------
    if (input.channels.includes("push")) {
      const pushStats = { targeted: 0, sent: 0, failed: 0, unconfigured: false, error: "" };
      try {
        const rows = await db
          .select({
            fcmToken: pushSubscriptions.fcmToken,
            role: pushSubscriptions.role,
            preferredAreas: pushSubscriptions.preferredAreas,
          })
          .from(pushSubscriptions)
          .where(inArray(pushSubscriptions.role, ["admin", "scout", "tenant"]))
          .limit(1000);
        const matched = rows.filter((row) => broadcastRecipientMatches(row, filter));
        pushStats.targeted = matched.length;
        if (matched.length) {
          const result = await sendFcmToTokens(
            matched.map((row) => row.fcmToken),
            { title: "Ambua Nest Realty update", body: messageBody, url: "/houses", tag: campaignKey }
          );
          pushStats.sent = result.sentCount;
          pushStats.failed = matched.length - result.sentCount;
          if (result.kind === "unconfigured") pushStats.unconfigured = true;
          pushStats.error = result.error ?? "";
        }
      } catch (error) {
        pushStats.failed += 1;
        pushStats.error = error instanceof Error ? error.message.slice(0, 200) : "push failed";
      }
      outcome.channels.push = pushStats;
    }

    // ---- WhatsApp channel -------------------------------------------------
    if (input.channels.includes("whatsapp")) {
      const waStats = { targeted: 0, sent: 0, failed: 0, unconfigured: false, error: "" };
      try {
        const rows = await db
          .select({
            phone: whatsappSubscribers.phone,
            role: whatsappSubscribers.role,
            preferredAreas: whatsappSubscribers.preferredAreas,
            unitTypes: whatsappSubscribers.unitTypes,
          })
          .from(whatsappSubscribers)
          .where(and(eq(whatsappSubscribers.promoOptIn, true), isNull(whatsappSubscribers.optedOutAt)))
          .limit(2000);
        const matched = rows.filter((row) => broadcastRecipientMatches(row, filter));
        waStats.targeted = matched.length;

        // Agency owners broadcast through their own WABA; the platform owner
        // uses the deployment credentials via the platform agency.
        const platformOwner = await isPlatformOwnerActor(actor).catch(() => false);
        const agencyId = platformOwner ? await resolvePlatformAgencyId() : actor.agencyId;
        if (!agencyId) {
          waStats.unconfigured = true;
          waStats.error = "No WhatsApp sending number is connected for this workspace.";
        } else {
          for (const row of matched) {
            const result: DispatchWhatsAppResult = await dispatchWhatsApp({
              agencyId,
              to: row.phone,
              body: messageBody,
              idempotencyKey: `${campaignKey}:${row.phone}`,
              relatedType: "notice",
              templateName: input.templateName || undefined,
              templateParameters: input.templateParameters,
            });
            if (result.outcome === "sent" || result.outcome === "queued_quiet_hours" || result.outcome === "skipped_duplicate") {
              waStats.sent += 1;
            } else {
              waStats.failed += 1;
              if (result.outcome === "not_configured") {
                waStats.unconfigured = true;
                waStats.error = result.error || waStats.error;
              }
            }
          }
        }
      } catch (error) {
        waStats.failed += 1;
        waStats.error = error instanceof Error ? error.message.slice(0, 200) : "whatsapp failed";
      }
      outcome.channels.whatsapp = waStats;
    }

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "notifications.broadcast",
      entityType: "broadcast",
      entityId: campaignKey,
      summary: `Broadcast ${input.channels.join("+")} → ${Object.values(outcome.channels).map((c) => `${c.sent}/${c.targeted} sent`).join(", ")}`,
      after: {
        campaignKey,
        channels: input.channels,
        roles: input.roles,
        areas,
        unitTypes,
        chars: input.message.length,
        templateName: input.templateName ?? "",
      },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(outcome, { headers: { "Cache-Control": "no-store" } });
  });
}
