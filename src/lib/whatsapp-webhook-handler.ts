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
 *
 * ZURI UNIFIED FLOW (one number, six roles): after the channel is routed,
 * the sender's Kenyan MSISDN is matched inside that one workspace and a role
 * is resolved automatically — Platform Owner → Partner Agency Owner →
 * Landlord → Tenant → Verified Scout → Public House Hunter
 * (`whatsapp-zuri.ts`). A bare greeting gets that
 * role's menu (interactive buttons/list rows with a text fallback); a direct
 * free-text request is answered immediately by the role-scoped tooling
 * below. Phone matches that are ambiguous (several tenancies/roles on one
 * number) or unverified are stepped up with the existing OTP/link flow
 * before any account figure is shown. Short per-phone conversational state
 * (last listing/request codes, pending step, active role) lets follow-ups
 * like "book the second one" and "retry" resolve, and a human handoff is
 * acknowledged once without looping.
 *
 * Guardrails kept intact: the platform phone number ID, Graph API v21.0,
 * account ID, the Render memory flag and the DB bootstrap are untouched; no
 * log line here ever carries a token, an OTP code or a PII payload; and the
 * desk always speaks as the routed workspace (Ambua Nest Realty on the
 * platform number).
 */
import crypto from "crypto";
import { NextRequest } from "next/server";
import { and, eq, gt, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  agencyUsers,
  houseRequestClaims,
  houseRequestPhoneUnlocks,
  houseRequests,
  maintenanceRequests,
  marketplaceAgents,
  scoutLeadPenalties,
  systemNotifications,
  tenants,
} from "@/db/schema";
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
import {
  buildInteractiveButtonsPayload,
  buildInteractiveListPayload,
  sendWhatsAppInteractive,
  sendWhatsAppText,
} from "./whatsapp-send";
import { dispatchWhatsApp } from "./whatsapp-dispatch";
import {
  buildLandlordPortfolioSummary,
  findLandlordByPhone,
  formatLandlordPortfolioMessage,
} from "./landlord-portfolio";
import { samePhone, toWhatsAppMsisdn } from "./phone";
import { formatKES, getCurrentPeriod } from "./format";
import { getWorkspacePayload } from "./workspace-server";
import {
  buildAgentPortfolioReport,
  buildLandlordReport,
  buildTenantInvoiceReport,
  renderAgentReport,
  renderLandlordReport,
  renderTenantReport,
} from "./assistant/reports";
import { getPublicAssistantListings, type PublicAssistantUnit } from "./assistant/listings";
import { quoteViewingFee } from "./assistant/rate-card";
import {
  canScoutClaimRequest,
  computeClaimExpiry,
} from "./marketplace/request-unlock";
import { scoutAreaCondition } from "./marketplace/house-request-board";
import { sanitizePublicListingText } from "./marketplace/listing-copy";
import { createViewingBooking } from "./marketplace/viewing-bookings-server";
import { routeNewRepairTicket } from "./vendor-dispatch";
import {
  buildZuriMenu,
  classifyZuriIntent,
  extractListingCode,
  extractRequestCode,
  getWhatsAppConversationState,
  isDeicticFollowUp,
  isGreetingOrMenu,
  parseBudgetKes,
  parseOrdinalReference,
  resolveListingFromFollowUp,
  resolveNumericMenuIntent,
  resolveZuriRole,
  updateWhatsAppConversationState,
  ZURI_ROLE_LABELS,
  type ZuriIntent,
  type ZuriRole,
  type WhatsAppConversationState,
} from "./whatsapp-zuri";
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
import { PLATFORM_SEND_MONEY_PHONE, deskContactPhrase } from "./assistant/branding";
import {
  evaluateSubscription,
  loadAgencySubscription,
  PLATFORM_CONTACT_PHONE,
  SUSPENDED_MESSAGE,
} from "./tenant-guard";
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
          profile?: { name?: string };
        }>;
        messages?: Array<{
          id?: string;
          from?: string;
          type?: string;
          text?: { body?: string };
          /** Legacy/template quick-reply button tap. */
          button?: { payload?: string; text?: string };
          /** Interactive reply-button / list-row tap (Zuri menus). */
          interactive?: {
            type?: string;
            button_reply?: { id?: string; title?: string };
            list_reply?: { id?: string; title?: string };
          };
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

interface ZuriTenantMatch {
  id: string;
  fullName: string;
  unitNumber: string;
  plotId: string;
}

interface ZuriScoutMatch {
  id: string;
  fullName: string;
  verificationStatus: string;
  areas: string[];
}

interface ZuriMatches {
  role: ZuriRole;
  matchedRoles: ZuriRole[];
  needsLinkPrompt: boolean;
  /** Strict platform owner (flags/branding) vs any agency owner/staff owner. */
  isPlatformOwner: boolean;
  /** Owner of a partner (non-platform) agency — strictly own-agency scope. */
  isPartnerAgencyOwner: boolean;
  /** TRUE when the partner owner matched a shared agency desk phone. */
  partnerDeskPhoneMatch: boolean;
  isAgencyOwner: boolean;
  actorName: string;
  landlord: { landlordName: string; plotIds: string[] } | null;
  tenants: ZuriTenantMatch[];
  scout: ZuriScoutMatch | null;
  scoutPending: boolean;
}

const EMPTY_ZURI_MATCHES: ZuriMatches = {
  role: "house_hunter",
  matchedRoles: [],
  needsLinkPrompt: false,
  isPlatformOwner: false,
  isPartnerAgencyOwner: false,
  partnerDeskPhoneMatch: false,
  isAgencyOwner: false,
  actorName: "",
  landlord: null,
  tenants: [],
  scout: null,
  scoutPending: false,
};

/**
 * Resolves every role a sender phone matches INSIDE the routed agency, then
 * applies the Zuri priority (Platform Owner → Partner Agency Owner → Landlord
 * → Tenant → Verified Scout → House Hunter) via the pure `resolveZuriRole`. All matching is
 * agency-scoped and phone-normalised; a failure anywhere fails closed to
 * the public House Hunter role (public answers only, never account data).
 * Nothing about the sender is logged here.
 */
async function resolveZuriMatches(input: {
  agencyId: string;
  from: string;
  msisdn: string;
  brandingIsPlatform: boolean;
}): Promise<ZuriMatches> {
  if (!input.msisdn) return EMPTY_ZURI_MATCHES;
  try {
    const [agencyRows, staffRows, scoutRows, tenantRows, landlord] =
      await Promise.all([
        db
          .select({
            id: agencies.id,
            phone: agencies.phone,
            secondaryPhone: agencies.secondaryPhone,
            ownerPhone: agencies.ownerPhone,
            isPlatformOwner: agencies.isPlatformOwner,
            isPrimary: agencies.isPrimary,
            agentSignatureName: agencies.agentSignatureName,
            ownerName: agencies.ownerName,
          })
          .from(agencies)
          .where(eq(agencies.id, input.agencyId))
          .limit(1),
        db
          .select()
          .from(agencyUsers)
          .where(and(eq(agencyUsers.agencyId, input.agencyId), eq(agencyUsers.status, "active")))
          .limit(500),
        db
          .select()
          .from(marketplaceAgents)
          .where(eq(marketplaceAgents.agencyId, input.agencyId))
          .limit(500),
        db
          .select({
            id: tenants.id,
            fullName: tenants.fullName,
            unitNumber: tenants.unitNumber,
            plotId: tenants.plotId,
            phone: tenants.phone,
          })
          .from(tenants)
          .where(eq(tenants.agencyId, input.agencyId))
          .limit(5000),
        findLandlordByPhone(input.agencyId, input.from).catch(() => null),
      ]);

    const agency = agencyRows[0];
    // A shared desk phone (agency.phone / secondaryPhone) proves far less than
    // the owner's own phone: partner agency owners using the desk line must
    // complete an OTP step-up before any report is released.
    const deskPhoneMatch = Boolean(
      agency &&
        (samePhone(agency.phone, input.msisdn) ||
          samePhone(agency.secondaryPhone, input.msisdn))
    );
    const phoneMatchesAgency = Boolean(
      deskPhoneMatch ||
        (agency && samePhone(agency.ownerPhone, input.msisdn)) ||
        // The platform desk line itself (+254 722 712 935) on the platform
        // workspace — the owner may text from it even before the agency
        // row's phone fields are updated to match.
        (input.brandingIsPlatform &&
          samePhone(PLATFORM_SEND_MONEY_PHONE, input.msisdn))
    );
    const ownerStaff = staffRows.find(
      (user) => user.role === "agency_owner" && samePhone(user.phone, input.msisdn)
    );
    const anyOwnerStaff = staffRows.find(
      (user) => samePhone(user.phone, input.msisdn)
    );
    const isStrictPlatformAgency = Boolean(
      agency && (agency.isPlatformOwner || agency.isPrimary || input.brandingIsPlatform)
    );
    const isPlatformOwner = Boolean(
      (isStrictPlatformAgency && phoneMatchesAgency) ||
        (isStrictPlatformAgency && ownerStaff)
    );
    const isPartnerAgencyOwner = Boolean(!isPlatformOwner && (phoneMatchesAgency || ownerStaff));
    const partnerDeskPhoneMatch = Boolean(isPartnerAgencyOwner && deskPhoneMatch);
    const isAgencyOwner = Boolean(isPlatformOwner || isPartnerAgencyOwner);

    const matchedTenants: ZuriTenantMatch[] = tenantRows
      .filter((row) => samePhone(row.phone, input.msisdn))
      .map((row) => ({
        id: row.id,
        fullName: row.fullName,
        unitNumber: row.unitNumber,
        plotId: row.plotId,
      }));

    const scoutRow =
      scoutRows.find(
        (row) =>
          samePhone(row.phone, input.msisdn) || samePhone(row.whatsappPhone, input.msisdn)
      ) ?? null;
    const scout: ZuriScoutMatch | null = scoutRow
      ? {
          id: scoutRow.id,
          fullName: scoutRow.fullName,
          verificationStatus: scoutRow.verificationStatus,
          areas: [
            ...new Set(
              [...(scoutRow.eldoretAreas ?? []), ...(scoutRow.operatingEstates ?? [])]
                .map((zone) => zone.trim())
                .filter(Boolean)
            ),
          ],
        }
      : null;

    const resolution = resolveZuriRole({
      platformOwner: isPlatformOwner,
      partnerAgencyOwner: isPartnerAgencyOwner,
      landlord: Boolean(landlord),
      tenantCount: matchedTenants.length,
      verifiedScout: Boolean(scout && scout.verificationStatus === "verified"),
    });

    const actorName =
      resolution.role === "platform_owner" || resolution.role === "partner_agency_owner"
        ? agency?.agentSignatureName || anyOwnerStaff?.fullName || agency?.ownerName || ""
        : resolution.role === "landlord"
          ? landlord?.landlordName ?? ""
          : resolution.role === "tenant"
            ? matchedTenants[0]?.fullName ?? ""
            : resolution.role === "verified_scout"
              ? scout?.fullName ?? ""
              : "";

    return {
      role: resolution.role,
      matchedRoles: resolution.matchedRoles,
      needsLinkPrompt: resolution.needsLinkPrompt,
      isPlatformOwner,
      isPartnerAgencyOwner,
      partnerDeskPhoneMatch,
      isAgencyOwner,
      actorName,
      landlord,
      tenants: matchedTenants,
      scout,
      scoutPending: Boolean(scout && scout.verificationStatus !== "verified"),
    };
  } catch {
    console.error("[WhatsApp Zuri] role resolution failed; public role only", {
      agencyId: input.agencyId,
    });
    return EMPTY_ZURI_MATCHES;
  }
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
          const waMessageId = (msg.id ?? "").trim();
          /**
           * Text, legacy button taps and interactive (button/list) taps all
           * arrive here. An interactive tap's stable id drives the intent;
           * its title is the human-readable stand-in the classifier/log use.
           */
          const interactiveId = (
            msg.interactive?.button_reply?.id ??
            msg.interactive?.list_reply?.id ??
            msg.button?.payload ??
            ""
          ).trim();
          const interactiveTitle = (
            msg.interactive?.button_reply?.title ??
            msg.interactive?.list_reply?.title ??
            msg.button?.text ??
            ""
          ).trim();
          const bodyText = (msg.text?.body?.trim() ?? "") || interactiveTitle;
          if (!from || (!bodyText && !interactiveId)) continue;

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
           * ── Zuri unified flow: role → intent → role-scoped tool ─────────
           *
           * The agency was already resolved strictly from the Meta channel,
           * so every decision below stays inside that one workspace: role
           * matching, OTP, branding, listings, tickets and outbound
           * credentials. Order of the gates matters:
           *   1. a 4-digit OTP reply is verified before anything account-like;
           *   2. a sandbox channel never quotes money;
           *   3. a human handoff is acknowledged once (no menu loop);
           *   4. automation opt-out/disabled still silences everything else
           *      (after-hours text only governs the AI fallback — Zuri's
           *      deterministic tools answer around the clock);
           *   5. ambiguous/unlinked account asks are OTP-stepped-up;
           *   6. pending multi-turn steps (link unit / repair detail /
           *      booking name) resolve before new intents;
           *   7. the role-scoped tool for the classified intent.
           * No log line in this block carries a token, OTP code or PII
           * payload — processed entries carry only role/intent labels.
           */
          const contact = Array.isArray(value?.contacts)
            ? value.contacts.find((c) => (c.wa_id ?? "") === from)
            : undefined;
          const profileName = (contact?.profile?.name ?? "").trim();
          const bsuid =
            (msg.bsuid ?? msg.from_user_id ?? contact?.bsuid ?? contact?.user_id ?? "").trim();
          const msisdn = toWhatsAppMsisdn(from);
          const phoneE164 = normalizePhoneE164(from);
          const otpConfigured = whatsappOtpConfigured();

          const branding = await withDatabaseReady(() =>
            loadAssistantBranding(agencyId, { strict: true })
          ).catch(() => null);
          const agencyName = branding?.agencyName?.trim() || "this agency";
          const isPlatformBranding = Boolean(branding?.isPlatform);

          const matches = await resolveZuriMatches({
            agencyId,
            from,
            msisdn,
            brandingIsPlatform: isPlatformBranding,
          }).catch(() => EMPTY_ZURI_MATCHES);
          const zuriRole = matches.role;

          let conversation: WhatsAppConversationState | null =
            getWhatsAppConversationState(agencyId, from);
          conversation =
            updateWhatsAppConversationState(agencyId, from, {
              activeRole: zuriRole,
              actorName: matches.actorName || conversation?.actorName || "",
              dataAgencyId: agencyId,
              tenantId:
                matches.tenants.length === 1
                  ? matches.tenants[0].id
                  : conversation?.tenantId || "",
              messageCount: (conversation?.messageCount ?? 0) + 1,
            }) ?? conversation;
          const saveState = (patch: Partial<WhatsAppConversationState>) => {
            conversation =
              updateWhatsAppConversationState(agencyId, from, patch) ?? conversation;
            return conversation;
          };

          /**
           * Strict data scope for every report/approval read in this chat.
           * Only the platform owner may switch agency views (and only to an
           * existing agency). Partner agency owners, landlords, tenants,
           * scouts and house hunters are hard-bound to the routed agency.
           */
          const ownerTargetAgencyId = async (): Promise<string> => {
            if (zuriRole !== "platform_owner") return agencyId;
            const switched = (conversation?.switchedAgencyId ?? "").trim();
            if (!switched || switched === agencyId) return agencyId;
            const [row] = await db
              .select({ id: agencies.id })
              .from(agencies)
              .where(eq(agencies.id, switched))
              .limit(1)
              .catch(() => []);
            if (!row) {
              saveState({ switchedAgencyId: "", dataAgencyId: agencyId });
              return agencyId;
            }
            return switched;
          };

          let effectiveBody = bodyText;
          let intent: ZuriIntent = classifyZuriIntent(effectiveBody, { interactiveId });
          if (intent === "retry" && conversation?.lastRetryCommand) {
            effectiveBody = conversation.lastRetryCommand;
            intent = classifyZuriIntent(effectiveBody);
          }
          // Bare "1"-"4" numeric menu replies work only against an active,
          // non-expired menu for the CURRENT role; they never hijack a unit,
          // listing or request-code lookup.
          if (!interactiveId && intent === "free_text") {
            const numericIntent = resolveNumericMenuIntent(effectiveBody, conversation, zuriRole);
            if (numericIntent) intent = numericIntent;
          }

          /** Sends one reply, records the processed turn, touches the connection. */
          const replyZuri = async (
            text: string,
            intentName: string,
            opts?: {
              role?: string;
              kind?: "chat" | "otp" | "balance" | "report" | "invoice";
              automation?: string;
              allowOptOutReply?: boolean;
            }
          ) => {
            const sent = await sendWhatsAppText({
              agencyId,
              to: from,
              body: text,
              relatedType: "chat",
              relatedId: logged.id,
              allowOptOutReply: opts?.allowOptOutReply ?? false,
              kind: opts?.kind ?? "chat",
            }).catch(() => ({ status: "failed" as const }));
            processed.push({
              from,
              agencyId,
              role: opts?.role ?? zuriRole,
              intent: intentName,
              automation: opts?.automation ?? "zuri",
              cloudReplied: sent.status === "sent",
            });
            await withDatabaseReady(() => touchConnectionEvent(route.connectionId));
          };

          /** Role greeting menu: interactive buttons/list, text fallback. */
          const replyWithMenu = async () => {
            const menu = buildZuriMenu({
              role: zuriRole,
              agencyName: branding?.agencyName || agencyName,
              actorName: matches.actorName,
            });
            saveState({
              pendingAction: "",
              handoffActive: false,
              lastMenuOptionIds: menu.options.map((o) => o.id),
              lastMenuRole: zuriRole,
              lastMenuAt: Date.now(),
              dataAgencyId: await ownerTargetAgencyId(),
            });
            let deliveryStatus = "failed";
            try {
              const payload = menu.useList
                ? buildInteractiveListPayload({
                    msisdn,
                    bodyText: menu.bodyText,
                    buttonText: "Options",
                    sections: [{ title: agencyName.slice(0, 24), rows: menu.options }],
                  })
                : buildInteractiveButtonsPayload({
                    msisdn,
                    bodyText: menu.bodyText,
                    buttons: menu.options,
                  });
              const sent = await sendWhatsAppInteractive({
                agencyId,
                to: from,
                body: menu.bodyText,
                payload,
                relatedType: "chat",
                relatedId: logged.id,
              }).catch(() => null);
              deliveryStatus = sent?.status ?? "failed";
            } catch {
              deliveryStatus = "failed";
            }
            if (deliveryStatus !== "sent" && deliveryStatus !== "queued") {
              await sendWhatsAppText({
                agencyId,
                to: from,
                body: menu.bodyText,
                relatedType: "chat",
                relatedId: logged.id,
              }).catch(() => undefined);
              deliveryStatus = "sent";
            }
            processed.push({
              from,
              agencyId,
              role: zuriRole,
              intent: `menu_${zuriRole}`,
              automation: "zuri_menu",
              cloudReplied: deliveryStatus === "sent",
            });
            await withDatabaseReady(() => touchConnectionEvent(route.connectionId));
          };

          /**
           * OTP code reply — verified before any account-aware path. On
           * success the phone is marked verified for this workspace and, when
           * several tenancies share the number, the sender is asked to link
           * their unit (the pending step below), never guessed.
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
                const linkedTenant =
                  verified.tenantId &&
                  matches.tenants.some((t) => t.id === verified.tenantId)
                    ? verified.tenantId
                    : "";
                const ambiguous = !linkedTenant && matches.tenants.length > 1;
                saveState({
                  otpVerifiedAt: Date.now(),
                  tenantId: linkedTenant || conversation?.tenantId || "",
                  linkedTenantId: linkedTenant,
                  pendingAction: ambiguous ? "link_unit" : "",
                });
                await replyZuri(
                  linkedTenant
                    ? "Thank you — your number is verified. You can now ask me about your own invoice, balance or receipt."
                    : ambiguous
                      ? `Thank you — your number is verified. More than one unit matches this number (${matches.tenants
                          .map((t) => t.unitNumber)
                          .join(", ")}). Reply with your unit number and I will link it to this chat.`
                      : matches.tenants.length === 1
                        ? "Thank you — your number is verified. You can now ask me about your own invoice, balance or receipt."
                        : "Thank you — your number is confirmed. I still cannot see a tenancy linked to it, so please contact the office and the team will link your account.",
                  "otp_verified",
                  { role: linkedTenant || matches.tenants.length === 1 ? "tenant" : "recipient", kind: "otp" }
                );
                continue;
              }
              if (verified.outcome === "invalid") {
                await replyZuri(
                  verified.attemptsLeft > 0
                    ? `That code is not correct. You have ${verified.attemptsLeft} attempt${verified.attemptsLeft === 1 ? "" : "s"} left.`
                    : "That code is not correct, and the attempt limit has been reached. Please ask me for a new code.",
                  "otp_invalid"
                );
                continue;
              }
              if (verified.outcome === "locked") {
                await replyZuri(
                  "Too many incorrect attempts, so I have closed that code. Please ask me for a new one.",
                  "otp_locked"
                );
                continue;
              }
              if (verified.outcome === "expired") {
                await replyZuri(
                  "That code has expired. Please ask me for a fresh one.",
                  "otp_expired"
                );
                continue;
              }
            }
          }

          /**
           * Issues one OTP challenge on this workspace's channel and answers
           * with the step-up line. The code goes out FIRST and is only
           * claimed once Meta accepted it; the secret never lands in a log
           * preview (existing redacted-preview discipline). The phone
           * resolution it decides from is loaded lazily here — greetings,
           * listings and handoffs never pay for it.
           */
          const runOtpStepUp = async (
            fallbackMessage: string,
            opts?: { force?: boolean }
          ): Promise<boolean> => {
            const resolution = await withDatabaseReady(() =>
              resolvePhoneResolution({ phone: from, bsuid, agencyId })
            ).catch(() => null);
            if (!resolution) {
              await replyZuri(
                "I am not able to verify this number right now. Please contact the office and the team will help you directly.",
                "otp_unavailable"
              );
              return true;
            }
            const decided = decideOtpStepUp({
              verified: resolution.identity.verified,
              role: resolution.identity.role,
              tenantId: resolution.identity.tenantId,
              matchCount: resolution.tenantMatchCount,
              staffMatched: resolution.staffMatched,
              otpConfigured,
              sandboxOnly,
            });
            // A shared agency desk phone is never proof of identity on its
            // own: a partner owner texting from the desk line must complete
            // an OTP step-up even when the staff match would otherwise
            // proceed. Sandbox/OTP-unavailable denials still stand.
            const stepUp =
              opts?.force && decided.action === "proceed" && !sandboxOnly && otpConfigured
                ? {
                    action: "step_up" as const,
                    reason: "ambiguous_account" as const,
                    message:
                      "This number is the shared agency desk line, so I have sent a 4-digit code to it. Please reply with that code and I will continue.",
                  }
                : decided;
            if (stepUp.action === "proceed") return false;
            if (stepUp.action === "deny") {
              await replyZuri(stepUp.message, `identity_denied_${stepUp.reason}`);
              return true;
            }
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
              await replyZuri(
                codeDelivered
                  ? `${stepUp.message} The code expires in 10 minutes.`
                  : "I was not able to send the verification code to this number just now. Please contact the office and the team will help you directly.",
                codeDelivered ? `otp_step_up_${stepUp.reason}` : "otp_send_failed",
                { kind: "otp" }
              );
              return true;
            }
            await replyZuri(
              issued?.reason === "rate_limited"
                ? "You have requested a few codes already. Please wait ten minutes and try again, or contact the office directly."
                : fallbackMessage,
              "otp_unavailable"
            );
            return true;
          };

          /**
           * SANDBOX GATE — a sandbox-only channel may greet and show public
           * listings, but it must never quote a balance, brief, payout or
           * payment rail. Nothing financial leaves.
           */
          const FINANCIAL_INTENTS: ReadonlySet<ZuriIntent> = new Set([
            "executive_brief",
            "occupancy_snapshot",
            "collections_snapshot",
            "scout_approvals",
            "approve_scout",
            "agency_switch",
            "landlord_portfolio",
            "payout_status",
            "tenant_balance",
            "payment_guidance",
          ]);
          if (
            sandboxOnly &&
            (FINANCIAL_INTENTS.has(intent) ||
              (intent === "free_text" && asksForAccountData(effectiveBody)))
          ) {
            await replyZuri(sandboxChannelNotice(), "sandbox_blocked", {
              role: "recipient",
            });
            continue;
          }

          /**
           * Human handoff — acknowledged ONCE: the desk is notified the first
           * time, repeats get a short "you're in the queue" line, and the
           * menu re-engages the bot without another notification.
           */
          if (intent === "handoff") {
            const deskName = isPlatformBranding ? "Beavon" : `${agencyName} team`;
            if (conversation?.handoffActive) {
              await replyZuri(
                `You're already handed to ${deskName} and the ${agencyName} team. They will reply here shortly — no need to send it again.`,
                "human_handoff_repeat",
                { allowOptOutReply: true }
              );
              continue;
            }
            saveState({ handoffActive: true, pendingAction: "" });
            await withDatabaseReady(() =>
              db.insert(systemNotifications).values({
                id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
                agencyId,
                recipientRole: "agent",
                category: "whatsapp_zuri_handoff",
                title: `WhatsApp handoff (${ZURI_ROLE_LABELS[zuriRole]})`,
                message: "A WhatsApp sender asked for a human on the desk chat.",
                relatedId: logged.id,
              })
            ).catch(() => undefined);
            await replyZuri(
              `Asante — I've handed you to ${deskName}. The ${agencyName} team will reply here shortly. If you need anything else meanwhile, just type *menu*.`,
              "human_handoff",
              { allowOptOutReply: true }
            );
            continue;
          }

          /**
           * Automation silences (opt-out keyword / already opted out /
           * automation off) still apply to the whole Zuri flow. After-hours
           * text is deliberately NOT applied here — balances, briefs and
           * bookings answer around the clock; the AI fallback below keeps
           * its after-hours behaviour.
           */
          const zuriRules = await withDatabaseReady(() =>
            loadAutomationRules(agencyId)
          ).catch(() => null);
          const zuriOptOut = await withDatabaseReady(() =>
            readOptOutState(agencyId, from)
          ).catch(() => ({ optedOut: false, reason: "" }));
          if (zuriRules) {
            const preDecision = decideInboundAutomation({
              rules: zuriRules,
              body: bodyText,
              alreadyOptedOut: zuriOptOut.optedOut,
            });
            if (preDecision.action === "opt_out") {
              await withDatabaseReady(() =>
                recordOptOutState({
                  agencyId,
                  phone: from,
                  state: "opt_out",
                  reason: `Keyword: ${bodyText.slice(0, 40)}`,
                  source: "webhook",
                })
              ).catch(() => undefined);
              await replyZuri(preDecision.reply || zuriRules.optOutReplyText, "promo_opt_out", {
                role: "recipient",
                automation: "opt_out",
                allowOptOutReply: true,
              });
              continue;
            }
            if (preDecision.action === "opted_out" || preDecision.action === "disabled") {
              processed.push({
                from,
                agencyId,
                role: "recipient",
                intent: "no_auto_reply",
                automation: preDecision.action,
                cloudReplied: false,
              });
              await withDatabaseReady(() => touchConnectionEvent(route.connectionId));
              continue;
            }
          }

          /**
           * Suspended partner workspace: the partner agency owner desk is
           * blocked (menu and reports alike) with the platform contact, never
           * silently served. The platform owner agency itself never evaluates
           * as suspended, and non-owner roles keep their public flows.
           */
          if (matches.isPartnerAgencyOwner) {
            const loaded = await withDatabaseReady(() =>
              loadAgencySubscription(agencyId)
            ).catch(() => null);
            const evaluation = loaded
              ? evaluateSubscription(loaded.subscription)
              : null;
            if (evaluation?.state === "suspended") {
              await replyZuri(
                SUSPENDED_MESSAGE ||
                  `This workspace is suspended. Contact Ambua Nest Realty (${PLATFORM_CONTACT_PHONE}) to restore access.`,
                "agency_suspended_blocked"
              );
              continue;
            }
          }

          if (intent === "greeting") {
            await replyWithMenu();
            continue;
          }

          const currentLinkedTenantId = (): string => {
            const fresh = getWhatsAppConversationState(agencyId, from);
            if (fresh?.linkedTenantId && matches.tenants.some((t) => t.id === fresh.linkedTenantId)) {
              return fresh.linkedTenantId;
            }
            if (matches.tenants.length === 1) return matches.tenants[0].id;
            if (fresh?.tenantId && matches.tenants.some((t) => t.id === fresh.tenantId)) {
              return fresh.tenantId;
            }
            return "";
          };
          const otpRecentlyVerified = Boolean(
            conversation?.otpVerifiedAt &&
              Date.now() - conversation.otpVerifiedAt < 30 * 60 * 1000
          );

          /** Explicit "link" asks and ambiguous/unlinked account asks → OTP/link. */
          if (intent === "link_account") {
            if (matches.isAgencyOwner || matches.landlord || matches.scout?.verificationStatus === "verified") {
              await replyWithMenu();
              continue;
            }
            if (matches.tenants.length === 1) {
              saveState({ linkedTenantId: matches.tenants[0].id, tenantId: matches.tenants[0].id });
              await replyWithMenu();
              continue;
            }
            if (matches.tenants.length > 1 && otpRecentlyVerified) {
              saveState({ pendingAction: "link_unit" });
              await replyZuri(
                `Your number is verified. More than one unit matches it (${matches.tenants
                  .map((t) => t.unitNumber)
                  .join(", ")}). Reply with your unit number and I will link it.`,
                "account_link_prompt"
              );
              continue;
            }
            if (await runOtpStepUp("I am not able to verify this number right now. Please contact the office and the team will link your account.")) {
              continue;
            }
            await replyWithMenu();
            continue;
          }

          const ACCOUNT_INTENTS: ReadonlySet<ZuriIntent> = new Set([
            "tenant_balance",
            "maintenance",
            "executive_brief",
            "occupancy_snapshot",
            "collections_snapshot",
            "landlord_portfolio",
            "payout_status",
          ]);
          const ambiguousTenantStepUp =
            matches.tenants.length > 1 &&
            !currentLinkedTenantId() &&
            (intent === "tenant_balance" || intent === "maintenance");
          const unverifiedAccountStepUp =
            zuriRole === "house_hunter" && ACCOUNT_INTENTS.has(intent);
          const multiRoleTenantStepUp =
            intent === "tenant_balance" &&
            matches.matchedRoles.length > 1 &&
            matches.tenants.length > 0 &&
            !currentLinkedTenantId();
          // Partner owner on the SHARED desk phone (not their own number):
          // a desk line is reachable by desk staff too, so report access
          // always requires a fresh OTP — even for a staff-matched number.
          const partnerDeskStepUp =
            matches.isPartnerAgencyOwner &&
            matches.partnerDeskPhoneMatch &&
            ACCOUNT_INTENTS.has(intent);
          if (
            !otpRecentlyVerified &&
            (ambiguousTenantStepUp ||
              unverifiedAccountStepUp ||
              multiRoleTenantStepUp ||
              partnerDeskStepUp)
          ) {
            if (
              await runOtpStepUp(
                "I am not able to verify this number right now. Please contact the office and the team will help you directly.",
                { force: partnerDeskStepUp }
              )
            ) {
              continue;
            }
          }

          // ── Role-scoped tool helpers ─────────────────────────────────────

          const executiveSnapshot = async (
            variant: "brief" | "occupancy" | "collections"
          ) => {
            const targetAgency = await ownerTargetAgencyId();
            saveState({ dataAgencyId: targetAgency });
            const report = await withDatabaseReady(async () => {
              const ws = await getWorkspacePayload(
                getCurrentPeriod(),
                targetAgency,
                { role: "admin" }
              );
              return buildAgentPortfolioReport(ws);
            });
            const text =
              variant === "occupancy"
                ? [
                    `*Occupancy — ${report.agencyName}* (${report.periodLabel})`,
                    `Occupied: *${report.occupiedUnits}/${report.totalUnits}* units (${report.occupancyPct}%) · vacant ${report.vacantUnits}`,
                    ...report.perPlot.slice(0, 8).map(
                      (p) => `• ${p.plotName}: ${p.occupied}/${p.units} occupied`
                    ),
                  ].join("\n")
                : variant === "collections"
                  ? [
                      `*Collections — ${report.agencyName}* (${report.periodLabel})`,
                      `Billed: ${formatKES(report.rentBilled)} · Collected: *${formatKES(report.rentCollected)}* (${report.collectionRate}%)`,
                      `Arrears: ${formatKES(report.arrears)} across ${report.arrearsTenants} tenant${report.arrearsTenants === 1 ? "" : "s"} · Commission: ${formatKES(report.commission)}`,
                    ].join("\n")
                  : `*Executive Brief*\n${renderAgentReport(report)}`;
            saveState({ lastIntent: `platform_${variant}` });
            await replyZuri(text, `platform_${variant}`, { kind: "report" });
          };

          const landlordReportReply = async () => {
            const landlordName = matches.landlord?.landlordName ?? "";
            const report = await withDatabaseReady(async () => {
              const ws = await getWorkspacePayload(getCurrentPeriod(), agencyId, {
                role: "landlord",
                landlordName,
              });
              return buildLandlordReport({ payload: ws, landlordName });
            });
            await replyZuri(renderLandlordReport(report), "landlord_report", {
              kind: "report",
            });
          };

          const tenantBalanceReply = async () => {
            const tenantId = currentLinkedTenantId();
            if (!tenantId) {
              await replyZuri(
                matches.tenants.length > 1
                  ? `More than one unit matches this number (${matches.tenants.map((t) => t.unitNumber).join(", ")}). Reply with your unit number and I will link your account.`
                  : "I cannot see a tenancy linked to this number yet. Please contact the office and the team will link your account.",
                "tenant_link_needed"
              );
              saveState({ pendingAction: matches.tenants.length > 1 ? "link_unit" : "" });
              return;
            }
            const report = await withDatabaseReady(async () => {
              const ws = await getWorkspacePayload(getCurrentPeriod(), agencyId, {
                role: "tenant",
                tenantId,
              });
              return buildTenantInvoiceReport({ payload: ws, tenantId });
            });
            await replyZuri(
              `${renderTenantReport(report)}\n\nReply *How to Pay* for the payment channels, or *Report Repair* if something needs fixing.`,
              "tenant_balance",
              { kind: "balance" }
            );
          };

          const paymentGuidanceReply = async () => {
            const lines: string[] = [`*How to Pay — ${agencyName}*`];
            const published = branding?.paymentLines ?? [];
            if (published.length) {
              for (const line of published) lines.push(`• ${line}`);
            } else {
              lines.push("• Please confirm the exact channel with the desk — this workspace has not published one here.");
            }
            const tenantId = currentLinkedTenantId();
            if (tenantId) {
              const detail = await withDatabaseReady(async () => {
                const ws = await getWorkspacePayload(getCurrentPeriod(), agencyId, {
                  role: "tenant",
                  tenantId,
                });
                const tenant = ws.tenants[0];
                const plot = tenant ? ws.plots.find((p) => p.id === tenant.plotId) : undefined;
                return {
                  rentLine: plot?.rentRail?.configured ? plot.rentRail.line : "",
                  tenant,
                };
              }).catch(() => null);
              if (detail?.tenant) {
                if (detail.rentLine && !published.some((l) => detail.rentLine.includes(l.split(":").at(-1)?.trim() ?? "\u0000"))) {
                  lines.push(`• Rent for your unit (${detail.tenant.plotName}, Unit ${detail.tenant.unitNumber}): ${detail.rentLine}`);
                }
                const report = await withDatabaseReady(async () => {
                  const ws = await getWorkspacePayload(getCurrentPeriod(), agencyId, {
                    role: "tenant",
                    tenantId,
                  });
                  return buildTenantInvoiceReport({ payload: ws, tenantId });
                }).catch(() => null);
                if (report?.found) {
                  lines.push(`• Your balance (${report.periodLabel}): *${formatKES(Math.max(0, report.totalPayable))}*`);
                }
              }
            } else if (zuriRole === "house_hunter") {
              lines.push("• Viewing/commitment fees are confirmed when you book — never pay an agent personally.");
            }
            await replyZuri(lines.join("\n"), "payment_guidance");
          };

          const createMaintenanceTicket = async (
            descriptionInput: string,
            opts?: { fromPending?: boolean }
          ) => {
            const tenantId = currentLinkedTenantId();
            const tenant = matches.tenants.find((t) => t.id === tenantId) ?? null;
            if (!tenant && !matches.landlord) {
              await replyZuri(
                "I need a linked tenancy to log a repair. Please contact the office and the team will link your account, or reply *menu*.",
                "maintenance_link_needed"
              );
              return;
            }
            const clean = descriptionInput.trim().replace(/\s+/g, " ").slice(0, 1000);
            const bareAsk =
              !opts?.fromPending &&
              (clean.length < 24 || /^(report|log|raise)?\s*(a\s+)?(repair|maintenance|problem|issue)?[.!?\s]*$/i.test(clean));
            if (bareAsk) {
              saveState({ pendingAction: "maintenance_detail", lastIntent: "maintenance" });
              await replyZuri(
                "Pole — let's log it. Tell me what's wrong (e.g. \"kitchen sink leaking\").",
                "maintenance_ask_detail"
              );
              return;
            }
            const title = clean
              .replace(/^(report|log|raise)\s+(a\s+)?(repair|maintenance|problem|issue)\s*:?\s*/i, "")
              .slice(0, 80);
            const priority = /\b(leak|burst|emergency|no water|locked out|sparking|fire)\b/i.test(clean)
              ? "high"
              : "medium";
            const unitFromText =
              clean.match(/\bunit\s+([A-Za-z]\d+|\d+[A-Za-z]?)\b/i)?.[1]?.toUpperCase() ?? "";
            const now = new Date();
            const ticketId = `mnt-${crypto.randomUUID().slice(0, 12)}`;
            const inserted = await withDatabaseReady(() =>
              db
                .insert(maintenanceRequests)
                .values({
                  id: ticketId,
                  agencyId,
                  plotId: tenant?.plotId || matches.landlord?.plotIds[0] || "",
                  tenantId: tenant?.id || "",
                  unitNumber: tenant?.unitNumber || unitFromText,
                  reportedByName: tenant?.fullName || matches.landlord?.landlordName || matches.actorName,
                  title: title || "Repair reported on WhatsApp",
                  description: clean,
                  priority,
                  status: "open",
                  createdAt: now,
                  updatedAt: now,
                })
                .returning({ id: maintenanceRequests.id })
            ).catch(() => null);
            if (!inserted?.[0]) {
              saveState({ lastRetryCommand: `Report repair: ${clean}` });
              await replyZuri(
                "Sorry, I could not log that repair just now. Reply *retry* and I'll try again.",
                "maintenance_failed"
              );
              return;
            }
            await routeNewRepairTicket({
              agencyId,
              plotId: tenant?.plotId || matches.landlord?.plotIds[0] || "",
              reportedByName: tenant?.fullName || matches.landlord?.landlordName || matches.actorName,
              ticket: {
                id: ticketId,
                title: title || "Repair reported on WhatsApp",
                description: clean,
                category: "general",
                trade: "general",
                unitNumber: tenant?.unitNumber || unitFromText,
                tenantPhone: msisdn,
                photos: [],
              },
              baseUrl: request.nextUrl.origin,
            }).catch(() => undefined);
            saveState({
              pendingAction: "",
              pendingText: "",
              lastIntent: "maintenance",
              // Cleared on success: a stray "retry" must not log a duplicate.
              lastRetryCommand: "",
            });
            await replyZuri(
              `✅ Repair logged for ${tenant ? `Unit ${tenant.unitNumber}` : "your property"}: *${title || "repair"}* (ticket ${ticketId}). The team will follow up here.`,
              "maintenance_created"
            );
          };

          const resolveScoutRequest = async (text: string) => {
            const code = extractRequestCode(text);
            const state = getWhatsAppConversationState(agencyId, from);
            const ordinal = parseOrdinalReference(text);
            const listCode =
              code ||
              (ordinal !== null ? state?.lastRequestCodes[ordinal - 1] : undefined) ||
              (isDeicticFollowUp(text) ? state?.lastRequestCodes[0] : undefined) ||
              "";
            if (!listCode && !code) return null;
            const rows = await withDatabaseReady(async () => {
              const byCode = await db
                .select()
                .from(houseRequests)
                .where(eq(houseRequests.requestCode, listCode))
                .limit(1);
              if (byCode[0]) return byCode;
              return db
                .select()
                .from(houseRequests)
                .where(eq(houseRequests.id, listCode))
                .limit(1);
            }).catch(() => []);
            return rows[0] ?? null;
          };

          const scoutOpenRequestsReply = async () => {
            const areaCond =
              matches.isPlatformOwner || !matches.scout
                ? undefined
                : scoutAreaCondition({
                    eldoretAreas: matches.scout.areas,
                    operatingEstates: [],
                  }) ?? undefined;
            const rows = await withDatabaseReady(() =>
              db
                .select({
                  id: houseRequests.id,
                  requestCode: houseRequests.requestCode,
                  unitType: houseRequests.unitType,
                  area: houseRequests.area,
                  estate: houseRequests.estate,
                  budgetMaxKes: houseRequests.budgetMaxKes,
                  maxBudgetKes: houseRequests.maxBudgetKes,
                })
                .from(houseRequests)
                .where(
                  areaCond
                    ? and(eq(houseRequests.status, "open"), areaCond)
                    : eq(houseRequests.status, "open")
                )
                .orderBy(sql`${houseRequests.createdAt} DESC`)
                .limit(5)
            ).catch(() => []);
            if (!rows.length) {
              await replyZuri(
                "No open client requests in your areas right now. I'll keep watching the board for you.",
                "scout_no_open_requests"
              );
              return;
            }
            const codes = rows.map((r) => r.requestCode || r.id);
            saveState({ lastRequestCodes: codes, lastIntent: "open_client_requests" });
            const lines = rows.map((r, i) => {
              const budget = r.budgetMaxKes || r.maxBudgetKes || 0;
              return `${i + 1}. *${r.requestCode || "Request"}* — ${r.unitType || "Unit"} in ${r.area || r.estate || "Eldoret"}${budget > 0 ? ` · budget ${formatKES(budget)}` : ""}`;
            });
            await replyZuri(
              `*Open client requests*\n${lines.join("\n")}\n\nReply *claim the first one* (or a code like ${codes[0]}) to claim a 24h slot.`,
              "open_client_requests"
            );
          };

          const scoutClaimReply = async (text: string) => {
            const genericClaim =
              !extractRequestCode(text) &&
              parseOrdinalReference(text) === null &&
              !isDeicticFollowUp(text);
            if (genericClaim) {
              await scoutOpenRequestsReply();
              return;
            }
            const requestRow = await resolveScoutRequest(text);
            if (!requestRow || requestRow.status !== "open") {
              saveState({ lastRetryCommand: text });
              await replyZuri(
                "I couldn't find that open request. Reply *open requests* to see the current list.",
                "scout_claim_not_found"
              );
              return;
            }
            const scoutId = matches.scout?.id || "";
            if (!scoutId) {
              await replyZuri(
                "Claiming is done from a verified scout profile. Please open the Scout Portal to claim this request.",
                "scout_claim_no_profile"
              );
              return;
            }
            const now = new Date();
            const outcome = await withDatabaseReady(async () => {
              const [penalty] = await db
                .select()
                .from(scoutLeadPenalties)
                .where(eq(scoutLeadPenalties.scoutId, scoutId))
                .limit(1);
              if (penalty?.unlocksSuspendedUntil && penalty.unlocksSuspendedUntil.getTime() > now.getTime()) {
                return { ok: false as const, reason: "suspended" };
              }
              const startOfDay = new Date(now);
              startOfDay.setUTCHours(0, 0, 0, 0);
              const txResult = await db.transaction(async (tx) => {
                const [activeCountRow] = await tx
                  .select({ count: sql<number>`count(*)::int` })
                  .from(houseRequestClaims)
                  .where(
                    and(
                      eq(houseRequestClaims.requestId, requestRow.id),
                      eq(houseRequestClaims.status, "active"),
                      gt(houseRequestClaims.expiresAt, now)
                    )
                  );
                const [existingClaim] = await tx
                  .select()
                  .from(houseRequestClaims)
                  .where(
                    and(
                      eq(houseRequestClaims.requestId, requestRow.id),
                      eq(houseRequestClaims.scoutId, scoutId),
                      eq(houseRequestClaims.status, "active"),
                      gt(houseRequestClaims.expiresAt, now)
                    )
                  )
                  .limit(1);
                const [dailyCountRow] = await tx
                  .select({ count: sql<number>`count(*)::int` })
                  .from(houseRequestPhoneUnlocks)
                  .where(
                    and(
                      eq(houseRequestPhoneUnlocks.scoutId, scoutId),
                      gte(houseRequestPhoneUnlocks.unlockedAt, startOfDay)
                    )
                  );
                const eligibility = canScoutClaimRequest({
                  activeClaimsCount: activeCountRow?.count ?? 0,
                  dailyUnlockCount: dailyCountRow?.count ?? 0,
                  scoutHasActiveClaim: Boolean(existingClaim),
                  suspendedUntil: penalty?.unlocksSuspendedUntil ?? null,
                  now,
                });
                if (!eligibility.allowed) {
                  return { ok: false as const, reason: "ineligible" as const, message: eligibility.reason ?? "Cannot claim this request." };
                }
                if (existingClaim) {
                  return { ok: true as const, alreadyClaimed: true as const };
                }
                await tx.insert(houseRequestClaims).values({
                  id: `clm_${crypto.randomUUID()}`,
                  requestId: requestRow.id,
                  scoutId,
                  claimedAt: now,
                  expiresAt: computeClaimExpiry(now),
                  status: "active",
                });
                await tx.insert(houseRequestPhoneUnlocks).values({
                  id: `unl_${crypto.randomUUID()}`,
                  requestId: requestRow.id,
                  scoutId,
                  method: "scouting_claim",
                  listingCode: "",
                  unlockedAt: now,
                });
                return { ok: true as const, alreadyClaimed: false as const };
              });
              return txResult;
            }).catch(() => null);
            const label = requestRow.requestCode || "that request";
            if (!outcome) {
              saveState({ lastRetryCommand: text });
              await replyZuri(
                "Sorry, the claim didn't go through just now. Reply *retry* and I'll try again.",
                "scout_claim_failed"
              );
              return;
            }
            if (!outcome.ok) {
              await replyZuri(
                outcome.reason === "suspended"
                  ? "Your lead claims are currently suspended. Please contact the desk."
                  : "message" in outcome
                    ? outcome.message
                    : "That slot can't be claimed right now.",
                "scout_claim_denied"
              );
              return;
            }
            saveState({ lastIntent: "claim_request_slot" });
            await replyZuri(
              outcome.alreadyClaimed
                ? `You already hold the 24h slot for ${label}. Open *Scout Portal → Client Requests* to contact the client.`
                : `✅ 24h slot claimed for ${label}. Open *Scout Portal → Client Requests* to contact the client — I keep their number off this chat.`,
              "scout_claimed"
            );
          };

          const scoutUnitMatchingReply = async (text: string) => {
            const units = await getPublicAssistantListings().catch(() => [] as PublicAssistantUnit[]);
            const requestRow = await resolveScoutRequest(text);
            let matchesList = units;
            if (requestRow) {
              const area = (requestRow.area || requestRow.estate || "").toLowerCase();
              const type = (requestRow.unitType || "").toLowerCase();
              const budget = requestRow.budgetMaxKes || requestRow.maxBudgetKes || 0;
              matchesList = units.filter((u) => {
                const areaOk = !area || u.eldoretArea.toLowerCase().includes(area) || area.includes(u.eldoretArea.toLowerCase());
                const typeOk = !type || `${u.unitType} ${sanitizePublicListingText(u.title)}`.toLowerCase().includes(type) || type.includes(u.unitType.toLowerCase());
                const budgetOk = budget <= 0 || u.monthlyRentKes <= budget * 1.1;
                return areaOk && typeOk && budgetOk;
              });
            } else if (matches.scout && !matches.isPlatformOwner) {
              const areas = matches.scout.areas.map((a) => a.toLowerCase());
              if (areas.length) {
                matchesList = units.filter((u) => areas.some((a) => u.eldoretArea.toLowerCase().includes(a)));
              }
            }
            const top = matchesList.slice(0, 5);
            saveState({
              lastListingCodes: top.map((u) => u.listingCode),
              lastListingCode: top[0]?.listingCode ?? "",
              lastIntent: "unit_matching",
            });
            if (!top.length) {
              await replyZuri(
                "No live units match that request right now. Try *open requests* to see what's needed.",
                "unit_matching_none"
              );
              return;
            }
            const lines = top.map(
              (u, i) =>
                `${i + 1}. *${u.listingCode}* ${sanitizePublicListingText(u.title)} — ${u.eldoretArea} · ${formatKES(u.monthlyRentKes)}/mo`
            );
            await replyZuri(
              `*Unit matches${requestRow ? ` for ${requestRow.requestCode || "that request"}` : ""}*\n${lines.join("\n")}`,
              "unit_matching"
            );
          };

          const scoutApprovalsReply = async () => {
            // Centralized gate: Scout Approvals is platform_owner only,
            // regardless of which dispatch path (menu, numeric, follow-up)
            // reached this helper. Partner owners are hard-denied here too.
            if (!matches.isPlatformOwner || zuriRole !== "platform_owner") {
              await replyZuri(
                "Scout approvals are handled by the platform owner desk.",
                "owner_only"
              );
              return;
            }
            const targetAgency = await ownerTargetAgencyId();
            const rows = await withDatabaseReady(() =>
              db
                .select({
                  id: marketplaceAgents.id,
                  fullName: marketplaceAgents.fullName,
                  eldoretAreas: marketplaceAgents.eldoretAreas,
                  operatingEstates: marketplaceAgents.operatingEstates,
                  approvedListingsCount: marketplaceAgents.approvedListingsCount,
                })
                .from(marketplaceAgents)
                .where(
                  and(
                    eq(marketplaceAgents.agencyId, targetAgency),
                    eq(marketplaceAgents.verificationStatus, "pending")
                  )
                )
                .orderBy(sql`${marketplaceAgents.createdAt} ASC`)
                .limit(10)
            ).catch(() => []);
            saveState({ pendingScoutIds: rows.map((r) => r.id), lastIntent: "scout_approvals" });
            if (!rows.length) {
              await replyZuri("No scouts are pending verification right now.", "scout_approvals_none");
              return;
            }
            const lines = rows.map((r, i) => {
              const zones = [...new Set([...(r.eldoretAreas ?? []), ...(r.operatingEstates ?? [])].map((z) => z.trim()).filter(Boolean))];
              return `${i + 1}. ${r.fullName} — ${zones.length ? zones.join(", ") : "no areas yet"} · ${r.approvedListingsCount} approved listings`;
            });
            await replyZuri(
              `*Scouts pending approval*\n${lines.join("\n")}\n\nReply *approve the first one* to verify a scout.`,
              "scout_approvals"
            );
          };

          const approveScoutReply = async (text: string) => {
            // Centralized gate (see scoutApprovalsReply): approvals are
            // platform_owner only on every path that reaches this helper.
            if (!matches.isPlatformOwner || zuriRole !== "platform_owner") {
              await replyZuri(
                "Scout approvals are handled by the platform owner desk.",
                "owner_only"
              );
              return;
            }
            const state = getWhatsAppConversationState(agencyId, from);
            const ordinal = parseOrdinalReference(text);
            const targetId =
              (ordinal !== null ? state?.pendingScoutIds[ordinal - 1] : undefined) ||
              (isDeicticFollowUp(text) ? state?.pendingScoutIds[0] : undefined) ||
              "";
            const targetAgency = await ownerTargetAgencyId();
            const updated = await withDatabaseReady(async () => {
              let scoutId = targetId;
              if (!scoutId) {
                const pending = await db
                  .select({ id: marketplaceAgents.id, fullName: marketplaceAgents.fullName })
                  .from(marketplaceAgents)
                  .where(
                    and(
                      eq(marketplaceAgents.agencyId, targetAgency),
                      eq(marketplaceAgents.verificationStatus, "pending")
                    )
                  )
                  .limit(50);
                const byName = pending.find((p) =>
                  text.toLowerCase().includes(p.fullName.trim().toLowerCase())
                );
                scoutId = byName?.id ?? "";
              }
              if (!scoutId) return null;
              const [row] = await db
                .update(marketplaceAgents)
                .set({
                  verificationStatus: "verified",
                  verifiedAt: new Date(),
                  verifiedBy: matches.actorName || "Platform Owner",
                  updatedAt: new Date(),
                })
                .where(
                  and(
                    eq(marketplaceAgents.id, scoutId),
                    eq(marketplaceAgents.agencyId, targetAgency),
                    eq(marketplaceAgents.verificationStatus, "pending")
                  )
                )
                .returning({ id: marketplaceAgents.id, fullName: marketplaceAgents.fullName });
              return row ?? null;
            }).catch(() => null);
            if (!updated) {
              await replyZuri(
                "I couldn't match that approval. Reply *scout approvals* to see the pending list.",
                "scout_approve_not_found"
              );
              return;
            }
            saveState({
              pendingScoutIds: (state?.pendingScoutIds ?? []).filter((id) => id !== updated.id),
            });
            await replyZuri(`✅ *${updated.fullName}* is now a verified scout.`, "scout_approved");
          };

          const agencySwitchReply = async (text: string) => {
            if (!matches.isPlatformOwner) {
              await replyZuri(
                "Agency switching is available to the platform owner desk only. You are viewing your own agency.",
                "agency_switch_denied"
              );
              return;
            }
            if (/\bswitch back\b|\bmain agency\b/i.test(text)) {
              saveState({ switchedAgencyId: "" });
              await replyZuri(`Back to *${agencyName}*.`, "agency_switch_back");
              return;
            }
            const state = getWhatsAppConversationState(agencyId, from);
            const ordinal = parseOrdinalReference(text);
            const namedTarget = text
              .replace(/.*\bswitch(?:\s+agency)?\s+to\b/i, "")
              .replace(/[.!?]+$/, "")
              .trim();
            const wantsSwitch =
              /\bswitch(?:\s+agency)?\s+to\b/i.test(text) &&
              (ordinal !== null || namedTarget.length >= 3);
            if (!wantsSwitch) {
              const rows = await withDatabaseReady(() =>
                db
                  .select({
                    id: agencies.id,
                    name: agencies.name,
                    subscriptionStatus: agencies.subscriptionStatus,
                  })
                  .from(agencies)
                  .orderBy(sql`${agencies.createdAt} ASC`)
                  .limit(20)
              ).catch(() => []);
              saveState({ lastAgencyIds: rows.map((r) => r.id) });
              const lines = rows.map((r, i) => `${i + 1}. ${r.name} (${r.subscriptionStatus})`);
              await replyZuri(
                `*Agencies you can view*\n${lines.join("\n")}\n\nReply *switch to <name>* or *switch to the second one*.`,
                "agency_switch_list"
              );
              return;
            }
            const rows = await withDatabaseReady(() =>
              db
                .select({ id: agencies.id, name: agencies.name })
                .from(agencies)
                .limit(50)
            ).catch(() => []);
            const target =
              (ordinal !== null
                ? rows.find((r) => r.id === state?.lastAgencyIds[ordinal - 1])
                : undefined) ??
              rows.find((r) => r.name.trim().toLowerCase() === namedTarget.toLowerCase()) ??
              rows.find((r) => namedTarget && r.name.trim().toLowerCase().includes(namedTarget.toLowerCase()));
            if (!target) {
              await replyZuri(
                "I couldn't find that agency. Reply *agencies* to see the list.",
                "agency_switch_not_found"
              );
              return;
            }
            saveState({ switchedAgencyId: target.id, lastIntent: "agency_switch" });
            await replyZuri(
              `✅ Now viewing *${target.name}* as platform owner. Ask for an *executive brief*, or reply *switch back*.`,
              "agency_switched"
            );
          };

          const houseHunterSearchReply = async (text: string) => {
            const units = await getPublicAssistantListings().catch(() => [] as PublicAssistantUnit[]);
            const lower = text.toLowerCase();
            const budget = parseBudgetKes(text);
            const typeTokens = ["bedsitter", "studio", "1br", "2br", "3br", "shop", "commercial"]
              .filter((t) => lower.includes(t));
            if (/\b1\s*(br|bedroom)\b/.test(lower)) typeTokens.push("1br");
            if (/\b2\s*(br|bedroom)\b/.test(lower)) typeTokens.push("2br");
            if (/\b3\s*(br|bedroom)\b/.test(lower)) typeTokens.push("3br");
            const results = units
              .filter((u) => {
                const hay = `${u.eldoretArea} ${u.unitType} ${sanitizePublicListingText(u.title)}`.toLowerCase();
                // Area words are free text (estate names): any >3-letter word
                // the sender used that appears in this unit counts as a hit;
                // a message with no area hint at all passes every unit.
                const generic = new Set([
                  "available", "bedsitter", "studio", "bedroom", "bedrooms", "house", "houses",
                  "flat", "apartment", "shop", "unit", "units", "listing", "listings", "rent",
                  "eldoret", "under", "below", "please", "find", "looking", "need", "want",
                ]);
                const areaWords = lower
                  .split(/[^a-z]+/)
                  .filter((w) => w.length > 3 && !generic.has(w));
                const areaOk =
                  !areaWords.length || areaWords.some((w) => hay.includes(w));
                const typeOk =
                  !typeTokens.length || typeTokens.some((t) => hay.includes(t));
                const budgetOk = budget === null || u.monthlyRentKes <= budget;
                return areaOk && typeOk && budgetOk;
              })
              .slice(0, 5);
            const finalResults = results;
            saveState({
              lastListingCodes: finalResults.map((u) => u.listingCode),
              lastListingCode: finalResults[0]?.listingCode ?? "",
              lastIntent: "listing_search",
            });
            if (!finalResults.length) {
              await replyZuri(
                `No live units are posted right now. ${branding ? deskContactPhrase(branding) : "Please contact the desk"} and we'll hunt with you.`,
                "listing_search_none"
              );
              return;
            }
            const lines = finalResults.map((u, i) => {
              const fee = u.viewingFeeKes !== null ? ` · viewing ${formatKES(u.viewingFeeKes)}` : " · viewing fee applies";
              return `${i + 1}. *${u.listingCode}* ${sanitizePublicListingText(u.title)} — ${u.eldoretArea} · ${formatKES(u.monthlyRentKes)}/mo${fee}`;
            });
            await replyZuri(
              `*Available units in Eldoret*\n${lines.join("\n")}\n\nReply *book the second one*, or tap a code for details.`,
              "listing_search"
            );
          };

          const listingDetailsReply = async (code: string) => {
            const units = await getPublicAssistantListings().catch(() => [] as PublicAssistantUnit[]);
            const unit = units.find((u) => u.listingCode === code);
            if (!unit) {
              await replyZuri(
                `${code} is not in the live feed right now. Reply *find a house* for current units.`,
                "listing_not_found"
              );
              return;
            }
            saveState({ lastListingCode: code, lastIntent: "listing_details" });
            await replyZuri(
              [
                `*${unit.listingCode}* — ${sanitizePublicListingText(unit.title)}`,
                `• ${unit.eldoretArea} · ${unit.unitType} · *${formatKES(unit.monthlyRentKes)}/month*`,
                `• Deposit: ${unit.depositKes !== null ? formatKES(unit.depositKes) : "as shown on the listing"}`,
                `• Viewing fee: ${unit.viewingFeeKes !== null ? formatKES(unit.viewingFeeKes) : "charges apply (exact fee on booking)"}`,
                "",
                "Reply *book this one* to book a viewing.",
              ].join("\n"),
              "listing_details"
            );
          };

          const viewingFeeReply = async (text: string) => {
            const state = getWhatsAppConversationState(agencyId, from);
            const code =
              extractListingCode(text) ||
              resolveListingFromFollowUp(text, state) ||
              state?.lastListingCode ||
              "";
            const units = code
              ? await getPublicAssistantListings().catch(() => [] as PublicAssistantUnit[])
              : [];
            const unit = code ? units.find((u) => u.listingCode === code) : undefined;
            if (unit?.viewingFeeKes != null) {
              await replyZuri(
                `Viewing fee for *${unit.listingCode}* (${unit.eldoretArea}): *${formatKES(unit.viewingFeeKes)}*, payable at the meeting point. Reply *book this one* to book.`,
                "viewing_fee"
              );
              return;
            }
            if (!isPlatformBranding) {
              await replyZuri(
                `${agencyName} confirms its own viewing fee for each unit — ${branding ? deskContactPhrase(branding) : "please contact the desk"}.`,
                "viewing_fee"
              );
              return;
            }
            const rent = unit?.monthlyRentKes ?? parseBudgetKes(text);
            if (rent !== null && rent !== undefined) {
              const kind: "bedsitter" | "one_bedroom" | "two_bedroom" | "shop" = /\bshop\b/i.test(text)
                ? "shop"
                : /\bbedsitter\b/i.test(text)
                  ? "bedsitter"
                  : /\b2\s*(br|bedroom)\b/i.test(text)
                    ? "two_bedroom"
                    : /\b1\s*(br|bedroom)\b/i.test(text)
                      ? "one_bedroom"
                      : "bedsitter";
              const tier = quoteViewingFee(kind, rent);
              if (tier) {
                await replyZuri(
                  `Viewing fee for a ${formatKES(rent)}/month unit: *${formatKES(tier.fee)}* (${tier.tier}), payable at the meeting point. The exact fee on the listing card wins when posted.`,
                  "viewing_fee"
                );
                return;
              }
            }
            await replyZuri(
              "Viewing fees depend on the unit's rent — tell me a listing code or your budget (e.g. \"fee for a bedsitter under 15k\") and I'll quote it.",
              "viewing_fee"
            );
          };

          const extractPreferredDayTime = (text: string): string => {
            const cleaned = text
              .replace(/\b(book|viewing|view|see|visit|the|a|this|that|one|please|anr-[a-z]+-\d+)\b/gi, " ")
              .replace(/\s+/g, " ")
              .trim();
            return /\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|afternoon|evening|\d{1,2}(:\d{2})?\s*(am|pm)?|\d{4}-\d{2}-\d{2})\b/i.test(cleaned)
              ? cleaned.slice(0, 120)
              : "";
          };

          const bookViewingReply = async (
            code: string,
            opts?: { clientName?: string; preferredDayTime?: string; sourceText?: string }
          ) => {
            const clientName = (opts?.clientName || profileName).trim();
            const preferredDayTime =
              opts?.preferredDayTime ??
              extractPreferredDayTime(opts?.sourceText ?? effectiveBody);
            if (!code) {
              await replyZuri(
                "Which unit would you like to view? Tell me a listing code (e.g. ANR-ELD-013), or say *find a house* first.",
                "viewing_booking_ask_unit"
              );
              return;
            }
            if (clientName.length < 2) {
              saveState({
                pendingAction: "viewing_name",
                pendingListingCode: code,
                pendingPreferredDayTime: preferredDayTime,
                lastRetryCommand: `book ${code}`,
                lastIntent: "viewing_booking",
              });
              await replyZuri(
                `I can book *${code}*. What's your name for the scout?`,
                "viewing_booking_ask_name"
              );
              return;
            }
            const result = await withDatabaseReady(() =>
              createViewingBooking(
                { listingCode: code, clientName, clientPhone: msisdn, preferredDayTime },
                {}
              )
            ).catch(() => null);
            saveState({
              pendingAction: "",
              pendingListingCode: "",
              pendingPreferredDayTime: "",
              lastListingCode: code,
              lastRetryCommand: `book ${code}`,
              lastIntent: "viewing_booking",
            });
            if (!result?.ok) {
              const message =
                result && !result.ok
                  ? result.code === "DUPLICATE_BOOKING"
                    ? `You already have a viewing booked for ${code} — the scout will call you to confirm.`
                    : result.code === "LISTING_NOT_FOUND"
                      ? `${code} is no longer available to book. Reply *find a house* for similar units.`
                      : result.code === "LISTING_NOT_AVAILABLE"
                        ? `${code} was just taken. Reply *find a house* for similar units.`
                        : "Sorry, that booking didn't go through just now. Reply *retry* and I'll try again."
                  : "Sorry, that booking didn't go through just now. Reply *retry* and I'll try again.";
              await replyZuri(message, "viewing_booking_failed");
              return;
            }
            await replyZuri(
              `✅ Viewing booked for *${code}*${result.isBackup ? " (backup slot — the scout will confirm your meeting point)" : ""}. The scout will call you${preferredDayTime ? ` about "${preferredDayTime}"` : ""} to confirm.`,
              "viewing_booked"
            );
          };

          /** A bare "retry" with nothing stored re-opens the role menu. */
          if (intent === "retry") {
            await replyWithMenu();
            continue;
          }

          // A pending name/detail step is abandoned when the sender moves on
          // to a different explicit request.
          if (
            conversation?.pendingAction === "maintenance_detail" &&
            intent !== "free_text" &&
            intent !== "maintenance"
          ) {
            saveState({ pendingAction: "" });
          }
          if (
            conversation?.pendingAction === "viewing_name" &&
            intent !== "free_text" &&
            intent !== "viewing_booking" &&
            intent !== "follow_up"
          ) {
            saveState({ pendingAction: "", pendingListingCode: "" });
          }

          // ── Pending multi-turn steps ─────────────────────────────────────

          if (conversation?.pendingAction === "link_unit") {
            const token = effectiveBody.trim().toUpperCase().replace(/\s+/g, "");
            const tenant = matches.tenants.find(
              (t) => t.unitNumber.toUpperCase().replace(/\s+/g, "") === token
            );
            if (tenant) {
              saveState({
                linkedTenantId: tenant.id,
                tenantId: tenant.id,
                pendingAction: "",
              });
              await replyZuri(
                `✅ Linked to Unit ${tenant.unitNumber}. Ask me for *my balance*, *how to pay*, or *report repair*.`,
                "account_linked",
                { role: "tenant" }
              );
              continue;
            }
            await replyZuri(
              `Please reply with your unit number (${matches.tenants.map((t) => t.unitNumber).join(", ")}) and I'll link it.`,
              "account_link_prompt"
            );
            continue;
          }

          if (
            conversation?.pendingAction === "maintenance_detail" &&
            (intent === "free_text" || intent === "maintenance")
          ) {
            await createMaintenanceTicket(effectiveBody, { fromPending: true });
            continue;
          }

          if (
            conversation?.pendingAction === "viewing_name" &&
            intent === "free_text" &&
            conversation.pendingListingCode
          ) {
            await bookViewingReply(conversation.pendingListingCode, {
              clientName: effectiveBody.trim(),
              preferredDayTime: conversation.pendingPreferredDayTime,
            });
            continue;
          }

          // ── Follow-ups ("book the second one", "claim it", …) ───────────

          if (intent === "follow_up") {
            const followText = effectiveBody.toLowerCase();
            if (/\bclaim\b/.test(followText)) {
              if (matches.scout?.verificationStatus === "verified" || matches.isPlatformOwner) {
                await scoutClaimReply(effectiveBody);
              } else {
                await replyZuri(
                  "Claiming requests is for verified scouts. Please contact the desk if you need a hand.",
                  "scout_only"
                );
              }
              continue;
            }
            if (/\bapprove\b/.test(followText)) {
              if (matches.isPlatformOwner) {
                await approveScoutReply(effectiveBody);
              } else {
                await replyZuri("Scout approvals are handled by the platform owner desk.", "owner_only");
              }
              continue;
            }
            const code = resolveListingFromFollowUp(effectiveBody, conversation);
            if (/\bbook\b/.test(followText)) {
              if (!isPlatformBranding) {
                await replyZuri(
                  `${agencyName} confirms viewings for its own listings — ${branding ? deskContactPhrase(branding) : "please contact the desk"}.`,
                  "viewing_booking"
                );
                continue;
              }
              if (code) {
                await bookViewingReply(code, { sourceText: effectiveBody });
              } else {
                await houseHunterSearchReply("available units in Eldoret");
              }
              continue;
            }
            if (code && isPlatformBranding) {
              await listingDetailsReply(code);
              continue;
            }
            await replyWithMenu();
            continue;
          }

          // ── Role-scoped dispatch ─────────────────────────────────────────

          const denyRole = async (message: string, intentName: string) => {
            await replyZuri(message, intentName);
          };

          if (intent === "executive_brief" || intent === "occupancy_snapshot" || intent === "collections_snapshot") {
            const variant: "brief" | "occupancy" | "collections" =
              intent === "executive_brief" ? "brief" : intent === "occupancy_snapshot" ? "occupancy" : "collections";
            if (matches.isAgencyOwner) {
              await executiveSnapshot(variant);
            } else if (zuriRole === "landlord") {
              await landlordReportReply();
            } else if (zuriRole === "tenant") {
              await denyRole(
                "That agency report is for the owner desk. I can help with your own unit — try *my balance* or *how to pay*.",
                "privacy_role_guard"
              );
            } else if (zuriRole === "verified_scout") {
              await denyRole(
                "Scouts don't have access to agency financials. Try *open requests* or *unit matching*.",
                "privacy_role_guard"
              );
            } else {
              await denyRole(
                "That report needs a verified owner or landlord account. If that's you, reply *link* and I'll verify this number.",
                "privacy_role_guard"
              );
            }
            continue;
          }

          if (intent === "landlord_portfolio" || intent === "payout_status") {
            if (zuriRole === "landlord") {
              await landlordReportReply();
            } else if (matches.isAgencyOwner) {
              await executiveSnapshot("brief");
            } else if (zuriRole === "tenant") {
              await denyRole(
                "Payouts and collections are landlord/owner information. I can check your own balance instead — try *my balance*.",
                "privacy_role_guard"
              );
            } else if (zuriRole === "verified_scout") {
              await denyRole(
                "Scouts don't have access to payouts or commissions. Try *open requests*.",
                "privacy_role_guard"
              );
            } else {
              await denyRole(
                "That needs a verified landlord or owner account. Reply *link* if that is you.",
                "privacy_role_guard"
              );
            }
            continue;
          }

          if (intent === "tenant_balance") {
            if (currentLinkedTenantId()) {
              await tenantBalanceReply();
            } else if (zuriRole === "landlord" && matches.tenants.length === 0) {
              await landlordReportReply();
            } else if (zuriRole === "verified_scout") {
              await denyRole(
                "Scouts can't view tenant balances. Try *open requests* or *unit matching*.",
                "privacy_role_guard"
              );
            } else if (matches.isAgencyOwner) {
              await denyRole(
                "As the owner desk, ask for an *executive brief* — or give me a tenant's phone/unit in the dashboard to look up one invoice.",
                "owner_use_brief"
              );
            } else {
              await tenantBalanceReply();
            }
            continue;
          }

          if (intent === "payment_guidance") {
            await paymentGuidanceReply();
            continue;
          }

          if (intent === "maintenance") {
            if (zuriRole === "tenant" || zuriRole === "landlord" || currentLinkedTenantId()) {
              await createMaintenanceTicket(effectiveBody);
            } else if (matches.isAgencyOwner) {
              await denyRole(
                "Repairs are logged by the tenant/landlord on their unit. The *executive brief* shows open maintenance counts.",
                "owner_use_brief"
              );
            } else {
              await denyRole(
                "I need a linked tenancy to log a repair. Reply *link* to verify, or contact the desk.",
                "maintenance_link_needed"
              );
            }
            continue;
          }

          if (intent === "open_client_requests") {
            if (zuriRole === "verified_scout" || matches.isPlatformOwner) {
              await scoutOpenRequestsReply();
            } else {
              await denyRole(
                "Client requests are for verified scouts on the Scout Portal. If you're house hunting, try *find a house*.",
                "scout_only"
              );
            }
            continue;
          }

          if (intent === "claim_request_slot") {
            if (zuriRole === "verified_scout" || (matches.isPlatformOwner && matches.scout)) {
              await scoutClaimReply(effectiveBody);
            } else if (matches.isPlatformOwner) {
              await replyZuri(
                "Your platform-owner view has no scout claim slot — open the Scout Portal to claim as a scout.",
                "scout_claim_no_profile"
              );
            } else {
              await denyRole(
                "Claiming requests is for verified scouts. If you're house hunting, try *find a house*.",
                "scout_only"
              );
            }
            continue;
          }

          if (intent === "unit_matching") {
            if (zuriRole === "verified_scout" || matches.isPlatformOwner) {
              await scoutUnitMatchingReply(effectiveBody);
            } else {
              await denyRole(
                "Unit matching for scouts matches live units to open client requests. House hunters can use *find a house*.",
                "scout_only"
              );
            }
            continue;
          }

          if (intent === "scout_approvals") {
            if (matches.isPlatformOwner) {
              await scoutApprovalsReply();
            } else {
              await denyRole("Scout approvals are handled by the platform owner desk.", "owner_only");
            }
            continue;
          }

          if (intent === "approve_scout") {
            if (matches.isPlatformOwner) {
              await approveScoutReply(effectiveBody);
            } else {
              await denyRole("Scout approvals are handled by the platform owner desk.", "owner_only");
            }
            continue;
          }

          if (intent === "agency_switch") {
            await agencySwitchReply(effectiveBody);
            continue;
          }

          if (intent === "listing_search" && isPlatformBranding) {
            await houseHunterSearchReply(effectiveBody);
            continue;
          }

          if (intent === "listing_details" && isPlatformBranding) {
            const code = extractListingCode(effectiveBody);
            if (code) {
              await listingDetailsReply(code);
              continue;
            }
          }

          if (intent === "viewing_fee") {
            await viewingFeeReply(effectiveBody);
            continue;
          }

          if (intent === "viewing_booking") {
            if (!isPlatformBranding) {
              await replyZuri(
                `${agencyName} confirms viewings for its own listings — ${branding ? deskContactPhrase(branding) : "please contact the desk"}.`,
                "viewing_booking"
              );
              continue;
            }
            const stateNow = getWhatsAppConversationState(agencyId, from);
            const code =
              extractListingCode(effectiveBody) ||
              resolveListingFromFollowUp(effectiveBody, stateNow) ||
              stateNow?.lastListingCode ||
              "";
            if (code) {
              await bookViewingReply(code, { sourceText: effectiveBody });
            } else if (/\b(find|search|available|bedsitter|bedroom|house|unit|listing)\b/i.test(effectiveBody)) {
              await houseHunterSearchReply(effectiveBody);
            } else {
              await bookViewingReply("", { sourceText: effectiveBody });
            }
            continue;
          }

          /**
           * Landlord free-text keeps the original portfolio digest behaviour
           * (occupancy, collections, arrears, portal link) — dispatched with
           * its idempotency key so a Meta retry never double-sends.
           */
          if (zuriRole === "landlord" && matches.landlord && intent === "free_text") {
            const summary = await withDatabaseReady(() =>
              buildLandlordPortfolioSummary(agencyId, matches.landlord!)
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
            saveState({ lastIntent: "portfolio_update" });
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

          /**
           * Platform-owner / scout free text stays in-role (the legacy AI
           * engine cannot see those personas and would downgrade them to
           * guest) — answer with the role menu instead.
           */
          if (
            intent === "free_text" &&
            (matches.isAgencyOwner || zuriRole === "verified_scout")
          ) {
            await replyWithMenu();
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
          let aiIntent: string = decision.action;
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
              aiIntent = "fallback";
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
            templateName: aiIntent === "fallback" ? "" : "ai_reply",
            allowOptOutReply: decision.action === "opt_out",
          }).catch(() => ({ status: "failed" as const }));

          processed.push({
            from,
            agencyId,
            role: roleLabel,
            intent: aiIntent,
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
    // Never fall back to a guessable shared secret in production; an unset
    // WHATSAPP_VERIFY_TOKEN (or accepted alias) answers 503.
    allowLegacyFallback: process.env.NODE_ENV !== "production",
    production: process.env.NODE_ENV === "production",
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
