/**
 * Per-agency WhatsApp channel routing (multi-tenant isolation).
 *
 * THE RULE
 *
 *   An inbound event belongs to the agency that owns the Meta channel it
 *   arrived on: `phone_number_id` first (globally unique), `waba_id` second.
 *   There is NO "first agency", NO "default agency" and NO environment
 *   fallback — an event from a number nobody has attached is acknowledged and
 *   dropped, so it can never be answered with another workspace's brand, till,
 *   paybill or tenant data.
 *
 * WHY A SECOND TABLE
 *
 *   `whatsapp_connections` is the older one-row-per-agency integration (routing
 *   key, automation, templates). `agency_whatsapp_channels` (migration 0037) is
 *   the sanitised mapping table the spec asks for: one row per Meta channel,
 *   tokens wrapped with a DEDICATED key (`WHATSAPP_TOKEN_ENC_KEY`), an explicit
 *   `is_active` switch and an explicit `is_sandbox_only` switch. Channel rows
 *   are consulted first; the legacy connection remains a per-agency fallback so
 *   existing deployments keep working.
 *
 *   Both paths are strictly `agency_id`-scoped, so the fallback can never mix
 *   two agencies. Both carry the same sandbox semantics: a sandbox channel may
 *   read listings and answer questions, but it must never deliver a live
 *   invoice, balance, receipt or payout note to a real customer.
 */
import crypto from "crypto";
import { normalizeAccessToken } from "./whatsapp-access-token";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { agencyWhatsappChannels } from "@/db/schema";
import {
  decryptChannelToken,
  diagnoseChannelToken,
  encryptChannelToken,
  hasChannelToken,
  tokenKeyStatus,
  tokenKeyVersion,
  type StoredTokenIssue,
  type TokenKeyStatus,
} from "./whatsapp-token-crypto";

/** Message classes the sandbox switch understands. */
export type WhatsAppSendKind =
  | "chat"
  | "invoice"
  | "balance"
  | "receipt"
  | "report"
  | "otp"
  | "reminder"
  | "notice";

/**
 * Classes that may reach a real customer. Everything here is blocked on a
 * sandbox-only channel: a sandbox must never bill, receipt or reveal a balance,
 * and a code sent from a sandbox number could not be verified anyway.
 */
export const LIVE_SEND_KINDS: readonly WhatsAppSendKind[] = [
  "invoice",
  "balance",
  "receipt",
  "report",
  "otp",
];

/**
 * TRUE when a sandbox-only channel must refuse this send.
 *
 * Pure, so the send path, the tools and the tests agree. A normal chat reply is
 * still allowed in sandbox (the operator can see the desk working) but anything
 * financial is refused.
 */
export function sandboxBlocksLiveSend(input: {
  isSandboxOnly: boolean;
  kind: WhatsAppSendKind;
}): boolean {
  if (!input.isSandboxOnly) return false;
  return LIVE_SEND_KINDS.includes(input.kind);
}

/**
 * Words that mean "I am asking about my own money".
 *
 * Used twice: to decide whether a sandbox channel must refuse a reply (it may
 * say hello, it may not quote a balance), and to decide whether an unverified
 * or ambiguous sender should be stepped up with an OTP instead of answered.
 * Pure and exported so both decisions are unit-tested.
 */
const FINANCIAL_QUESTION =
  /\b(balance|invoice|receipt|statement|arrears|owe|owing|overdue|paid|payment|payments|rent|deposit|refund|commission|payout|payouts|water bill|bill|bills|account|mpesa|m-pesa|till|paybill)\b/i;

/** TRUE when the message is asking about money/account data. */
export function asksForAccountData(body: string): boolean {
  return FINANCIAL_QUESTION.test(body ?? "");
}

/**
 * The polite English line a sandbox channel sends instead of a live answer.
 * Plain, warm, and it never quotes a figure or a payment rail.
 */
export function sandboxChannelNotice(): string {
  return "Thank you for your message. This WhatsApp number is currently set up for testing only, so I am not able to share invoices, balances, receipts or account details from it. Please contact the office directly and the team will help you there.";
}

/** Minimal channel shape the pure router needs (no ciphertext, no secrets). */
export interface ChannelRouteCandidate {
  id: string;
  agencyId: string;
  phoneNumberId: string;
  wabaId: string;
  isActive: boolean;
  isSandboxOnly: boolean;
  keyVersion: number;
  /** TRUE when a ciphertext is stored (checked without decrypting). */
  hasToken: boolean;
}

export interface ChannelMatch {
  channelId: string;
  agencyId: string;
  phoneNumberId: string;
  wabaId: string;
  isSandboxOnly: boolean;
  keyVersion: number;
  /** `phone_number_id` | `waba_id` */
  matchedBy: "phone_number_id" | "waba_id";
}

export type ChannelRouteReason =
  | ""
  | "unknown_channel"
  | "inactive_channel"
  | "missing_number_id"
  | "no_token";

export interface ChannelRouteResult {
  match: ChannelMatch | null;
  reason: ChannelRouteReason;
}

/**
 * Strict router over a list of channels. Pure and deterministic.
 *
 * Precedence: an exact `phone_number_id` match wins; `waba_id` is only used when
 * no number id was supplied or none matched. A channel that matches but is
 * switched off resolves to `inactive_channel` — never to another agency.
 */
export function matchChannelRoute(
  channels: readonly ChannelRouteCandidate[],
  input: { phoneNumberId?: string; wabaId?: string }
): ChannelRouteResult {
  const phoneNumberId = (input.phoneNumberId ?? "").trim();
  const wabaId = (input.wabaId ?? "").trim();

  if (phoneNumberId) {
    const byNumber = channels.find((row) => row.phoneNumberId === phoneNumberId);
    if (byNumber) {
      if (!byNumber.isActive) return { match: null, reason: "inactive_channel" };
      if (!byNumber.hasToken) return { match: null, reason: "no_token" };
      return {
        match: {
          channelId: byNumber.id,
          agencyId: byNumber.agencyId,
          phoneNumberId: byNumber.phoneNumberId,
          wabaId: byNumber.wabaId,
          isSandboxOnly: byNumber.isSandboxOnly,
          keyVersion: byNumber.keyVersion,
          matchedBy: "phone_number_id",
        },
        reason: "",
      };
    }
  }

  if (wabaId) {
    const byWaba = channels.filter((row) => row.wabaId && row.wabaId === wabaId);
    // Ambiguity is refusal, not a coin toss: a WABA shared by two rows cannot
    // identify one agency.
    if (byWaba.length > 1) return { match: null, reason: "unknown_channel" };
    const row = byWaba[0];
    if (row) {
      if (!row.isActive) return { match: null, reason: "inactive_channel" };
      if (!row.hasToken) return { match: null, reason: "no_token" };
      return {
        match: {
          channelId: row.id,
          agencyId: row.agencyId,
          phoneNumberId: row.phoneNumberId,
          wabaId: row.wabaId,
          isSandboxOnly: row.isSandboxOnly,
          keyVersion: row.keyVersion,
          matchedBy: "waba_id",
        },
        reason: "",
      };
    }
  }

  return { match: null, reason: phoneNumberId || wabaId ? "unknown_channel" : "missing_number_id" };
}

/** Log-safe channel fingerprint: ids + flags, never a token. */
export function channelFingerprint(channel: {
  id?: string;
  agencyId?: string;
  phoneNumberId?: string;
  isSandboxOnly?: boolean;
  keyVersion?: number;
}): string {
  return [
    `id=${channel.id ?? ""}`,
    `agency=${channel.agencyId ?? ""}`,
    `pnid=${channel.phoneNumberId ?? ""}`,
    `sandbox=${channel.isSandboxOnly ? "yes" : "no"}`,
    `key=v${channel.keyVersion ?? 1}`,
  ].join(" ");
}

function toCandidate(row: {
  id: string;
  agencyId: string;
  phoneNumberId: string;
  wabaId: string;
  isActive: boolean;
  isSandboxOnly: boolean;
  keyVersion: number;
  encryptedAccessToken: string;
}): ChannelRouteCandidate {
  return {
    id: row.id,
    agencyId: row.agencyId,
    phoneNumberId: row.phoneNumberId,
    wabaId: row.wabaId,
    isActive: row.isActive,
    isSandboxOnly: row.isSandboxOnly,
    keyVersion: row.keyVersion,
    hasToken: hasChannelToken(row.encryptedAccessToken),
  };
}

/** Loads the channel attached to a Meta `phone_number_id` (any agency). */
export async function findChannelByPhoneNumberId(phoneNumberId: string) {
  const id = (phoneNumberId ?? "").trim();
  if (!id) return null;
  const [row] = await db
    .select()
    .from(agencyWhatsappChannels)
    .where(eq(agencyWhatsappChannels.phoneNumberId, id))
    .limit(1);
  return row ?? null;
}

/** Loads every channel attached to a WABA id (a WABA can hold several numbers). */
export async function findChannelsByWabaId(wabaId: string) {
  const id = (wabaId ?? "").trim();
  if (!id) return [];
  return db
    .select()
    .from(agencyWhatsappChannels)
    .where(eq(agencyWhatsappChannels.wabaId, id));
}

/**
 * Resolves the agency for an inbound event from the channel table.
 *
 * Fails closed: unknown, inactive or token-less channels never borrow another
 * workspace's identity.
 */
export async function resolveInboundChannel(input: {
  phoneNumberId?: string;
  wabaId?: string;
}): Promise<ChannelRouteResult> {
  const phoneNumberId = (input.phoneNumberId ?? "").trim();
  const wabaId = (input.wabaId ?? "").trim();

  const candidates: ChannelRouteCandidate[] = [];
  if (phoneNumberId) {
    const row = await findChannelByPhoneNumberId(phoneNumberId);
    if (row) candidates.push(toCandidate(row));
  }
  if (!candidates.length && wabaId) {
    for (const row of await findChannelsByWabaId(wabaId)) {
      candidates.push(toCandidate(row));
    }
  }
  if (!candidates.length) {
    return {
      match: null,
      reason: phoneNumberId || wabaId ? "unknown_channel" : "missing_number_id",
    };
  }
  return matchChannelRoute(candidates, { phoneNumberId, wabaId });
}

/** Every channel attached to one workspace, newest first (no ciphertext). */
export async function listAgencyChannels(agencyId: string) {
  if (!agencyId) return [];
  return db
    .select()
    .from(agencyWhatsappChannels)
    .where(eq(agencyWhatsappChannels.agencyId, agencyId))
    .orderBy(desc(agencyWhatsappChannels.createdAt));
}

/**
 * The channel an outbound message should leave through.
 *
 * Live channels win over sandbox channels so a workspace that keeps a test
 * number alongside its real one still bills from the real one. When only a
 * sandbox channel exists the caller receives it *with* `isSandboxOnly: true`
 * and is expected to refuse financial sends.
 */
export async function resolveOutboundChannel(agencyId: string): Promise<{
  channel: Awaited<ReturnType<typeof listAgencyChannels>>[number] | null;
  token: string;
  isSandboxOnly: boolean;
  keyStatus: TokenKeyStatus;
  /**
   * Active channels that hold a ciphertext but could not be read right now
   * (wrong key, wrong envelope, rotated key). Log-safe. Surfaced so the caller
   * can say WHY it is not using the channel table instead of silently falling
   * back to the legacy connection — a stale fallback is a fault, not a default.
   */
  unreadable: Array<{ channelId: string; issue: StoredTokenIssue; keyVersion: number }>;
}> {
  const keyStatus = tokenKeyStatus();
  if (!agencyId) {
    return { channel: null, token: "", isSandboxOnly: false, keyStatus, unreadable: [] };
  }
  const rows = await listAgencyChannels(agencyId).catch(() => []);
  const active = rows.filter((row) => row.isActive && hasChannelToken(row.encryptedAccessToken));
  const unreadable: Array<{
    channelId: string;
    issue: StoredTokenIssue;
    keyVersion: number;
  }> = [];
  const readable: Array<{
    row: Awaited<ReturnType<typeof listAgencyChannels>>[number];
    token: string;
  }> = [];
  for (const row of active) {
    const token = decryptChannelToken(row.encryptedAccessToken);
    if (token) {
      readable.push({ row, token });
    } else {
      const diagnosis = diagnoseChannelToken(row.encryptedAccessToken);
      unreadable.push({
        channelId: row.id,
        issue: diagnosis.issue,
        keyVersion: diagnosis.keyVersion,
      });
    }
  }
  // A live channel wins over a sandbox one, but only among channels whose token
  // can actually be read: an unreadable live channel must not mask a readable
  // sandbox channel, and it must never push the resolver onto another
  // credential source.
  const live = readable.find((entry) => !entry.row.isSandboxOnly);
  const chosen = live ?? readable[0] ?? null;
  if (!chosen) {
    return { channel: null, token: "", isSandboxOnly: false, keyStatus, unreadable };
  }
  return {
    channel: chosen.row,
    token: chosen.token,
    isSandboxOnly: chosen.row.isSandboxOnly,
    keyStatus,
    unreadable,
  };
}

/** TRUE when the workspace's only usable channel is a sandbox channel. */
export async function isAgencySandboxOnly(agencyId: string): Promise<boolean> {
  const resolved = await resolveOutboundChannel(agencyId);
  return Boolean(resolved.channel && resolved.isSandboxOnly && resolved.token);
}

export interface SaveChannelInput {
  agencyId: string;
  phoneNumberId: string;
  wabaId?: string;
  displayPhone?: string;
  /**
   * Plaintext token. `undefined` keeps the stored ciphertext untouched;
   * `""`/`null` clears it. The channels form is write-only and omits the field
   * when the operator has not pasted a new token, so a routine save never wipes
   * the stored credential.
   */
  accessToken?: string | null;
  isActive?: boolean;
  isSandboxOnly?: boolean;
  actorId?: string;
}

export interface SavedChannel {
  id: string;
  keyVersion: number;
  isActive: boolean;
  isSandboxOnly: boolean;
  hasToken: boolean;
}

/**
 * Attaches or updates one channel for an agency.
 *
 * `phone_number_id` is unique across the platform, so an update can never steal
 * another workspace's number: that write fails rather than re-pointing traffic.
 */
export async function saveAgencyChannel(input: SaveChannelInput): Promise<SavedChannel> {
  const phoneNumberId = (input.phoneNumberId ?? "").trim();
  if (!input.agencyId || !phoneNumberId) {
    throw new Error("agencyId and phoneNumberId are required.");
  }
  const rows = await listAgencyChannels(input.agencyId);
  const existing = rows.find((row) => row.phoneNumberId === phoneNumberId) ?? null;
  const keyVersion = tokenKeyVersion();
  const now = new Date();

  let encrypted = existing?.encryptedAccessToken ?? "";
  let storedKeyVersion = existing?.keyVersion ?? keyVersion;
  if (input.accessToken !== undefined) {
    const token = normalizeAccessToken(input.accessToken);
    if (token) {
      encrypted = encryptChannelToken(token);
      storedKeyVersion = keyVersion;
    } else {
      encrypted = "";
    }
  }

  if (existing) {
    await db
      .update(agencyWhatsappChannels)
      .set({
        wabaId: input.wabaId ?? existing.wabaId,
        displayPhone: input.displayPhone ?? existing.displayPhone,
        encryptedAccessToken: encrypted,
        keyVersion: storedKeyVersion,
        isActive: input.isActive ?? existing.isActive,
        isSandboxOnly: input.isSandboxOnly ?? existing.isSandboxOnly,
        updatedAt: now,
      })
      .where(
        and(
          eq(agencyWhatsappChannels.id, existing.id),
          eq(agencyWhatsappChannels.agencyId, input.agencyId)
        )
      );
    return {
      id: existing.id,
      keyVersion: storedKeyVersion,
      isActive: input.isActive ?? existing.isActive,
      isSandboxOnly: input.isSandboxOnly ?? existing.isSandboxOnly,
      hasToken: Boolean(encrypted),
    };
  }

  const id = `wa_ch_${crypto.randomBytes(9).toString("base64url")}`;
  await db.insert(agencyWhatsappChannels).values({
    id,
    agencyId: input.agencyId,
    wabaId: (input.wabaId ?? "").trim(),
    phoneNumberId,
    displayPhone: (input.displayPhone ?? "").trim(),
    encryptedAccessToken: encrypted,
    keyVersion: storedKeyVersion,
    isActive: input.isActive ?? true,
    isSandboxOnly: input.isSandboxOnly ?? false,
    createdAt: now,
    updatedAt: now,
  });
  return {
    id,
    keyVersion: storedKeyVersion,
    isActive: input.isActive ?? true,
    isSandboxOnly: input.isSandboxOnly ?? false,
    hasToken: Boolean(encrypted),
  };
}

/** Rotates the access token of one channel (agency-scoped). */
export async function rotateAgencyChannelToken(input: {
  agencyId: string;
  channelId: string;
  accessToken: string;
}): Promise<boolean> {
  // Same normalisation the save path applies, so a rotated token pasted with
  // a `Bearer ` prefix/quotes is stored exactly as a freshly attached one.
  const token = normalizeAccessToken(input.accessToken);
  if (!input.agencyId || !input.channelId || !token) return false;
  const encrypted = encryptChannelToken(token);
  const result = await db
    .update(agencyWhatsappChannels)
    .set({
      encryptedAccessToken: encrypted,
      keyVersion: tokenKeyVersion(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(agencyWhatsappChannels.id, input.channelId),
        eq(agencyWhatsappChannels.agencyId, input.agencyId)
      )
    )
    .returning({ id: agencyWhatsappChannels.id });
  return result.length > 0;
}

/** Switches routing on/off for one channel (agency-scoped). */
export async function setAgencyChannelActive(input: {
  agencyId: string;
  channelId: string;
  isActive: boolean;
}): Promise<boolean> {
  if (!input.agencyId || !input.channelId) return false;
  const result = await db
    .update(agencyWhatsappChannels)
    .set({ isActive: input.isActive, updatedAt: new Date() })
    .where(
      and(
        eq(agencyWhatsappChannels.id, input.channelId),
        eq(agencyWhatsappChannels.agencyId, input.agencyId)
      )
    )
    .returning({ id: agencyWhatsappChannels.id });
  return result.length > 0;
}

/** Marks a channel as sandbox-only (or promotes it to live) — agency-scoped. */
export async function setAgencyChannelSandbox(input: {
  agencyId: string;
  channelId: string;
  isSandboxOnly: boolean;
}): Promise<boolean> {
  if (!input.agencyId || !input.channelId) return false;
  const result = await db
    .update(agencyWhatsappChannels)
    .set({ isSandboxOnly: input.isSandboxOnly, updatedAt: new Date() })
    .where(
      and(
        eq(agencyWhatsappChannels.id, input.channelId),
        eq(agencyWhatsappChannels.agencyId, input.agencyId)
      )
    )
    .returning({ id: agencyWhatsappChannels.id });
  return result.length > 0;
}

/** Admin view of one agency's channels — never includes the ciphertext. */
export interface ChannelView {
  id: string;
  phoneNumberId: string;
  wabaId: string;
  displayPhone: string;
  isActive: boolean;
  isSandboxOnly: boolean;
  keyVersion: number;
  hasToken: boolean;
  createdAt: string;
  updatedAt: string;
}

export async function channelViewsForAgency(agencyId: string): Promise<ChannelView[]> {
  const rows = await listAgencyChannels(agencyId);
  return rows.map((row) => ({
    id: row.id,
    phoneNumberId: row.phoneNumberId,
    wabaId: row.wabaId,
    displayPhone: row.displayPhone,
    isActive: row.isActive,
    isSandboxOnly: row.isSandboxOnly,
    keyVersion: row.keyVersion,
    hasToken: hasChannelToken(row.encryptedAccessToken),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}
