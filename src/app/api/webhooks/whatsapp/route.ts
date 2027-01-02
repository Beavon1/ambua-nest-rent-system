import { NextRequest, after } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { extractInboundTextMessages, processInboundWhatsAppMessage } from "@/lib/marketplace/matcher";
import { pgMatcherStore } from "@/lib/marketplace/server";
import { verifyHubSignature } from "@/lib/marketplace/whatsapp-signature";
import { evaluateVerifyHandshake, formatVerifyDebugLine } from "@/lib/whatsapp-verify";
import { cloudApiSender } from "@/lib/marketplace/whatsapp-reply";
import { PRIMARY_AGENT_PHONE, PUBLIC_SITE_URL } from "@/lib/marketplace/constants";
import { HOUSE_ALERT_DESK_PHONE, houseAlertCommandStatus } from "@/lib/marketplace/house-alerts";
import { setHouseAlertStatusByPhone } from "@/lib/marketplace/house-alert-server";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 256 * 1024;

/**
 * WhatsApp Cloud API auto-matcher webhook.
 *
 * GET  — Meta's subscription handshake (`hub.verify_token` / `hub.challenge`).
 * POST — every event is HMAC-SHA256 verified against `WHATSAPP_APP_SECRET`
 *        (fail closed: no secret ⇒ 503, bad signature ⇒ 401), ACKed with a
 *        fast 200, then processed after the response is flushed. Replays of
 *        the same `messages[].id` are absorbed by `whatsapp_inbound_log`.
 *
 * Point Meta's callback URL at `https://portal.ambuanestrealty.co.ke/api/webhooks/whatsapp`.
 */
export async function GET(request: NextRequest) {
  // Same evaluator as `/api/whatsapp/webhook`: both callback URLs must accept
  // the identical token set, or Meta verifies on one path and 403s on the other.
  const result = evaluateVerifyHandshake(request.nextUrl.searchParams, {
    allowLegacyFallback: process.env.NODE_ENV !== "production",
    production: process.env.NODE_ENV === "production",
  });
  const debugLine = formatVerifyDebugLine(result);
  if (!result.ok) {
    console.error(debugLine);
    const notConfigured = result.reason === "not_configured";
    return new Response(notConfigured ? "Webhook not configured" : "Forbidden", {
      status: notConfigured ? 503 : 403,
      headers: { "Cache-Control": "no-store" },
    });
  }
  console.info(debugLine);
  return new Response(result.challenge ?? "", {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function POST(request: NextRequest) {
  const appSecret = (process.env.WHATSAPP_APP_SECRET ?? "").trim();
  if (!appSecret) {
    console.error("[Marketplace WhatsApp] WHATSAPP_APP_SECRET is not set — refusing unsigned webhook traffic.");
    return Response.json({ error: "Webhook not configured" }, { status: 503 });
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return Response.json({ error: "Payload too large" }, { status: 413 });
  }
  if (!verifyHubSignature(rawBody, request.headers.get("x-hub-signature-256"), appSecret)) {
    return Response.json({ error: "Invalid signature" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if ((body as { object?: string } | null)?.object !== "whatsapp_business_account") {
    // Not a WhatsApp event — acknowledge so Meta does not retry.
    return Response.json({ ok: true, ignored: true });
  }

  const messages = extractInboundTextMessages(body);

  // Fast ACK: the matcher runs after the 200 is flushed.
  after(async () => {
    for (const message of messages) {
      try {
        const outcome = await withDatabaseReady(() =>
          processInboundWhatsAppMessage(message, {
            store: pgMatcherStore,
            sender: cloudApiSender,
            publicSiteUrl: process.env.PUBLIC_SITE_URL || PUBLIC_SITE_URL,
            helpdeskPhone: PRIMARY_AGENT_PHONE,
            controlReply: async (inbound) => {
              const status = houseAlertCommandStatus(inbound.text);
              if (!status || !await setHouseAlertStatusByPhone(inbound.fromPhone, status)) return null;
              return status === "unsubscribed" ? `You are unsubscribed from Ambua Nest Realty house-match alerts. Reply START to resume. Desk: ${HOUSE_ALERT_DESK_PHONE}.` : status === "paused" ? `Ambua Nest Realty house-match alerts paused. Reply START to resume. Desk: ${HOUSE_ALERT_DESK_PHONE}.` : `Ambua Nest Realty house-match alerts resumed. Reply STOP to unsubscribe. Desk: ${HOUSE_ALERT_DESK_PHONE}.`;
            },
          })
        );
        if (outcome.replyStatus === "failed") {
          console.warn(`[Marketplace WhatsApp] reply to ${message.fromPhone} failed: ${outcome.replyError}`);
        }
      } catch (error) {
        console.error("[Marketplace WhatsApp] processing error:", error instanceof Error ? error.message : error);
      }
    }
  });

  return Response.json({ ok: true, received: messages.length }, { headers: { "Cache-Control": "no-store" } });
}
