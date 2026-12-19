import { NextRequest } from "next/server";
import {
  handleWhatsAppVerification,
  handleWhatsAppWebhook,
} from "@/lib/whatsapp-webhook-handler";

export const dynamic = "force-dynamic";

/**
 * Meta WhatsApp Business Cloud API webhook (platform-level URL).
 *
 * GET  — subscription handshake (`hub.challenge`).
 * POST — inbound messages + delivery status callbacks.
 *
 * Routing is decided per event by `phone_number_id` / WABA id; there is no
 * "first agency" fallback. Agencies that want their own callback URL use
 * `/api/whatsapp/webhook/<routing-key>` instead.
 */
export async function GET(request: NextRequest) {
  return handleWhatsAppVerification(request);
}

export async function POST(request: NextRequest) {
  return handleWhatsAppWebhook(request);
}
