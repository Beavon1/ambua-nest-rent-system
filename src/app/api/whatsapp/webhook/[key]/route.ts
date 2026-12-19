import { NextRequest } from "next/server";
import {
  handleWhatsAppVerification,
  handleWhatsAppWebhook,
} from "@/lib/whatsapp-webhook-handler";

export const dynamic = "force-dynamic";

/**
 * Per-agency WhatsApp callback URL: `/api/whatsapp/webhook/<webhook_routing_key>`.
 *
 * The unguessable key identifies the agency, and every event is still
 * cross-checked against that agency's own `phone_number_id`, so a leaked key
 * cannot be used to deliver another agency's traffic here.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ key: string }> }
) {
  const { key } = await context.params;
  return handleWhatsAppVerification(request, { routingKey: key });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ key: string }> }
) {
  const { key } = await context.params;
  return handleWhatsAppWebhook(request, { routingKey: key });
}
