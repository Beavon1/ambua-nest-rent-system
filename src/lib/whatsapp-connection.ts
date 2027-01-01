/**
 * Per-agency WhatsApp connection resolution (multi-tenant isolation).
 *
 * THE RULE: an external agency's messages are only ever sent through that
 * agency's own WABA credentials. If the agency has not connected WhatsApp, the
 * send path degrades to a queued wa.me link — it must NEVER borrow Ambua Nest
 * Realty's platform token or phone number id.
 *
 * The platform credentials (`WHATSAPP_CLOUD_ACCESS_TOKEN` / `..._PHONE_NUMBER_ID`)
 * are used for exactly one agency: the platform owner's own workspace.
 */
import crypto from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { agencies, whatsappConnections } from "@/db/schema";
import { decryptSecret, encryptSecret, hasStoredSecret } from "./whatsapp-crypto";
import { configuredVerifyTokens } from "./whatsapp-verify";
import { listAgencyChannels, resolveOutboundChannel } from "./whatsapp-channels";
import { normalizeAccessToken, normalizeGraphApiVersion } from "./whatsapp-access-token";

export type WhatsAppProvider = "meta_cloud" | "twilio" | "custom";
export type WhatsAppConnectionStatus =
  | "not_configured"
  | "pending"
  | "connected"
  | "error"
  | "disabled";

/**
 * Which store actually supplied the token. `source` above is the coarse
 * tenant-isolation answer ("agency" vs "platform"); this is the operational
 * one support needs: a token read from `agency_whatsapp_channels` and one read
 * from the legacy `whatsapp_connections` row fail differently and are fixed
 * differently, so every sync/send log names it.
 */
export type WhatsAppTokenSource = "channel" | "legacy" | "platform" | "none";

export interface ResolvedWhatsAppConfig {
  /** Credentials that can actually be used right now. */
  configured: boolean;
  accessToken: string;
  phoneNumberId: string;
  apiVersion: string;
  provider: WhatsAppProvider;
  /** `agency` (own WABA) | `platform` (platform-owner workspace) | `none`. */
  source: "agency" | "platform" | "none";
  connectionId: string;
  status: WhatsAppConnectionStatus;
  /** Reason the config is unusable, when it is. */
  reason: string;
  /**
   * `agency_whatsapp_channels.id` when the credentials came from the channel
   * table (migration 0037); "" for the legacy connection or the platform env.
   */
  channelId: string;
  /**
   * The store the token came from: `channel` (migration 0037), `legacy`
   * (`whatsapp_connections`), `platform` (deployment env) or `none`. Distinct
   * from `source`, which stays the coarse tenant-isolation answer.
   */
  tokenSource: WhatsAppTokenSource;
  /**
   * WABA id from the SAME source as `accessToken` (the channel row when the
   * channel supplies the token, otherwise the legacy connection). Never mixed
   * across sources: a stale legacy WABA must not be paired with a channel token.
   */
  wabaId?: string;
  /**
   * TRUE when the only usable channel is a sandbox channel. Live invoices,
   * balances, receipts and payout notes must then be refused — see
   * `sandboxBlocksLiveSend`.
   */
  sandboxOnly: boolean;
}

const PLATFORM_PHONE_NUMBER_ID =
  process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() ||
  process.env.WHATSAPP_BUSINESS_PHONE_NUMBER_ID?.trim() ||
  "";

const PLATFORM_ACCESS_TOKEN = normalizeAccessToken(
  process.env.WHATSAPP_CLOUD_ACCESS_TOKEN || process.env.WHATSAPP_TOKEN
);

export const PLATFORM_API_VERSION = normalizeGraphApiVersion(
  process.env.WHATSAPP_API_VERSION || process.env.META_GRAPH_API_VERSION,
  "v21.0"
);

export function normalizeProvider(value: string | null | undefined): WhatsAppProvider {
  const clean = (value ?? "").trim().toLowerCase();
  if (clean === "twilio" || clean === "custom") return clean;
  return "meta_cloud";
}

export function normalizeConnectionStatus(
  value: string | null | undefined
): WhatsAppConnectionStatus {
  const clean = (value ?? "").trim().toLowerCase();
  if (
    clean === "connected" ||
    clean === "pending" ||
    clean === "error" ||
    clean === "disabled"
  ) {
    return clean;
  }
  return "not_configured";
}

/** Unguessable callback routing key, e.g. `wa_9f2c1d…`. */
export function generateRoutingKey(): string {
  return `wa_${crypto.randomBytes(24).toString("base64url")}`;
}

/** True when this agency is the platform owner's own workspace. */
export async function isPlatformOwnerAgency(agencyId: string): Promise<boolean> {
  if (!agencyId) return false;
  const [row] = await db
    .select({
      isPlatformOwner: agencies.isPlatformOwner,
      isPrimary: agencies.isPrimary,
    })
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);
  return Boolean(row?.isPlatformOwner || row?.isPrimary);
}

export async function loadConnection(agencyId: string) {
  const [row] = await db
    .select()
    .from(whatsappConnections)
    .where(eq(whatsappConnections.agencyId, agencyId))
    .limit(1);
  return row ?? null;
}

/**
 * Resolves the credentials to use for an agency's outbound message.
 *
 * Order: the agency's own connected WABA → (platform owner only) the deployment
 * env credentials → nothing. There is deliberately no third fallback.
 */
export async function resolveWhatsAppConfig(
  agencyId: string
): Promise<ResolvedWhatsAppConfig> {
  const empty: ResolvedWhatsAppConfig = {
    configured: false,
    accessToken: "",
    phoneNumberId: "",
    apiVersion: PLATFORM_API_VERSION,
    provider: "meta_cloud",
    source: "none",
    connectionId: "",
    status: "not_configured",
    reason: "",
    channelId: "",
    tokenSource: "none",
    sandboxOnly: false,
  };

  if (!agencyId) {
    return { ...empty, reason: "No agency scope on this request." };
  }

  /**
   * 1. Per-agency channels (migration 0037).
   *
   * Strictly this agency's rows: a live channel is preferred over a sandbox
   * channel, and a sandbox channel is returned flagged so the send path can
   * refuse anything financial. Tokens here are decrypted with the dedicated
   * WHATSAPP_TOKEN_ENC_KEY; an unreadable token is simply "not configured".
   */
  const channel = await resolveOutboundChannel(agencyId).catch(() => null);
  if (channel?.channel && channel.token) {
    return {
      configured: true,
      accessToken: normalizeAccessToken(channel.token),
      phoneNumberId: channel.channel.phoneNumberId,
      wabaId: (channel.channel.wabaId ?? "").trim(),
      apiVersion: PLATFORM_API_VERSION,
      provider: "meta_cloud",
      source: "agency",
      connectionId: "",
      status: "connected",
      reason: "",
      channelId: channel.channel.id,
      tokenSource: "channel",
      sandboxOnly: channel.isSandboxOnly,
    };
  }

  /**
   * A channel row exists but its ciphertext cannot be read. Say so loudly and
   * with the reason: falling through to the legacy row is a *fallback*, and a
   * fallback that happens silently is how a stale token ends up being sent to
   * Meta weeks later. The log line is log-safe (ids, issue, key version).
   */
  if (channel && channel.unreadable.length > 0) {
    for (const entry of channel.unreadable) {
      console.warn(
        "[whatsapp-connection] stored channel token is unreadable; not using this channel",
        {
          agencyId,
          channelId: entry.channelId,
          issue: entry.issue,
          keyVersion: entry.keyVersion,
          keyAvailable: channel.keyStatus.available,
          keyStatusReason: channel.keyStatus.reason,
        }
      );
    }
  }

  // An active channel is authoritative even when its token is missing or its
  // dedicated key is unavailable. Never silently send using an older legacy
  // token (or platform env) for the same workspace instead.
  if ((await listAgencyChannels(agencyId)).some((row) => row.isActive)) {
    return {
      ...empty,
      reason: "An active WhatsApp channel has no readable token. Check its token and encryption key.",
    };
  }

  /**
   * 2. The legacy per-agency `whatsapp_connections` row. Same isolation rule:
   * only this agency's credentials, never another workspace's.
   */
  const connection = await loadConnection(agencyId).catch(() => null);

  if (connection) {
    const status = normalizeConnectionStatus(connection.status);
    const accessToken = normalizeAccessToken(decryptSecret(connection.accessTokenEnc));
    const phoneNumberId = (connection.phoneNumberId || "").trim();

    if (status === "disabled") {
      return {
        ...empty,
        connectionId: connection.id,
        status,
        provider: normalizeProvider(connection.provider),
        tokenSource: "legacy",
        reason: "This agency has switched its WhatsApp connection off.",
      };
    }
    if (status === "connected" && accessToken && phoneNumberId) {
      return {
        configured: true,
        accessToken,
        phoneNumberId,
        apiVersion: normalizeGraphApiVersion(connection.apiVersion, PLATFORM_API_VERSION),
        wabaId: (connection.wabaId || "").trim(),
        provider: normalizeProvider(connection.provider),
        source: "agency",
        connectionId: connection.id,
        status,
        reason: "",
        channelId: "",
        tokenSource: "legacy",
        sandboxOnly: false,
      };
    }
    return {
      ...empty,
      connectionId: connection.id,
      status,
      provider: normalizeProvider(connection.provider),
      phoneNumberId,
      tokenSource: "legacy",
      reason:
        status === "error"
          ? connection.lastError || "The agency's WhatsApp connection reported an error."
          : "The agency's WhatsApp connection is not fully configured.",
    };
  }

  // No agency row: only the platform owner's own workspace may use the
  // deployment credentials. Everyone else stays in manual/queued mode.
  const platformOwner = await isPlatformOwnerAgency(agencyId).catch(() => false);
  if (platformOwner && PLATFORM_ACCESS_TOKEN && PLATFORM_PHONE_NUMBER_ID) {
    return {
      configured: true,
      accessToken: PLATFORM_ACCESS_TOKEN,
      phoneNumberId: PLATFORM_PHONE_NUMBER_ID,
      apiVersion: PLATFORM_API_VERSION,
      provider: "meta_cloud",
      source: "platform",
      connectionId: "",
      status: "connected",
      reason: "",
      channelId: "",
      tokenSource: "platform",
      sandboxOnly: false,
    };
  }

  return {
    ...empty,
    reason: platformOwner
      ? "Platform WhatsApp credentials are not configured for this deployment."
      : "This agency has not connected its own WhatsApp Business number.",
  };
}

export interface InboundRouteInput {
  phoneNumberId?: string;
  wabaId?: string;
  routingKey?: string;
}

export interface InboundRoute {
  agencyId: string;
  connectionId: string;
  source: "connection" | "platform";
  status: WhatsAppConnectionStatus;
}

/**
 * Resolves the agency that owns an inbound webhook event.
 *
 * Strict: the event's `phone_number_id` wins, then the WABA id, then the
 * unguessable routing key from the callback URL. There is no "first agency"
 * or "default agency" fallback — an unknown number is dropped instead of being
 * attributed to Ambua Nest Realty.
 */
export async function resolveInboundAgency(
  input: InboundRouteInput
): Promise<InboundRoute | null> {
  const phoneNumberId = (input.phoneNumberId ?? "").trim();
  const wabaId = (input.wabaId ?? "").trim();
  const routingKey = (input.routingKey ?? "").trim();

  if (phoneNumberId) {
    const [row] = await db
      .select()
      .from(whatsappConnections)
      .where(eq(whatsappConnections.phoneNumberId, phoneNumberId))
      .limit(1);
    if (row) {
      return {
        agencyId: row.agencyId,
        connectionId: row.id,
        source: "connection",
        status: normalizeConnectionStatus(row.status),
      };
    }
    // The platform's own number belongs to the platform owner's workspace.
    if (PLATFORM_PHONE_NUMBER_ID && phoneNumberId === PLATFORM_PHONE_NUMBER_ID) {
      const [owner] = await db
        .select({ id: agencies.id })
        .from(agencies)
        .where(sql`${agencies.isPlatformOwner} = TRUE OR ${agencies.isPrimary} = TRUE`)
        .limit(1);
      if (owner?.id) {
        return { agencyId: owner.id, connectionId: "", source: "platform", status: "connected" };
      }
    }
  }

  if (wabaId) {
    const [row] = await db
      .select()
      .from(whatsappConnections)
      .where(eq(whatsappConnections.wabaId, wabaId))
      .limit(1);
    if (row) {
      return {
        agencyId: row.agencyId,
        connectionId: row.id,
        source: "connection",
        status: normalizeConnectionStatus(row.status),
      };
    }
  }

  if (routingKey) {
    const [row] = await db
      .select()
      .from(whatsappConnections)
      .where(eq(whatsappConnections.webhookRoutingKey, routingKey))
      .limit(1);
    if (row) {
      return {
        agencyId: row.agencyId,
        connectionId: row.id,
        source: "connection",
        status: normalizeConnectionStatus(row.status),
      };
    }
  }

  return null;
}

export interface SaveConnectionInput {
  agencyId: string;
  provider: WhatsAppProvider;
  phoneNumberId: string;
  wabaId: string;
  displayPhoneNumber: string;
  apiVersion: string;
  status: WhatsAppConnectionStatus;
  /**
   * `undefined` = keep the stored value; `""`/`null` = clear it. The settings
   * form is write-only, so it omits the field entirely when the operator has
   * not typed a new one — an empty string must never silently wipe a stored
   * credential.
   */
  accessToken?: string | null;
  appSecret?: string | null;
  verifyToken?: string | null;
  lastError?: string;
  actorUserId: string;
  actorName: string;
}

/**
 * Creates or updates the single connection row for an agency and guarantees a
 * routing key exists. Credentials are encrypted before they touch the database.
 */
export async function saveConnection(input: SaveConnectionInput) {
  // Same normalisation the read path applies, so what is stored is what is used.
  input = {
    ...input,
    accessToken: input.accessToken === undefined ? undefined : normalizeAccessToken(input.accessToken),
    apiVersion: normalizeGraphApiVersion(input.apiVersion, PLATFORM_API_VERSION),
  };
  const existing = await loadConnection(input.agencyId);
  const routingKey = existing?.webhookRoutingKey || generateRoutingKey();
  const now = new Date();

  const patch: Record<string, unknown> = {
    provider: input.provider,
    phoneNumberId: input.phoneNumberId,
    wabaId: input.wabaId,
    displayPhoneNumber: input.displayPhoneNumber,
    apiVersion: input.apiVersion,
    status: input.status,
    lastError: input.lastError ?? existing?.lastError ?? "",
    updatedByUserId: input.actorUserId,
    updatedByName: input.actorName,
    updatedAt: now,
  };

  if (input.accessToken !== undefined) {
    patch.accessTokenEnc = input.accessToken ? encryptSecret(input.accessToken) : "";
  }
  if (input.appSecret !== undefined) {
    patch.appSecretEnc = input.appSecret ? encryptSecret(input.appSecret) : "";
  }
  if (input.verifyToken !== undefined) {
    patch.verifyTokenEnc = input.verifyToken ? encryptSecret(input.verifyToken) : "";
  }
  if (input.status === "connected") {
    patch.verifiedAt = now.toISOString();
  }

  if (!existing) {
    const [created] = await db
      .insert(whatsappConnections)
      .values({
        id: `wac-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: input.agencyId,
        provider: input.provider,
        phoneNumberId: input.phoneNumberId,
        wabaId: input.wabaId,
        displayPhoneNumber: input.displayPhoneNumber,
        status: input.status,
        webhookRoutingKey: routingKey,
        apiVersion: input.apiVersion,
        accessTokenEnc: input.accessToken ? encryptSecret(input.accessToken) : "",
        appSecretEnc: input.appSecret ? encryptSecret(input.appSecret) : "",
        verifyTokenEnc: input.verifyToken ? encryptSecret(input.verifyToken) : "",
        lastError: input.lastError ?? "",
        createdByUserId: input.actorUserId,
        createdByName: input.actorName,
        updatedByUserId: input.actorUserId,
        updatedByName: input.actorName,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return created;
  }

  const [updated] = await db
    .update(whatsappConnections)
    .set(patch)
    .where(eq(whatsappConnections.agencyId, input.agencyId))
    .returning();
  return updated;
}

/** Rotates the callback routing key (invalidates the old callback URL). */
export async function rotateRoutingKey(agencyId: string, actorName: string) {
  const [updated] = await db
    .update(whatsappConnections)
    .set({
      webhookRoutingKey: generateRoutingKey(),
      updatedByName: actorName,
      updatedAt: new Date(),
    })
    .where(eq(whatsappConnections.agencyId, agencyId))
    .returning();
  return updated ?? null;
}

/** Records that an inbound event reached this connection (health card). */
export async function touchConnectionEvent(connectionId: string): Promise<void> {
  if (!connectionId) return;
  await db
    .update(whatsappConnections)
    .set({ lastEventAt: new Date(), updatedAt: new Date() })
    .where(eq(whatsappConnections.id, connectionId))
    .catch(() => undefined);
}

/**
 * Browser-safe view of a connection: no ciphertext, no plaintext token — only
 * presence flags and masked previews.
 */
export interface WhatsAppConnectionView {
  configured: boolean;
  provider: WhatsAppProvider;
  phoneNumberId: string;
  wabaId: string;
  displayPhoneNumber: string;
  status: WhatsAppConnectionStatus;
  apiVersion: string;
  routingKey: string;
  webhookPath: string;
  hasAccessToken: boolean;
  hasAppSecret: boolean;
  hasVerifyToken: boolean;
  lastEventAt: string;
  lastError: string;
  updatedByName: string;
  updatedAt: string;
  credentialSource: "agency" | "platform" | "none";
  keyAvailable: boolean;
}

export async function describeConnection(
  agencyId: string
): Promise<WhatsAppConnectionView> {
  const [connection, resolved, channels, keyAvailable] = await Promise.all([
    loadConnection(agencyId).catch(() => null),
    resolveWhatsAppConfig(agencyId).catch(() => null),
    listAgencyChannels(agencyId).catch(() => []),
    Promise.resolve(
      Boolean(
        (process.env.WHATSAPP_CONFIG_KEY?.trim() ||
          process.env.SESSION_SECRET?.trim() ||
          process.env.AUTH_SECRET?.trim() ||
          process.env.ADMIN_ACCESS_CODE?.trim() ||
          "").length >= 8
      )
    ),
  ]);

  const activeChannel = channels.find((row) => row.id === resolved?.channelId)
    ?? channels.find((row) => row.isActive && !row.isSandboxOnly)
    ?? channels.find((row) => row.isActive);
  return {
    configured: Boolean(resolved?.configured && resolved.source === "agency"),
    provider: normalizeProvider(connection?.provider),
    phoneNumberId: activeChannel?.phoneNumberId || connection?.phoneNumberId || "",
    wabaId: activeChannel?.wabaId || connection?.wabaId || "",
    displayPhoneNumber: activeChannel?.displayPhone || connection?.displayPhoneNumber || "",
    status: activeChannel ? (resolved?.configured ? "connected" : "pending") : normalizeConnectionStatus(connection?.status),
    apiVersion: normalizeGraphApiVersion(connection?.apiVersion, PLATFORM_API_VERSION),
    routingKey: connection?.webhookRoutingKey || "",
    webhookPath: connection?.webhookRoutingKey
      ? `/api/whatsapp/webhook/${connection.webhookRoutingKey}`
      : "",
    hasAccessToken: activeChannel ? Boolean(activeChannel.encryptedAccessToken) : hasStoredSecret(connection?.accessTokenEnc),
    hasAppSecret: hasStoredSecret(connection?.appSecretEnc),
    hasVerifyToken: hasStoredSecret(connection?.verifyTokenEnc),
    lastEventAt: connection?.lastEventAt
      ? connection.lastEventAt.toISOString()
      : "",
    lastError: connection?.lastError || "",
    updatedByName: connection?.updatedByName || "",
    updatedAt: connection?.updatedAt ? connection.updatedAt.toISOString() : "",
    credentialSource: resolved?.source ?? "none",
    keyAvailable,
  };
}

/** Verifies the Meta `X-Hub-Signature-256` header against an agency secret. */
export function verifySignatureWithSecret(
  rawBody: string,
  header: string,
  appSecret: string
): boolean {
  if (!appSecret) return false;
  const expected =
    "sha256=" + crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const a = Buffer.from(header || "");
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** The agency's own verify token, or the platform's shared one. */
export async function agencyVerifyToken(
  agencyId: string
): Promise<{ token: string; source: "agency" | "platform" }> {
  const connection = await loadConnection(agencyId).catch(() => null);
  const stored = decryptSecret(connection?.verifyTokenEnc);
  if (stored) return { token: stored, source: "agency" };
  return {
    // Same variable names and normalisation the handshake itself accepts, so a
    // value copied out of this helper into Meta always verifies.
    token: configuredVerifyTokens()[0] ?? "",
    source: "platform",
  };
}

/** Used by the webhook to reject events for disabled/errored connections. */
export async function connectionAcceptsInbound(
  route: { agencyId: string; connectionId: string }
): Promise<boolean> {
  if (!route.connectionId) return true; // platform owner's own number
  const [row] = await db
    .select({ status: whatsappConnections.status })
    .from(whatsappConnections)
    .where(
      and(
        eq(whatsappConnections.id, route.connectionId),
        eq(whatsappConnections.agencyId, route.agencyId)
      )
    )
    .limit(1);
  if (!row) return false;
  const status = normalizeConnectionStatus(row.status);
  return status === "connected" || status === "pending";
}
