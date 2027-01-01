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
  asksForAccountData,
  isAgencySandboxOnly,
  resolveInboundChannel,
  sandboxChannelNotice,
} from "./whatsapp-channels";
import { resolvePhoneResolution } from "./assistant/identity";
import { loadAssistantBranding } from "./assistant/branding-server";
import { deskContactPhrase } from "./assistant/branding";
import {
  decideOtpStepUp,
  issueWhatsAppOtpChallenge,
  looksLikeOtpCode,
  normalizePhoneE164,
  verifyWhatsAppOtpChallenge,
  whatsappOtpConfigured,
} from "./whatsapp-otp";
import {
  decideInboundAutomation,
  loadAutomationRules,
  readOptOutState,
  recordOptOutState,
} from "./whatsapp-automation";
import { isPromoStopKeyword } from "@/lib/notifications/preferences";
import { applyWhatsAppPromoOptOut } from "@/lib/notifications/dispatch";
import {
  evaluateVerifyHandshake,
  formatVerifyDebugLine,
} from "./whatsapp-verify";

export const dynamic = "force-dynamic";

interface WhatsAppWebhookBody {
  entry?: Array<{
    id?: string;
    changes?: Array<{
      value?: {
        metadata?: { phone_number_id?: string; display_phone_number?: string };
        contacts?: Array<{
          wa_id?: string;
          user_id?: string;
          bsuid?: string;
        }>;
        messages?: Array<{
          id?: string;
          from?: string;
          type?: string;
          text?: { body?: string };
          /** Meta Business-Scoped User ID when supplied. */
          from_user_id?: string;
          bsuid?: string;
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
  /**
   * FAIL CLOSED in production. Without a secret there is no way to prove Meta
   * sent this payload, so an unsigned callback would let anyone inject events
   * into an agency's log (and, on the AI path, into its outbox). Development
   * keeps the permissive behaviour so a local sandbox can be pointed at the
   * route without a Meta app, and the gap is logged loudly either way.
   */
  const production = process.env.NODE_ENV === "production";
  console.warn(
    `[WhatsApp Webhook] No app secret stored for this connection and WHATSAPP_APP_SECRET is unset — payload signature was not verified.${
      production ? " Refusing the event in production." : ""
    }`
  );
  return !production;
}

interface RoutedChange {
  route: InboundRoute | null;
  /** TRUE when the resolved Meta channel is sandbox-only. */
  sandboxOnly: boolean;
  channelId: string;
  reason: string;
}

/**
 * Finds the agency for one change block — STRICTLY.
 *
 * Order:
 *   1. `agency_whatsapp_channels` by `phone_number_id` (globally unique), then
 *      `waba_id`. A matching row settles the agency; nothing else is consulted.
 *   2. The legacy per-agency `whatsapp_connections` row (same keys), so
 *      deployments that predate migration 0037 keep working.
 *   3. The unguessable routing key from the callback URL, cross-checked against
 *      the event's own `phone_number_id`.
 *
 * Anything else is dropped (`unknown_number`, `unknown_channel`, …) and
 * acknowledged. There is no "first agency", no environment fallback and no
 * reuse of another workspace's number or token.
 */
async function routeChange(input: {
  routingKey: string;
  wabaId: string;
  phoneNumberId: string;
}): Promise<RoutedChange> {
  const { routingKey, wabaId, phoneNumberId } = input;

  if (routingKey) {
    const byKey = await resolveInboundAgency({ routingKey });
    if (!byKey) return { route: null, sandboxOnly: false, channelId: "", reason: "unknown_routing_key" };
    if (!byKey.connectionId) {
      return {
        route: null,
        sandboxOnly: false,
        channelId: "",
        reason: "routing_key_without_connection",
      };
    }
    const connection = await loadConnection(byKey.agencyId).catch(() => null);
    if (!connection) {
      return { route: null, sandboxOnly: false, channelId: "", reason: "unknown_routing_key" };
    }
    if (
      phoneNumberId &&
      connection.phoneNumberId &&
      connection.phoneNumberId !== phoneNumberId
    ) {
      return { route: null, sandboxOnly: false, channelId: "", reason: "phone_number_mismatch" };
    }
    /**
     * A routing-key agency may ALSO keep channel rows (migration 0037). The
     * sandbox flag has to travel with the route either way, or a sandbox
     * number could deliver a live invoice through the legacy URL.
     */
    const legacySandbox = await isAgencySandboxOnly(byKey.agencyId).catch(() => false);
    return { route: byKey, sandboxOnly: legacySandbox, channelId: "", reason: "" };
  }

  // 1. The sanitised per-agency channel table (migration 0037).
  const byChannel = await resolveInboundChannel({ phoneNumberId, wabaId });
  if (byChannel.match) {
    return {
      route: {
        agencyId: byChannel.match.agencyId,
        /**
         * Deliberately empty: `connectionAcceptsInbound` and
         * `touchConnectionEvent` operate on the legacy `whatsapp_connections`
         * ids. The channel row has already been validated (active + readable
         * token) by `resolveInboundChannel`, and the channel id is returned
         * separately for logging.
         */
        connectionId: "",
        source: "connection",
        status: "connected",
      },
      sandboxOnly: byChannel.match.isSandboxOnly,
      channelId: byChannel.match.channelId,
      reason: "",
    };
  }

  // 2. The legacy per-agency connection row.
  const route = await resolveInboundAgency({ phoneNumberId, wabaId });
  if (!route) {
    return {
      route: null,
      sandboxOnly: false,
      channelId: "",
      reason: byChannel.reason === "inactive_channel" ? "channel_inactive" : "unknown_number",
    };
  }
  return { route, sandboxOnly: false, channelId: "", reason: "" };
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

        const { route, reason, sandboxOnly } = await withDatabaseReady(() =>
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
            /**
             * The STOP confirmation speaks as the workspace that received it.
             * Hard-coding the platform's name and desk line here would brand
             * another agency's opt-out message as Ambua Nest Realty.
             */
            const stopBranding = await withDatabaseReady(() =>
              // Strict: a workspace whose row vanished must not borrow the
              // platform's name for its opt-out confirmation.
              loadAssistantBranding(agencyId, { strict: true })
            ).catch(() => null);
            const stopAgency = stopBranding?.agencyName || "this agency";
            const stopDesk = stopBranding
              ? deskContactPhrase(stopBranding)
              : "contact the office";
            const confirmation = promoOptOut?.optedOut
              ? `You have been unsubscribed from ${stopAgency} promotional broadcasts. You will no longer receive marketing alerts. Listing alerts you explicitly booked (e.g. viewing confirmations) continue. For any help, ${stopDesk}.`
              : `STOP received. You are not on any ${stopAgency} promotional broadcast list, and you will not be added. For any help, ${stopDesk}.`;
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

          /**
           * ── Channel identity, sandbox gate and OTP step-up ──────────────
           *
           * The agency was already resolved from the Meta channel, so every
           * decision below is confined to that workspace: tenant matching,
           * OTP issuance, branding and the outbound credentials.
           */
          const contact = Array.isArray(value?.contacts)
            ? value.contacts.find((c) => (c.wa_id ?? "") === from)
            : undefined;
          const bsuid =
            (msg.bsuid ?? msg.from_user_id ?? contact?.bsuid ?? contact?.user_id ?? "").trim();
          const phoneE164 = normalizePhoneE164(from);
          const otpConfigured = whatsappOtpConfigured();

          /** Sends one short English reply and counts the turn as handled. */
          const replyAndContinue = async (input: {
            text: string;
            intent: string;
            role?: string;
            kind?: "chat" | "otp";
          }) => {
            const sent = await sendWhatsAppText({
              agencyId,
              to: from,
              body: input.text,
              relatedType: "chat",
              relatedId: logged.id,
              allowOptOutReply: false,
              kind: input.kind ?? "chat",
            }).catch(() => ({ status: "failed" as const }));
            processed.push({
              from,
              agencyId,
              role: input.role ?? "recipient",
              intent: input.intent,
              automation: "identity_gate",
              cloudReplied: sent.status === "sent",
            });
            await withDatabaseReady(() => touchConnectionEvent(route.connectionId));
          };

          /**
           * SANDBOX GATE — a sandbox-only channel may answer a plain question
           * (so the operator can see the desk working) but it must never quote
           * a balance, invoice, receipt or payout. Nothing financial leaves.
           */
          if (sandboxOnly && asksForAccountData(bodyText)) {
            await replyAndContinue({
              text: sandboxChannelNotice(),
              intent: "sandbox_blocked",
            });
            continue;
          }

          /**
           * OTP STEP-UP — a 4-digit reply to a pending challenge is verified
           * here, before the message can reach any account-aware code path. A
           * 4-digit message with no pending challenge falls through untouched
           * (it may simply be a rent amount).
           */
          if (phoneE164 && looksLikeOtpCode(bodyText) && otpConfigured) {
            const verified = await withDatabaseReady(() =>
              verifyWhatsAppOtpChallenge({
                agencyId,
                phoneE164,
                code: bodyText,
              })
            ).catch(() => null);

            if (verified && verified.outcome !== "no_challenge") {
              if (verified.outcome === "verified") {
                await replyAndContinue({
                  text: verified.tenantId
                    ? "Thank you — your number is verified. You can now ask me about your own invoice, balance or receipt."
                    : "Thank you — your number is confirmed. I still cannot see a tenancy linked to it, so please contact the office and the team will link your account.",
                  intent: "otp_verified",
                  role: verified.tenantId ? "tenant" : "recipient",
                });
                continue;
              }
              if (verified.outcome === "invalid") {
                await replyAndContinue({
                  text:
                    verified.attemptsLeft > 0
                      ? `That code is not correct. You have ${verified.attemptsLeft} attempt${verified.attemptsLeft === 1 ? "" : "s"} left.`
                      : "That code is not correct, and the attempt limit has been reached. Please ask me for a new code.",
                  intent: "otp_invalid",
                });
                continue;
              }
              if (verified.outcome === "locked") {
                await replyAndContinue({
                  text: "Too many incorrect attempts, so I have closed that code. Please ask me for a new one.",
                  intent: "otp_locked",
                });
                continue;
              }
              if (verified.outcome === "expired") {
                await replyAndContinue({
                  text: "That code has expired. Please ask me for a fresh one.",
                  intent: "otp_expired",
                });
                continue;
              }
            }
          }

          /**
           * Unlinked or ambiguous senders asking about money are stepped up
           * instead of being answered. Everything stays inside `agencyId`: the
           * challenge is bound to (agency, phone, tenant) and never crosses a
           * workspace.
           */
          const resolution = await withDatabaseReady(() =>
            resolvePhoneResolution({ phone: from, bsuid, agencyId })
          ).catch(() => null);

          if (resolution && asksForAccountData(bodyText)) {
            const stepUp = decideOtpStepUp({
              verified: resolution.identity.verified,
              role: resolution.identity.role,
              tenantId: resolution.identity.tenantId,
              matchCount: resolution.tenantMatchCount,
              staffMatched: resolution.staffMatched,
              otpConfigured,
              sandboxOnly,
            });

            if (stepUp.action === "deny") {
              await replyAndContinue({
                text: stepUp.message,
                intent: `identity_denied_${stepUp.reason}`,
              });
              continue;
            }

            if (stepUp.action === "step_up") {
              const issued = phoneE164
                ? await withDatabaseReady(() =>
                    issueWhatsAppOtpChallenge({
                      agencyId,
                      phoneE164,
                      tenantId: "",
                    })
                  ).catch(() => null)
                : null;

              if (issued?.ok) {
                /**
                 * The code goes out FIRST. The desk only claims "I have sent a
                 * 4-digit code" once Meta has actually accepted the message —
                 * if the Graph API call errors (e.g. #100 Invalid parameter) or
                 * the message is not enqueued, the desk says it could not send
                 * instead of promising a code that never arrived.
                 *
                 * The one-time code is never written to the delivery-log preview
                 * or persisted as a retryable queue payload; the redacted
                 * preview keeps the secret out of logs while the real body is
                 * handed only to Meta.
                 */
                const codeSent = await sendWhatsAppText({
                  agencyId,
                  to: from,
                  body: `Your verification code is ${issued.code}. It expires in 10 minutes. If you did not request it, please ignore this message.`,
                  bodyPreview: "[verification code — redacted]",
                  relatedType: "chat",
                  relatedId: logged.id,
                  kind: "otp",
                  skipQueue: true,
                }).catch(() => null);
                const codeDelivered = codeSent?.status === "sent";
                await replyAndContinue({
                  text: codeDelivered
                    ? `${stepUp.message} The code expires in 10 minutes.`
                    : "I was not able to send the verification code to this number just now. Please contact the office and the team will help you directly.",
                  intent: codeDelivered
                    ? `otp_step_up_${stepUp.reason}`
                    : "otp_send_failed",
                });
                await withDatabaseReady(() => touchConnectionEvent(route.connectionId));
                continue;
              }

              await replyAndContinue({
                text:
                  issued?.reason === "rate_limited"
                    ? "You have requested a few codes already. Please wait ten minutes and try again, or contact the office directly."
                    : "I am not able to verify this number right now. Please contact the office and the team will help you directly.",
                intent: "otp_unavailable",
              });
              continue;
            }
          }

          const landlord = await withDatabaseReady(() =>
            findLandlordByPhone(agencyId, from)
          );
          if (landlord && sandboxOnly) {
            await replyAndContinue({
              text: sandboxChannelNotice(),
              intent: "sandbox_blocked",
              role: "landlord",
            });
            continue;
          }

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
                bsuid,
                sandboxOnly,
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
 * With a routing key the agency's own verify token is accepted (falling back to
 * the deployment token), so an external agency can paste its callback URL into
 * Meta without sharing Ambua Nest's secret.
 *
 * The comparison itself lives in `whatsapp-verify.ts` so this route, the
 * `/api/webhooks/whatsapp` alias and the token shown in Settings all agree. A
 * trailing newline, wrapping quotes, a non-breaking space or a BOM pasted into
 * the host's environment variable used to make a "correctly set" token compare
 * unequal and return a phantom 403.
 */
export async function handleWhatsAppVerification(
  request: NextRequest,
  options: { routingKey?: string } = {}
): Promise<Response> {
  const sp = request.nextUrl.searchParams;
  const routingKey = (options.routingKey ?? "").trim();

  const agencyTokens: string[] = [];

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
    const agencyToken = decryptSecret(connection?.verifyTokenEnc);
    if (agencyToken) agencyTokens.push(agencyToken);
  }

  const result = evaluateVerifyHandshake(sp, {
    agencyTokens,
    // Never fall back to a guessable shared secret in production.
    allowLegacyFallback: process.env.NODE_ENV !== "production",
  });

  // One log-safe line per attempt: outcome, mode, and a length + truncated
  // SHA-256 of both sides. Never the token itself.
  const debugLine = formatVerifyDebugLine(result);

  if (result.ok) {
    console.info(debugLine);
    return new Response(result.challenge ?? "", {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  if (result.reason === "not_configured") {
    console.error(
      "[WhatsApp Webhook] No verify token is configured; verification refused.",
      debugLine
    );
    return Response.json(
      { ok: false, error: "Webhook is not configured for this deployment." },
      { status: 503 }
    );
  }

  console.error(debugLine);
  return Response.json(
    { ok: false, error: "Webhook verification failed (invalid hub.verify_token)." },
    { status: 403 }
  );
}
