import crypto from "crypto";
import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { processWhatsAppAiChat } from "@/lib/whatsapp-ai";
import { resolvePrimaryAgencyId } from "@/lib/rbac";
import {
  advanceWhatsAppStatus,
  isWhatsAppStatus,
  recordWhatsAppMessage,
  findAgencyForWaMessage,
} from "@/lib/whatsapp-log";
import { sendWhatsAppText } from "@/lib/whatsapp-send";
import { toWhatsAppMsisdn } from "@/lib/phone";

export const dynamic = "force-dynamic";

/**
 * Meta WhatsApp Business Cloud API webhook.
 *
 * GET  — subscription handshake (`hub.challenge`), gated by WHATSAPP_VERIFY_TOKEN.
 * POST — inbound messages + delivery status callbacks, authenticated with
 *        X-Hub-Signature-256 (WHATSAPP_APP_SECRET) when configured.
 *
 * Idempotency: every inbound message id is written to `whatsapp_messages` under
 * a unique (agency, wa_message_id) index before the AI runs, so Meta's retries
 * can never produce a duplicate reply. Status callbacks move the same row
 * forward (sent → delivered → read / failed) and are ignored when stale.
 */
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const mode = sp.get("hub.mode");
  const token = sp.get("hub.verify_token");
  const challenge = sp.get("hub.challenge");
  const configuredToken = process.env.WHATSAPP_VERIFY_TOKEN?.trim() ?? "";

  if (!configuredToken && process.env.NODE_ENV === "production") {
    // Never fall back to a guessable shared secret in production.
    console.error(
      "[WhatsApp Webhook] WHATSAPP_VERIFY_TOKEN is not configured; verification refused."
    );
    return Response.json(
      { ok: false, error: "Webhook is not configured for this deployment." },
      { status: 503 }
    );
  }
  const expectedToken = configuredToken || "ambua-nest-verify";

  if (mode === "subscribe" && token === expectedToken && challenge) {
    return new Response(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  }

  return Response.json(
    { ok: false, error: "Webhook verification failed (invalid hub.verify_token)." },
    { status: 403 }
  );
}

interface WhatsAppWebhookBody {
  entry?: Array<{
    changes?: Array<{
      value?: {
        messages?: Array<{
          id?: string;
          from?: string;
          type?: string;
          text?: { body?: string };
        }>;
        statuses?: Array<{
          id?: string;
          status?: string;
          recipient_id?: string;
          errors?: Array<{ title?: string; message?: string }>;
        }>;
      };
    }>;
  }>;
}

/**
 * Verifies Meta's `X-Hub-Signature-256` header when WHATSAPP_APP_SECRET is set.
 * Without the secret the callback stays usable (existing deployments) but the
 * event is logged so the missing secret is visible in operations.
 */
async function verifyMetaSignature(
  request: NextRequest,
  rawBody: string
): Promise<boolean> {
  const appSecret = process.env.WHATSAPP_APP_SECRET?.trim() ?? "";
  if (!appSecret) {
    console.warn(
      "[WhatsApp Webhook] WHATSAPP_APP_SECRET is not set — inbound payload signature was not verified."
    );
    return true;
  }
  const header = request.headers.get("x-hub-signature-256") ?? "";
  const expected =
    "sha256=" +
    crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.text();
    const signatureOk = await verifyMetaSignature(request, rawBody);
    if (!signatureOk) {
      return Response.json(
        { ok: false, error: "Invalid webhook signature" },
        { status: 401 }
      );
    }

    let payload: WhatsAppWebhookBody;
    try {
      payload = JSON.parse(rawBody) as WhatsAppWebhookBody;
    } catch {
      // Malformed body: Meta should not retry this.
      return Response.json(
        { ok: false, error: "Invalid WhatsApp webhook payload" },
        { status: 400 }
      );
    }

    const processed: Array<{
      from: string;
      role: string;
      intent: string;
      cloudReplied: boolean;
      duplicate?: boolean;
    }> = [];
    const statusUpdates: Array<{ id: string; status: string; updated: boolean }> = [];

    // Resolve the workspace once. One WhatsApp business number per deployment,
    // so the primary workspace is the correct owner for inbound traffic.
    const fallbackAgencyId = await withDatabaseReady(() => resolvePrimaryAgencyId());

    const entries = Array.isArray(payload.entry) ? payload.entry : [];
    for (const entry of entries) {
      const changes = Array.isArray(entry.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change.value;

        // ---- 1. Delivery status callbacks --------------------------------
        const statuses = Array.isArray(value?.statuses) ? value.statuses : [];
        for (const statusEvent of statuses) {
          const waMessageId = (statusEvent.id ?? "").trim();
          const nextStatus = (statusEvent.status ?? "").trim();
          if (!waMessageId || !isWhatsAppStatus(nextStatus)) continue;

          const owner = await withDatabaseReady(() =>
            findAgencyForWaMessage(waMessageId)
          );
          const agencyId = owner?.agencyId ?? fallbackAgencyId;
          const errorText = (statusEvent.errors ?? [])
            .map((e) => e.title || e.message || "")
            .filter(Boolean)
            .join("; ");

          const applied = await withDatabaseReady(() =>
            advanceWhatsAppStatus({
              agencyId,
              waMessageId,
              status: nextStatus,
              error: errorText,
              recipientPhone: statusEvent.recipient_id ?? "",
            })
          );
          statusUpdates.push({
            id: waMessageId,
            status: nextStatus,
            updated: applied.updated,
          });
        }

        // ---- 2. Inbound messages -----------------------------------------
        const messages = Array.isArray(value?.messages) ? value.messages : [];
        for (const msg of messages) {
          const from = (msg.from ?? "").trim();
          const bodyText = msg.text?.body?.trim() ?? "";
          const waMessageId = (msg.id ?? "").trim();
          if (!from || !bodyText) continue;

          // Dedup before doing any work: Meta retries aggressively and an AI
          // reply is not something we want to send twice.
          const logged = await withDatabaseReady(() =>
            recordWhatsAppMessage({
              agencyId: fallbackAgencyId,
              direction: "inbound",
              waMessageId,
              relatedType: "chat",
              recipientPhone: toWhatsAppMsisdn(from) || from,
              bodyPreview: bodyText,
              status: "delivered",
              provider: "webhook",
            })
          );

          if (logged.duplicate) {
            processed.push({
              from,
              role: "duplicate",
              intent: "ignored_retry",
              cloudReplied: false,
              duplicate: true,
            });
            continue;
          }

          const aiResult = await withDatabaseReady(() =>
            processWhatsAppAiChat({
              senderPhone: from,
              message: bodyText,
              channel: "webhook",
              whatsappMessageId: waMessageId,
            })
          );

          const reply = await sendWhatsAppText({
            agencyId: fallbackAgencyId,
            to: from,
            body: aiResult.reply,
            relatedType: "chat",
            relatedId: logged.id,
            templateName: "ai_reply",
          }).catch(() => ({
            status: "failed" as const,
            waMessageId: "",
            logId: "",
            error: "send failed",
            provider: "cloud" as const,
            waLinkTo: "",
          }));

          processed.push({
            from,
            role: aiResult.verifiedRole,
            intent: aiResult.intent,
            cloudReplied: reply.status === "sent",
          });
        }
      }
    }

    return Response.json({ ok: true, processed, statusUpdates });
  } catch (error) {
    // Anything after parsing (database, AI, send) is transient: 500 makes Meta
    // retry, and the wa_message_id dedup makes the retry safe.
    console.error("[POST /api/whatsapp/webhook] Error:", error);
    return Response.json(
      { ok: false, error: "Temporary failure processing WhatsApp event" },
      { status: 500 }
    );
  }
}
