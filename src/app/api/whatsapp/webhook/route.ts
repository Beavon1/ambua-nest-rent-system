import crypto from "crypto";
import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { processWhatsAppAiChat } from "@/lib/whatsapp-ai";

export const dynamic = "force-dynamic";

/**
 * Meta WhatsApp Business Cloud API Webhook Verification (GET)
 * Set WHATSAPP_VERIFY_TOKEN in Render Environment Variables.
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
    {
      ok: false,
      error: "Webhook verification failed (invalid hub.verify_token).",
    },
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
      };
    }>;
  }>;
}

/**
 * Meta WhatsApp Business Cloud API Inbound Message Webhook (POST)
 */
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
    const payload = JSON.parse(rawBody) as WhatsAppWebhookBody;
    const processed: Array<{
      from: string;
      role: string;
      intent: string;
      cloudReplied: boolean;
    }> = [];

    const accessToken = process.env.WHATSAPP_CLOUD_ACCESS_TOKEN?.trim() || "";
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || "";
    const apiVersion = process.env.WHATSAPP_API_VERSION?.trim() || "v20.0";

    const entries = Array.isArray(payload.entry) ? payload.entry : [];
    for (const entry of entries) {
      const changes = Array.isArray(entry.changes) ? entry.changes : [];
      for (const change of changes) {
        const messages = Array.isArray(change.value?.messages)
          ? change.value?.messages
          : [];
        for (const msg of messages) {
          const from = (msg.from ?? "").trim();
          const bodyText = msg.text?.body?.trim() ?? "";
          if (!from || !bodyText) continue;

          const aiResult = await withDatabaseReady(() =>
            processWhatsAppAiChat({
              senderPhone: from,
              message: bodyText,
              channel: "webhook",
              whatsappMessageId: msg.id || "",
            })
          );

          let cloudReplied = false;
          if (accessToken && phoneNumberId) {
            try {
              const sendRes = await fetch(
                `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`,
                {
                  method: "POST",
                  headers: {
                    Authorization: `Bearer ${accessToken}`,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({
                    messaging_product: "whatsapp",
                    recipient_type: "individual",
                    to: from,
                    type: "text",
                    text: { preview_url: false, body: aiResult.reply },
                  }),
                }
              );
              cloudReplied = sendRes.ok;
            } catch (err) {
              console.error("[WhatsApp Webhook Reply] Error:", err);
            }
          }

          processed.push({
            from,
            role: aiResult.verifiedRole,
            intent: aiResult.intent,
            cloudReplied,
          });
        }
      }
    }

    return Response.json({ ok: true, processed });
  } catch (error) {
    console.error("[POST /api/whatsapp/webhook] Error:", error);
    return Response.json(
      { ok: false, error: "Invalid WhatsApp webhook payload" },
      { status: 400 }
    );
  }
}
