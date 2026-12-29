/**
 * Shared WhatsApp Cloud API webhook handler.
 *
 * Two entry points use it:
 *   POST /api/whatsapp/webhook        — the platform's own callback (legacy URL).
 *   POST /api/whatsapp/webhook/[key]  — an agency's own callback URL.
 *
 * ROUTING RULE: an inbound event is attributed to the agency that owns the
 * `phone_number_id` (or WABA id) it arrived on, cross-checked against the
 * routing key in the URL. There is no "first agency" fallback: an event for a
 * number no agency has connected is acknowledged and dropped, so Meta stops
 * retrying and no agency ever receives another agency's messages.
 */
import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { markPortalLinkUndelivered } from "./portal-link-delivery";
import { processWhatsAppAiChat } from "./whatsapp-ai";
import {
  advanceWhatsAppStatus,
  findAgencyForWaMessage,
  isUniqueViolation,
  isWhatsAppStatus,
  recordWhatsAppMessage,
} from "./whatsapp-log";
import { sendWhatsAppText } from "./whatsapp-send";
import { dispatchWhatsApp } from "./whatsapp-dispatch";
import {
  buildLandlordPortfolioSummary,
  findLandlordByPhone,
  formatLandlordPortfolioMessage,
} from "./landlord-portfolio";
import { toWhatsAppMsisdn } from "./phone";
import { decryptSecret } from "./whatsapp-crypto";
import {
  connectionAcceptsInbound,
  loadConnection,
  resolveInboundAgency,
  touchConnectionEvent,
  verifySignatureWithSecret,
  type InboundRoute,
} from "./whatsapp-connection";
import {
  decideInboundAutomation,
  loadAutomationRules,
  readOptOutState,
  recordOptOutState,
} from "./whatsapp-automation";
import { isPromoStopKeyword } from "@/lib/notifications/preferences";
import { applyWhatsAppPromoOptOut } from "@/lib/notifications/dispatch";

export const dynamic = "force-dynamic";

interface WhatsAppWebhookBody {
  entry?: Array<{
    id?: string;
    changes?: Array<{
      value?: {
        metadata?: { phone_number_id?: string; display_phone_number?: string };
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

interface ProcessedMessage {
  from: string;
  agencyId: string;
  role: string;
  intent: string;
  automation: string;
  cloudReplied: boolean;
  duplicate?: boolean;
}

/**
 * Verifies `X-Hub-Signature-256`.
 *
 * Preference order: the agency's own app secret → the deployment's
 * `WHATSAPP_APP_SECRET`. When neither exists the callback stays usable for
 * existing deployments but the gap is logged.
 */
async function verifySignature(
  request: NextRequest,
  rawBody: string,
  agencyId: string
): Promise<boolean> {
  const header = request.headers.get("x-hub-signature-256") ?? "";
  const connection = agencyId
    ? await loadConnection(agencyId).catch(() => null)
    : null;
  const agencySecret = decryptSecret(connection?.appSecretEnc);
  if (agencySecret) {
    return verifySignatureWithSecret(rawBody, header, agencySecret);
  }
  const platformSecret = process.env.WHATSAPP_APP_SECRET?.trim() ?? "";
  if (platformSecret) {
    return verifySignatureWithSecret(rawBody, header, platformSecret);
  }
  console.warn(
    "[WhatsApp Webhook] No app secret stored for this connection and WHATSAPP_APP_SECRET is unset — payload signature was not verified."
  );
  return true;
}

/**
 * Finds the agency for one change block.
 *
 * The URL routing key (when present) is authoritative, and the event's
 * `phone_number_id` must agree with the connection behind that key.
 */
async function routeChange(input: {
  routingKey: string;
  wabaId: string;
  phoneNumberId: string;
}): Promise<{ route: InboundRoute | null; reason: string }> {
  const { routingKey, wabaId, phoneNumberId } = input;

  if (routingKey) {
    const byKey = await resolveInboundAgency({ routingKey });
    if (!byKey) return { route: null, reason: "unknown_routing_key" };
    if (!byKey.connectionId) {
      return { route: null, reason: "routing_key_without_connection" };
    }
    const connection = await loadConnection(byKey.agencyId).catch(() => null);
    if (!connection) return { route: null, reason: "unknown_routing_key" };
    if (
      phoneNumberId &&
      connection.phoneNumberId &&
      connection.phoneNumberId !== phoneNumberId
    ) {
      return { route: null, reason: "phone_number_mismatch" };
    }
    return { route: byKey, reason: "" };
  }

  const route = await resolveInboundAgency({ phoneNumberId, wabaId });
  if (!route) return { route: null, reason: "unknown_number" };
  return { route, reason: "" };
}

export async function handleWhatsAppWebhook(
  request: NextRequest,
  options: { routingKey?: string } = {}
): Promise<Response> {
  try {
    const rawBody = await request.text();

    let payload: WhatsAppWebhookBody;
    try {
      payload = JSON.parse(rawBody) as WhatsAppWebhookBody;
    } catch {
      return Response.json(
        { ok: false, error: "Invalid WhatsApp webhook payload" },
        { status: 400 }
      );
    }

    const routingKey = (options.routingKey ?? "").trim();
    const processed: ProcessedMessage[] = [];
    const statusUpdates: Array<{
      id: string;
      status: string;
      updated: boolean;
      agencyId: string;
    }> = [];
    const ignored: Array<{ reason: string; phoneNumberId: string }> = [];
    const verifiedAgencies = new Set<string>();

    const entries = Array.isArray(payload.entry) ? payload.entry : [];
    for (const entry of entries) {
      const wabaId = (entry.id ?? "").trim();
      const changes = Array.isArray(entry.changes) ? entry.changes : [];

      for (const change of changes) {
        const value = change.value;
        const phoneNumberId = (value?.metadata?.phone_number_id ?? "").trim();

        const { route, reason } = await withDatabaseReady(() =>
          routeChange({ routingKey, wabaId, phoneNumberId })
        );

        if (!route) {
          ignored.push({ reason, phoneNumberId });
          continue;
        }

        const accepts = await withDatabaseReady(() =>
          connectionAcceptsInbound(route)
        );
        if (!accepts) {
          ignored.push({ reason: "connection_inactive", phoneNumberId });
          continue;
        }

        if (!verifiedAgencies.has(route.agencyId)) {
          const ok = await verifySignature(request, rawBody, route.agencyId);
          if (!ok) {
            return Response.json(
              { ok: false, error: "Invalid webhook signature" },
              { status: 401 }
            );
          }
          verifiedAgencies.add(route.agencyId);
        }

        const agencyId = route.agencyId;

        const statuses = Array.isArray(value?.statuses) ? value.statuses : [];
        for (const statusEvent of statuses) {
          const waMessageId = (statusEvent.id ?? "").trim();
          const nextStatus = (statusEvent.status ?? "").trim();
          if (!waMessageId || !isWhatsAppStatus(nextStatus)) continue;

          try {
            const owner = await withDatabaseReady(() =>
              findAgencyForWaMessage(waMessageId)
            );
            if (owner && owner.agencyId !== agencyId) {
              statusUpdates.push({
                id: waMessageId,
                status: nextStatus,
                updated: false,
                agencyId,
              });
              continue;
            }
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
            if (nextStatus === "failed") {
              await markPortalLinkUndelivered(agencyId, waMessageId, errorText);
            }
            statusUpdates.push({
              id: waMessageId,
              status: nextStatus,
              updated: applied.updated,
              agencyId,
            });
          } catch (statusError) {
            if (!isUniqueViolation(statusError)) throw statusError;
            statusUpdates.push({
              id: waMessageId,
              status: nextStatus,
              updated: false,
              agencyId,
            });
          }
        }

        const messages = Array.isArray(value?.messages) ? value.messages : [];
        for (const msg of messages) {
          const from = (msg.from ?? "").trim();
          const bodyText = msg.text?.body?.trim() ?? "";
          const waMessageId = (msg.id ?? "").trim();
          if (!from || !bodyText) continue;

          const logged = await withDatabaseReady(() =>
            recordWhatsAppMessage({
              agencyId,
              direction: "inbound",
              waMessageId,
              relatedType: "chat",
              recipientPhone: toWhatsAppMsisdn(from) || from,
              bodyPreview: bodyText,
              status: "delivered",
              provider: "webhook",
            })
          ).catch((recordError) => {
            if (!isUniqueViolation(recordError)) throw recordError;
            return { id: "", duplicate: true };
          });

          if (logged.duplicate) {
            processed.push({
              from,
              agencyId,
              role: "duplicate",
              intent: "ignored_retry",
              automation: "duplicate",
              cloudReplied: false,
              duplicate: true,
            });
            continue;
          }

          if (isPromoStopKeyword(bodyText)) {
            const promoOptOut = await withDatabaseReady(() =>
              applyWhatsAppPromoOptOut(from)
            ).catch(() => null);
            await withDatabaseReady(() =>
              recordOptOutState({
                agencyId,
                phone: from,
                state: "opt_out",
                reason: `Promotional STOP: ${bodyText.slice(0, 40)}`,
                source: "webhook",
              })
            ).catch(() => undefined);
            const confirmation = promoOptOut?.optedOut
              ? "You have been unsubscribed from Ambua Nest Realty promotional broadcasts. You will no longer receive marketing alerts. Listing alerts you explicitly booked (e.g. viewing confirmations) continue. For any help, call the desk on 0722712935."
              : "STOP received. You are not on any promotional broadcast list, and you will not be added. For any help, call the desk on 0722712935.";
            await sendWhatsAppText({
              agencyId,
              to: from,
              body: confirmation,
              relatedType: "chat",
              relatedId: logged.id,
              allowOptOutReply: true,
            }).catch(() => undefined);
            processed.push({
              from,
              agencyId,
              role: "recipient",
              intent: "promo_opt_out",
              automation: "promo_stop",
              cloudReplied: true,
            });
            await withDatabaseReady(() => touchConnectionEvent(route.connectionId));
            continue;
          }

          const landlord = await withDatabaseReady(() =>
            findLandlordByPhone(agencyId, from)
          );
          if (landlord) {
            const summary = await withDatabaseReady(() =>
              buildLandlordPortfolioSummary(agencyId, landlord)
            );
            const portalUrl = summary.portalToken
              ? `${request.nextUrl.origin}/portal/landlord/${summary.portalToken}`
              : "";
            const body = formatLandlordPortfolioMessage({ summary, portalUrl });
            const digest = await dispatchWhatsApp({
              agencyId,
              to: from,
              body,
              idempotencyKey: `landlord-portfolio:${waMessageId}`,
              urgent: true,
            });
            processed.push({
              from,
              agencyId,
              role: "landlord",
              intent: "portfolio_update",
              automation: "landlord_portfolio",
              cloudReplied: digest.outcome === "sent",
            });
            await withDatabaseReady(() => touchConnectionEvent(route.connectionId));
            continue;
          }

          const rules = await withDatabaseReady(() =>
            loadAutomationRules(agencyId)
          );
          const optOutState = await withDatabaseReady(() =>
            readOptOutState(agencyId, from)
          );
          const decision = decideInboundAutomation({
            rules,
            body: bodyText,
            alreadyOptedOut: optOutState.optedOut,
          });

          if (decision.action === "opt_out") {
            await withDatabaseReady(() =>
              recordOptOutState({
                agencyId,
                phone: from,
                state: "opt_out",
                reason: `Keyword: ${bodyText.slice(0, 40)}`,
                source: "webhook",
              })
            );
          }

          if (decision.action === "opted_out" || decision.action === "disabled") {
            processed.push({
              from,
              agencyId,
              role: "recipient",
              intent: "no_auto_reply",
              automation: decision.action,
              cloudReplied: false,
            });
            await withDatabaseReady(() => touchConnectionEvent(route.connectionId));
            continue;
          }

          let reply = decision.reply;
          let intent: string = decision.action;
          let roleLabel = "recipient";
          if (decision.action === "ai") {
            const ai = await withDatabaseReady(() =>
              processWhatsAppAiChat({
                senderPhone: from,
                message: bodyText,
                channel: "webhook",
                agencyId,
                whatsappMessageId: waMessageId,
              })
            ).catch(() => null);
            if (ai?.reply) {
              reply = ai.reply;
              roleLabel = ai.verifiedRole || "recipient";
            } else {
              reply = rules.fallbackText;
              intent = "fallback";
            }
          }

          if (!reply) {
            processed.push({
              from,
              agencyId,
              role: roleLabel,
              intent: "no_auto_reply",
              automation: decision.action,
              cloudReplied: false,
            });
            await withDatabaseReady(() => touchConnectionEvent(route.connectionId));
            continue;
          }

          const sent = await sendWhatsAppText({
            agencyId,
            to: from,
            body: reply,
            relatedType: "chat",
            relatedId: logged.id,
            templateName: intent === "fallback" ? "" : "ai_reply",
            allowOptOutReply: decision.action === "opt_out",
          }).catch(() => ({ status: "failed" as const }));

          processed.push({
            from,
            agencyId,
            role: roleLabel,
            intent,
            automation: decision.action,
            cloudReplied: sent.status === "sent",
          });

          await withDatabaseReady(() => touchConnectionEvent(route.connectionId));
        }
      }
    }

    if (!processed.length && !statusUpdates.length && ignored.length) {
      console.warn(
        "[WhatsApp Webhook] Ignored event(s):",
        ignored.map((i) => `${i.phoneNumberId || "(no number id)"}:${i.reason}`).join(", ")
      );
      return Response.json({ ok: true, ignored, processed, statusUpdates });
    }

    return Response.json({ ok: true, processed, statusUpdates, ignored });
  } catch (error) {
    if (isUniqueViolation(error)) {
      console.warn(
        "[WhatsApp Webhook] Duplicate delivery detected — acknowledged without processing."
      );
      return Response.json({ ok: true, duplicate: true });
    }
    console.error("[WhatsApp Webhook] Error:", error);
    return Response.json(
      { ok: false, error: "Temporary failure processing WhatsApp event" },
      { status: 500 }
    );
  }
}

/**
 * GET handshake for `hub.challenge`.
 *
 * Accepts the agency's verify token when a routing key is present, or the
 * deployment's `WHATSAPP_VERIFY_TOKEN` (with trimmed input to avoid hidden
 * whitespace/encoding mismatches).
 */
export async function handleWhatsAppVerification(
  request: NextRequest,
  options: { routingKey?: string } = {}
): Promise<Response> {
  const sp = request.nextUrl.searchParams;
  const mode = (sp.get("hub.mode") ?? "").trim();
  const token = (sp.get("hub.verify_token") ?? "").trim();
  const challenge = (sp.get("hub.challenge") ?? "").trim();

  const routingKey = (options.routingKey ?? "").trim();
  const expected = new Set<string>();

  if (routingKey) {
    const route = await withDatabaseReady(() =>
      resolveInboundAgency({ routingKey })
    ).catch(() => null);
    if (!route) {
      return Response.json(
        { ok: false, error: "Unknown WhatsApp callback URL." },
        { status: 404 }
      );
    }
    const connection = await loadConnection(route.agencyId).catch(() => null);
    const agencyToken = decryptSecret(connection?.verifyTokenEnc)?.trim() ?? "";
    if (agencyToken) expected.add(agencyToken);
  }

  const platformToken = process.env.WHATSAPP_VERIFY_TOKEN?.trim() ?? "";
  if (!platformToken && expected.size === 0 && process.env.NODE_ENV === "production") {
    console.error(
      "[WhatsApp Webhook] No verify token is configured; verification refused."
    );
    return Response.json(
      { ok: false, error: "Webhook is not configured for this deployment." },
      { status: 503 }
    );
  }
  if (platformToken) expected.add(platformToken);
  if (expected.size === 0) expected.add("ambua-nest-verify");

  if (mode === "subscribe" && challenge && expected.has(token)) {
    return new Response(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  }

  console.error("[WA Verify Debug]", {
    hasPlatformToken: Boolean(platformToken),
    platformLen: platformToken.length,
    tokenLen: token.length,
    expectedSizes: expected.size,
  });

  return Response.json(
    { ok: false, error: "Webhook verification failed (invalid hub.verify_token)." },
    { status: 403 }
  );
}
