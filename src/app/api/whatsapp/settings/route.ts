import { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { whatsappAutomation } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { writeAuditLog } from "@/lib/audit";
import {
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import {
  describeConnection,
  normalizeConnectionStatus,
  normalizeProvider,
  rotateRoutingKey,
  saveConnection,
} from "@/lib/whatsapp-connection";
import {
  DEFAULT_AUTOMATION_RULES,
  describeBusinessHours,
  loadAutomationRules,
  normalizeTimeOfDay,
  parseBusinessDays,
  parseKeywordList,
} from "@/lib/whatsapp-automation";
import { listAgencyChannels, saveAgencyChannel, setAgencyChannelActive } from "@/lib/whatsapp-channels";
import { tokenKeyStatus } from "@/lib/whatsapp-token-crypto";
import { queueSummary } from "@/lib/whatsapp-queue";
import { listTemplates, syncTemplates } from "@/lib/whatsapp-templates";

export const dynamic = "force-dynamic";

/**
 * Per-agency WhatsApp settings.
 *
 * SECURITY: `agency_id` always comes from the session — never from the body —
 * so one agency can only ever read or edit its own connection. Reads require
 * `view_whatsapp` (CEO + office manager); every write requires
 * `manage_whatsapp` (CEO only, never a field agent). Secret material is write-
 * only: the response only reports which secrets are stored.
 */

const connectionSchema = z.object({
  provider: z.enum(["meta_cloud", "twilio", "custom"]).optional().default("meta_cloud"),
  phoneNumberId: z.string().trim().max(120).optional().default(""),
  wabaId: z.string().trim().max(120).optional().default(""),
  displayPhoneNumber: z.string().trim().max(40).optional().default(""),
  apiVersion: z.string().trim().max(20).optional().default(""),
  /**
   * Presence flag from the form: `undefined` keeps the stored value, `""` or
   * `null` clears it. The form is write-only and omits the field when the
   * operator has not typed a new secret, so a routine save never wipes one.
   */
  accessToken: z.string().max(2000).nullable().optional(),
  appSecret: z.string().max(500).nullable().optional(),
  verifyToken: z.string().max(200).nullable().optional(),
  status: z
    .enum(["not_configured", "pending", "connected", "error", "disabled"])
    .optional(),
});

const automationSchema = z.object({
  autoReplyEnabled: z.boolean().optional(),
  businessHoursEnabled: z.boolean().optional(),
  businessDays: z.array(z.number().int().min(1).max(7)).optional(),
  businessStart: z.string().trim().max(5).optional(),
  businessEnd: z.string().trim().max(5).optional(),
  timezone: z.string().trim().max(64).optional(),
  afterHoursText: z.string().trim().max(1000).optional(),
  fallbackText: z.string().trim().max(1000).optional(),
  optOutEnabled: z.boolean().optional(),
  optOutKeywords: z.array(z.string().trim().max(40)).optional(),
  optOutReplyText: z.string().trim().max(1000).optional(),
});

function callbackUrl(request: NextRequest, webhookPath: string): string {
  if (!webhookPath) return "";
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    request.nextUrl.protocol.replace(":", "") ||
    "https";
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host") ||
    request.nextUrl.host;
  return `${proto}://${host}${webhookPath}`;
}

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "view WhatsApp settings");
    if (roleErr) return roleErr;
    if (!staffCan(actor, "view_whatsapp")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner or office manager can view WhatsApp settings."
      );
    }

    const [connection, automation, summary, templates] = await withDatabaseReady(() =>
      Promise.all([
        describeConnection(actor.agencyId),
        loadAutomationRules(actor.agencyId),
        queueSummary(actor.agencyId),
        listTemplates(actor.agencyId),
      ])
    );

    return Response.json(
      {
        connection: {
          ...connection,
          callbackUrl: callbackUrl(request, connection.webhookPath),
        },
        automation,
        automationSummary: describeBusinessHours(automation),
        queue: summary,
        templates,
        canManage: staffCan(actor, "manage_whatsapp"),
        canView: true,
        platformFallbackAvailable: connection.credentialSource === "platform",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/whatsapp/settings] Error:", error);
    return Response.json(
      { error: "Failed to load WhatsApp settings" },
      { status: 500 }
    );
  }
}

async function saveAutomationRules(
  agencyId: string,
  actorName: string,
  input: z.infer<typeof automationSchema>
) {
  const current = await loadAutomationRules(agencyId);
  const days = input.businessDays ? parseBusinessDays(input.businessDays.join(",")) : current.businessDays;
  const keywords = input.optOutKeywords
    ? parseKeywordList(input.optOutKeywords.join(","))
    : current.optOutKeywords;
  const now = new Date();
  const values = {
    autoReplyEnabled: input.autoReplyEnabled ?? current.autoReplyEnabled,
    businessHoursEnabled: input.businessHoursEnabled ?? current.businessHoursEnabled,
    businessDays: days.join(","),
    businessStart: normalizeTimeOfDay(input.businessStart, current.businessStart),
    businessEnd: normalizeTimeOfDay(input.businessEnd, current.businessEnd),
    timezone: input.timezone || current.timezone || "Africa/Nairobi",
    afterHoursText:
      input.afterHoursText ?? (current.afterHoursText || DEFAULT_AUTOMATION_RULES.afterHoursText),
    fallbackText:
      input.fallbackText ?? (current.fallbackText || DEFAULT_AUTOMATION_RULES.fallbackText),
    optOutEnabled: input.optOutEnabled ?? current.optOutEnabled,
    optOutKeywords: keywords.join(","),
    optOutReplyText:
      input.optOutReplyText ?? (current.optOutReplyText || DEFAULT_AUTOMATION_RULES.optOutReplyText),
    updatedByName: actorName,
    updatedAt: now,
  };

  await db
    .insert(whatsappAutomation)
    .values({ agencyId, ...values, createdAt: now })
    .onConflictDoUpdate({ target: whatsappAutomation.agencyId, set: values });
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const actor = await resolveActorContext(request, body);
    const roleErr = requireRoles(actor, ["admin"], "edit WhatsApp settings");
    if (roleErr) return roleErr;
    if (!staffCan(actor, "manage_whatsapp")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner (CEO) can change the WhatsApp connection."
      );
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const action = String(body.action ?? "save_connection");

    if (action === "save_automation") {
      const parsed = automationSchema.safeParse(body.automation ?? {});
      if (!parsed.success) {
        return Response.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid automation rules", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      await withDatabaseReady(() =>
        saveAutomationRules(actor.agencyId, actor.actorName, parsed.data)
      );
      await writeAuditLog({
        agencyId: actor.agencyId,
        actorRole: "admin",
        actorName: actor.actorName,
        action: "whatsapp.automation_updated",
        entityType: "whatsapp_automation",
        entityId: actor.agencyId,
        summary: `${actor.actorName} updated the WhatsApp auto-reply rules.`,
      });
      const automation = await loadAutomationRules(actor.agencyId);
      return Response.json({
        ok: true,
        automation,
        automationSummary: describeBusinessHours(automation),
      });
    }

    if (action === "sync_templates") {
      const result = await withDatabaseReady(() =>
        syncTemplates({ agencyId: actor.agencyId, actorName: actor.actorName })
      );
      const templates = await listTemplates(actor.agencyId);
      /**
       * A `(#100)` `templates_unavailable_for_account_id` result is
       * non-blocking: HTTP 200 with a warning, never the hard 400 error banner.
       * Every other Graph failure keeps the existing 400 behaviour.
       */
      const status = result.ok || result.nonBlocking ? 200 : 400;
      return Response.json({ ...result, templates }, { status });
    }

    if (action === "rotate_key") {
      const rotated = await withDatabaseReady(() =>
        rotateRoutingKey(actor.agencyId, actor.actorName)
      );
      if (!rotated) {
        return Response.json(
          { error: "Save the connection before rotating its callback key.", code: "NO_CONNECTION" },
          { status: 409 }
        );
      }
      await writeAuditLog({
        agencyId: actor.agencyId,
        actorRole: "admin",
        actorName: actor.actorName,
        action: "whatsapp.routing_key_rotated",
        entityType: "whatsapp_connection",
        entityId: rotated.id,
        summary: `${actor.actorName} rotated the WhatsApp callback URL.`,
      });
      const connection = await describeConnection(actor.agencyId);
      return Response.json({
        ok: true,
        connection: { ...connection, callbackUrl: callbackUrl(request, connection.webhookPath) },
      });
    }

    if (action === "disconnect") {
      await withDatabaseReady(async () => {
        await saveConnection({
          agencyId: actor.agencyId,
          provider: normalizeProvider(null),
          phoneNumberId: "",
          wabaId: "",
          displayPhoneNumber: "",
          apiVersion: "",
          status: "disabled",
          accessToken: null,
          appSecret: null,
          verifyToken: null,
          lastError: "",
          actorUserId: actor.userId ?? "",
          actorName: actor.actorName,
        });
        // A channel takes precedence over the legacy connection on sends.
        for (const channel of await listAgencyChannels(actor.agencyId)) {
          if (channel.isActive) {
            await setAgencyChannelActive({ agencyId: actor.agencyId, channelId: channel.id, isActive: false });
          }
        }
      });
      await writeAuditLog({
        agencyId: actor.agencyId,
        actorRole: "admin",
        actorName: actor.actorName,
        action: "whatsapp.disconnected",
        entityType: "whatsapp_connection",
        entityId: actor.agencyId,
        summary: `${actor.actorName} disconnected the agency's WhatsApp number.`,
      });
      const view = await describeConnection(actor.agencyId);
      return Response.json({
        ok: true,
        connection: { ...view, callbackUrl: callbackUrl(request, view.webhookPath) },
      });
    }

    if (action !== "save_connection") {
      return Response.json({ error: "Unknown action", code: "INVALID_ACTION" }, { status: 400 });
    }

    const parsed = connectionSchema.safeParse(body.connection ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid connection details", code: "INVALID_INPUT" },
        { status: 400 }
      );
    }
    const data = parsed.data;
    const existing = await describeConnection(actor.agencyId);
    const phoneNumberId = data.phoneNumberId || existing.phoneNumberId;
    const channels = await withDatabaseReady(() => listAgencyChannels(actor.agencyId));
    const activeChannels = channels.filter((channel) => channel.isActive);
    const activeChannel = activeChannels.find((channel) => channel.phoneNumberId === phoneNumberId);
    // Settings and Channels edit the same credential. Never report a successful
    // rotation of the legacy row while an active channel still sends the old token.
    if (data.accessToken?.trim() && activeChannels.length && !activeChannel) {
      return Response.json({
        error: "This number is not the active channel. Attach it under Channels or enter the active phone number id.",
        code: "CHANNEL_MISMATCH",
      }, { status: 409 });
    }
    if (data.accessToken?.trim() && activeChannel && !tokenKeyStatus().available) {
      return Response.json({ error: "WHATSAPP_TOKEN_ENC_KEY is unavailable; the channel token was not changed.", code: "KEY_UNAVAILABLE" }, { status: 503 });
    }
    const hasToken = data.accessToken != null
      ? Boolean(data.accessToken.trim())
      : activeChannel ? Boolean(activeChannel.encryptedAccessToken) : existing.hasAccessToken;

    let status = data.status ? normalizeConnectionStatus(data.status) : undefined;
    if (!status) {
      status = hasToken && phoneNumberId ? "connected" : "pending";
    }
    if (status === "connected" && (!hasToken || !phoneNumberId)) {
      status = "pending";
    }

    try {
      await withDatabaseReady(async () => {
        if (activeChannel && data.accessToken !== undefined) {
          await saveAgencyChannel({
            agencyId: actor.agencyId,
            phoneNumberId,
            wabaId: data.wabaId || activeChannel.wabaId,
            displayPhone: data.displayPhoneNumber || activeChannel.displayPhone,
            accessToken: data.accessToken,
          });
        }
        await saveConnection({
          agencyId: actor.agencyId,
          provider: normalizeProvider(data.provider),
          phoneNumberId,
          wabaId: data.wabaId || existing.wabaId,
          displayPhoneNumber: data.displayPhoneNumber || existing.displayPhoneNumber,
          apiVersion: data.apiVersion || existing.apiVersion,
          status,
          // Channel credentials use a dedicated key. Remove the legacy token
          // for that number so it cannot later reappear as a stale fallback.
          accessToken: activeChannel ? null : data.accessToken,
          appSecret: data.appSecret,
          verifyToken: data.verifyToken,
          actorUserId: actor.userId ?? "",
          actorName: actor.actorName,
        });
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/unique|duplicate/i.test(message)) {
        return Response.json(
          {
            error:
              "That WhatsApp phone number id or WABA id is already connected to another workspace.",
            code: "ALREADY_CONNECTED",
          },
          { status: 409 }
        );
      }
      throw error;
    }

    await writeAuditLog({
      agencyId: actor.agencyId,
      actorRole: "admin",
      actorName: actor.actorName,
      action: "whatsapp.connection_saved",
      entityType: "whatsapp_connection",
      entityId: actor.agencyId,
      summary: `${actor.actorName} saved the WhatsApp connection (status: ${status}).`,
      after: {
        provider: data.provider,
        phoneNumberId,
        wabaId: data.wabaId || existing.wabaId,
        status,
      },
    });

    const view = await describeConnection(actor.agencyId);
    return Response.json({
      ok: true,
      connection: { ...view, callbackUrl: callbackUrl(request, view.webhookPath) },
    });
  } catch (error) {
    console.error("[POST /api/whatsapp/settings] Error:", error);
    return Response.json(
      { error: "Failed to save WhatsApp settings" },
      { status: 500 }
    );
  }
}
