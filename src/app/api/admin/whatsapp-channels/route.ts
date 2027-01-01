import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { writeAuditLog } from "@/lib/audit";
import {
  forbiddenResponse,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import {
  channelFingerprint,
  channelViewsForAgency,
  rotateAgencyChannelToken,
  saveAgencyChannel,
  setAgencyChannelActive,
  setAgencyChannelSandbox,
} from "@/lib/whatsapp-channels";
import {
  TOKEN_KEY_ENV,
  maskChannelToken,
  tokenKeyStatus,
} from "@/lib/whatsapp-token-crypto";

export const dynamic = "force-dynamic";

/**
 * Per-agency WhatsApp channel mappings (Settings → Channels).
 *
 * SECURITY
 *
 *   • `agency_id` always comes from the session, never from the body, so one
 *     workspace can only ever read or edit its own channels.
 *   • Reads require `view_whatsapp` (owner + office manager). Every write
 *     requires `manage_whatsapp` (owner only) and a write-enabled workspace.
 *   • Access tokens are write-only: the response reports whether one is stored
 *     and which key version wrapped it, never the ciphertext or plaintext.
 *   • Attaching a `phone_number_id` that another workspace already owns fails
 *     (the column is globally unique), so traffic can never be re-pointed.
 */

const channelSchema = z.object({
  phoneNumberId: z.string().trim().min(4, "A Meta phone number id is required.").max(120),
  wabaId: z.string().trim().max(120).optional().default(""),
  displayPhone: z.string().trim().max(40).optional().default(""),
  /**
   * Presence flag: `undefined` keeps the stored token; `""`/`null` clears it.
   * The form is write-only and omits the field when the operator has not
   * pasted a new token, so a routine save never wipes the stored credential.
   */
  accessToken: z.string().max(2000).nullable().optional(),
  isActive: z.boolean().optional(),
  isSandboxOnly: z.boolean().optional(),
});

const patchSchema = z.object({
  channelId: z.string().trim().min(1),
  action: z.enum(["rotate_token", "set_active", "set_sandbox"]),
  accessToken: z.string().max(2000).optional(),
  isActive: z.boolean().optional(),
  isSandboxOnly: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const roleErr = requireRoles(actor, ["admin"], "view WhatsApp channels");
    if (roleErr) return roleErr;
    if (!staffCan(actor, "view_whatsapp")) {
      return forbiddenResponse(
        "Forbidden: only the workspace owner or office manager can view WhatsApp channels."
      );
    }

    const [channels] = await withDatabaseReady(() =>
      Promise.all([channelViewsForAgency(actor.agencyId)])
    );
    const key = tokenKeyStatus();

    return Response.json(
      {
        channels,
        keyAvailable: key.available,
        keyVersion: key.keyVersion,
        keyNotice: key.available
          ? ""
          : `Set ${TOKEN_KEY_ENV} (32+ random characters, never the Meta app secret or an OTP key) before attaching a channel.`,
        canManage: staffCan(actor, "manage_whatsapp"),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/admin/whatsapp-channels] Error:", error);
    return Response.json({ error: "Failed to load WhatsApp channels" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const actor = await resolveActorContext(request, body);
    const roleErr = requireRoles(actor, ["admin"], "attach a WhatsApp channel");
    if (roleErr) return roleErr;
    if (!staffCan(actor, "manage_whatsapp")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner (CEO) can attach or change a WhatsApp channel."
      );
    }
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = channelSchema.safeParse(body.channel ?? {});
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid channel details",
          code: "INVALID_INPUT",
        },
        { status: 400 }
      );
    }

    const key = tokenKeyStatus();
    if (parsed.data.accessToken && !key.available) {
      return Response.json(
        {
          error: `Access tokens cannot be stored yet: ${key.reason}`,
          code: "KEY_UNAVAILABLE",
        },
        { status: 503 }
      );
    }

    const saved = await withDatabaseReady(() =>
      saveAgencyChannel({
        agencyId: actor.agencyId,
        phoneNumberId: parsed.data.phoneNumberId,
        wabaId: parsed.data.wabaId,
        displayPhone: parsed.data.displayPhone,
        accessToken: parsed.data.accessToken,
        isActive: parsed.data.isActive,
        isSandboxOnly: parsed.data.isSandboxOnly,
        actorId: actor.userId,
      })
    ).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "";
      // The unique index is the guard against hijacking another agency's number.
      if (/duplicate key|unique/i.test(message)) return null;
      throw error;
    });

    if (!saved) {
      return Response.json(
        {
          error:
            "That Meta phone number id is already attached to another workspace, so it cannot be reused here.",
          code: "PHONE_NUMBER_TAKEN",
        },
        { status: 409 }
      );
    }

    await writeAuditLog({
      agencyId: actor.agencyId,
      actorRole: "admin",
      actorName: actor.actorName,
      action: "whatsapp.channel_saved",
      entityType: "agency_whatsapp_channel",
      entityId: saved.id,
      // Never the token: ids and flags only.
      summary: `WhatsApp channel attached (${channelFingerprint({
        id: saved.id,
        agencyId: actor.agencyId,
        phoneNumberId: parsed.data.phoneNumberId,
        isSandboxOnly: saved.isSandboxOnly,
        keyVersion: saved.keyVersion,
      })}; token=${maskChannelToken(parsed.data.accessToken) || "unchanged"})`,
    });

    const channels = await withDatabaseReady(() => channelViewsForAgency(actor.agencyId));
    return Response.json({ ok: true, channels });
  } catch (error) {
    console.error("[POST /api/admin/whatsapp-channels] Error:", error);
    return Response.json({ error: "Failed to save the WhatsApp channel" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const actor = await resolveActorContext(request, body);
    const roleErr = requireRoles(actor, ["admin"], "change a WhatsApp channel");
    if (roleErr) return roleErr;
    if (!staffCan(actor, "manage_whatsapp")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner (CEO) can change a WhatsApp channel."
      );
    }
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid channel update",
          code: "INVALID_INPUT",
        },
        { status: 400 }
      );
    }

    let changed = false;
    if (parsed.data.action === "rotate_token") {
      const token = (parsed.data.accessToken ?? "").trim();
      if (!token) {
        return Response.json(
          { error: "A new access token is required to rotate.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      const key = tokenKeyStatus();
      if (!key.available) {
        return Response.json(
          { error: `Access tokens cannot be stored yet: ${key.reason}`, code: "KEY_UNAVAILABLE" },
          { status: 503 }
        );
      }
      changed = await withDatabaseReady(() =>
        rotateAgencyChannelToken({
          agencyId: actor.agencyId,
          channelId: parsed.data.channelId,
          accessToken: token,
        })
      );
    } else if (parsed.data.action === "set_active") {
      changed = await withDatabaseReady(() =>
        setAgencyChannelActive({
          agencyId: actor.agencyId,
          channelId: parsed.data.channelId,
          isActive: Boolean(parsed.data.isActive),
        })
      );
    } else {
      changed = await withDatabaseReady(() =>
        setAgencyChannelSandbox({
          agencyId: actor.agencyId,
          channelId: parsed.data.channelId,
          isSandboxOnly: Boolean(parsed.data.isSandboxOnly),
        })
      );
    }

    if (!changed) {
      return Response.json(
        { error: "That channel was not found in this workspace.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    await writeAuditLog({
      agencyId: actor.agencyId,
      actorRole: "admin",
      actorName: actor.actorName,
      action: `whatsapp.channel_${parsed.data.action}`,
      entityType: "agency_whatsapp_channel",
      entityId: parsed.data.channelId,
      // Rotation is logged by action only; the token itself is never recorded.
      summary: `${actor.actorName} ran ${parsed.data.action} on a WhatsApp channel.`,
    });

    const channels = await withDatabaseReady(() => channelViewsForAgency(actor.agencyId));
    return Response.json({ ok: true, channels });
  } catch (error) {
    console.error("[PATCH /api/admin/whatsapp-channels] Error:", error);
    return Response.json({ error: "Failed to update the WhatsApp channel" }, { status: 500 });
  }
}
