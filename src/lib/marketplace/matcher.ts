/**
 * WhatsApp auto-matcher core.
 *
 * The store (database) and the sender (Meta Graph API) are injected so the
 * whole pipeline — dedupe → parse → match → reply — is unit-tested with an
 * in-memory store and a fake sender. `src/lib/marketplace/server.ts` supplies
 * the PostgreSQL store; `whatsapp-reply.ts` supplies the Cloud API sender.
 */
import { PUBLIC_SITE_URL, UNIT_TYPE_LABELS, formatKesShort, isUnitType } from "./constants";
import { buildHousesUrl, type ListingFilters } from "./filters";
import { intentIsSearchable, parseHouseHuntIntent, type HouseHuntIntent } from "./intent-parser";

export const MAX_MATCHES = 3;

export interface MatchedListing {
  id: string;
  listingCode: string;
  title: string;
  unitType: string;
  eldoretArea: string;
  monthlyRentKes: number;
  depositKes: number;
  availabilityStatus: string;
  agentName: string;
  agentPhone: string;
  lastConfirmedAt: string | Date | null;
}

export interface InboundTextMessage {
  messageId: string;
  fromPhone: string;
  text: string;
  /** Optional WhatsApp profile name. */
  profileName?: string;
}

export interface MatcherStore {
  /**
   * Atomically claims `messageId`. Returns FALSE when the id was already
   * processed (Meta retry / replay) so the caller can ACK without replying.
   */
  claimMessage(message: InboundTextMessage): Promise<boolean>;
  /** Top `limit` live, available listings from verified agents. */
  findMatches(filters: Partial<ListingFilters>, limit: number): Promise<MatchedListing[]>;
  /** Persists the parsed intent, matched ids and reply outcome. */
  recordOutcome(messageId: string, outcome: MatchOutcome): Promise<void>;
  /** Optional: file a house request when nothing matched (keeps the lead). */
  createHouseRequest?(input: {
    clientPhone: string;
    clientName: string;
    intent: HouseHuntIntent;
    rawText: string;
  }): Promise<void>;
}

export interface MatcherSender {
  sendText(to: string, body: string): Promise<{ ok: boolean; error?: string; waMessageId?: string }>;
}

export interface MatchOutcome {
  intent: HouseHuntIntent;
  matchedListingIds: string[];
  replyBody: string;
  replyStatus: "sent" | "failed" | "skipped";
  replyError: string;
  duplicate: boolean;
  kind: "greeting" | "matches" | "no_match" | "duplicate" | "availability" | "alert_control";
}

export interface MatcherOptions {
  store: MatcherStore;
  sender: MatcherSender;
  /** Public site base (defaults to https://www.ambuanestrealty.co.ke). */
  publicSiteUrl?: string;
  /** Agency WhatsApp for the "talk to a human" footer. */
  helpdeskPhone?: string;
  /** Optional house-alert consent command handler, called after message-id dedupe. */
  controlReply?(message: InboundTextMessage): Promise<string | null>;
}

function siteBase(options: MatcherOptions): string {
  return (options.publicSiteUrl || PUBLIC_SITE_URL).replace(/\/+$/, "");
}

function unitLabel(unitType: string): string {
  return isUnitType(unitType) ? UNIT_TYPE_LABELS[unitType] : unitType;
}

function describeIntent(intent: HouseHuntIntent): string {
  const parts: string[] = [];
  if (intent.unitType) parts.push(unitLabel(intent.unitType));
  if (intent.areas.length) parts.push(`in ${intent.areas.join(" / ")}`);
  if (intent.maxBudgetKes) parts.push(`under ${formatKesShort(intent.maxBudgetKes)}`);
  return parts.join(" ") || "a house in Eldoret";
}

function relativeConfirmed(value: string | Date | null): string {
  if (!value) return "";
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "";
  const days = Math.floor((Date.now() - date.getTime()) / 86_400_000);
  if (days <= 0) return "confirmed today";
  if (days === 1) return "confirmed yesterday";
  return `confirmed ${days} days ago`;
}

export function composeGreetingReply(options: Pick<MatcherOptions, "publicSiteUrl"> = {}): string {
  const base = (options.publicSiteUrl || PUBLIC_SITE_URL).replace(/\/+$/, "");
  return [
    "Karibu Ambua Nest Realty 🏠 — verified Eldoret house hunting.",
    "",
    "Tell me what you need, for example:",
    "• \"Bedsitter Langas 6k\"",
    "• \"1 bedroom Kapsoya under 12,000\"",
    "• \"2br Elgon View 25k\"",
    "• \"Shop Town CBD\"",
    "",
    `Or watch video walkthroughs here: ${base}/houses`,
  ].join("\n");
}

export function composeMatchReply(
  intent: HouseHuntIntent,
  listings: MatchedListing[],
  options: Pick<MatcherOptions, "publicSiteUrl" | "helpdeskPhone"> = {}
): string {
  const base = (options.publicSiteUrl || PUBLIC_SITE_URL).replace(/\/+$/, "");
  const lines: string[] = [];
  lines.push(`Top ${listings.length} available for ${describeIntent(intent)}:`);
  lines.push("");
  listings.forEach((listing, index) => {
    const confirmed = relativeConfirmed(listing.lastConfirmedAt);
    lines.push(`${index + 1}. ${listing.title} — ${unitLabel(listing.unitType)}, ${listing.eldoretArea}`);
    lines.push(`   Rent ${formatKesShort(listing.monthlyRentKes)}/month${listing.depositKes ? ` · Deposit ${formatKesShort(listing.depositKes)}` : ""}`);
    lines.push(`   ✅ Verified agent: ${listing.agentName}${confirmed ? ` · ${confirmed}` : ""}`);
    lines.push(`   🎥 ${buildHousesUrl(base, { code: listing.listingCode })}`);
    lines.push("");
  });
  lines.push(`See all matches: ${buildHousesUrl(base, { unitType: intent.unitType, areas: intent.areas, maxRentKes: intent.maxBudgetKes })}`);
  lines.push("");
  lines.push("Reply with a listing code (e.g. ANR-ELD-001) to check if it is still available.");
  return lines.join("\n");
}

export function composeNoMatchReply(
  intent: HouseHuntIntent,
  options: Pick<MatcherOptions, "publicSiteUrl" | "helpdeskPhone"> = {}
): string {
  const base = (options.publicSiteUrl || PUBLIC_SITE_URL).replace(/\/+$/, "");
  const requestUrl = new URL("/houses", `${base}/`);
  requestUrl.hash = "request";
  if (intent.unitType) requestUrl.searchParams.set("type", intent.unitType);
  if (intent.areas.length) requestUrl.searchParams.set("area", intent.areas.join(","));
  if (intent.maxBudgetKes) requestUrl.searchParams.set("max_rent", String(intent.maxBudgetKes));
  return [
    `No verified ${describeIntent(intent)} is listed right now — new videos land daily.`,
    "",
    `📋 Post a House Request so agents hunt for you: ${requestUrl.toString()}`,
    `🎥 Browse everything available: ${buildHousesUrl(base, { unitType: intent.unitType })}`,
    "",
    "We have saved your request and will message you when a match is confirmed.",
  ].join("\n");
}

export function composeAvailabilityReply(
  codes: string[],
  listings: MatchedListing[],
  options: Pick<MatcherOptions, "publicSiteUrl"> = {}
): string {
  const base = (options.publicSiteUrl || PUBLIC_SITE_URL).replace(/\/+$/, "");
  const lines: string[] = [];
  for (const code of codes) {
    const listing = listings.find((item) => item.listingCode === code);
    if (!listing) {
      lines.push(`${code}: not found or no longer live.`);
      continue;
    }
    const confirmed = relativeConfirmed(listing.lastConfirmedAt);
    const status = listing.availabilityStatus === "available" ? "✅ AVAILABLE" : listing.availabilityStatus === "reserved" ? "⏳ RESERVED" : "❌ TAKEN";
    lines.push(`${code} — ${listing.title}: ${status}${confirmed ? ` (${confirmed})` : ""}`);
    lines.push(`Rent ${formatKesShort(listing.monthlyRentKes)}/month · Agent ${listing.agentName} · Call +${listing.agentPhone}`);
    lines.push(`🎥 ${buildHousesUrl(base, { code })}`);
  }
  return lines.join("\n");
}

/**
 * Processes ONE inbound text message end to end. Never throws for business
 * reasons; infrastructure errors from the store propagate so the webhook can
 * decide how to log them.
 */
export async function processInboundWhatsAppMessage(
  message: InboundTextMessage,
  options: MatcherOptions
): Promise<MatchOutcome> {
  const intent = parseHouseHuntIntent(message.text);

  const claimed = await options.store.claimMessage(message);
  if (!claimed) {
    return {
      intent,
      matchedListingIds: [],
      replyBody: "",
      replyStatus: "skipped",
      replyError: "duplicate message_id",
      duplicate: true,
      kind: "duplicate",
    };
  }

  const composeOptions = { publicSiteUrl: siteBase(options), helpdeskPhone: options.helpdeskPhone };
  let kind: MatchOutcome["kind"];
  let replyBody: string;
  let matched: MatchedListing[] = [];
  const controlReply = options.controlReply ? await options.controlReply(message) : null;

  if (controlReply) {
    kind = "alert_control";
    replyBody = controlReply;
  } else if (intent.listingCodes.length) {
    kind = "availability";
    const found: MatchedListing[] = [];
    for (const code of intent.listingCodes.slice(0, MAX_MATCHES)) {
      const rows = await options.store.findMatches({ code, availability: "all" }, 1);
      if (rows[0]) found.push(rows[0]);
    }
    matched = found;
    replyBody = composeAvailabilityReply(intent.listingCodes.slice(0, MAX_MATCHES), found, composeOptions);
  } else if (!intentIsSearchable(intent)) {
    kind = "greeting";
    replyBody = composeGreetingReply(composeOptions);
  } else {
    matched = await options.store.findMatches(
      { unitType: intent.unitType, areas: intent.areas, maxRentKes: intent.maxBudgetKes, availability: "available" },
      MAX_MATCHES
    );
    if (matched.length) {
      kind = "matches";
      replyBody = composeMatchReply(intent, matched, composeOptions);
    } else {
      kind = "no_match";
      replyBody = composeNoMatchReply(intent, composeOptions);
      if (options.store.createHouseRequest) {
        await options.store
          .createHouseRequest({
            clientPhone: message.fromPhone,
            clientName: message.profileName ?? "",
            intent,
            rawText: message.text,
          })
          .catch(() => undefined);
      }
    }
  }

  const sent = await options.sender.sendText(message.fromPhone, replyBody);
  const outcome: MatchOutcome = {
    intent,
    matchedListingIds: matched.map((listing) => listing.id),
    replyBody,
    replyStatus: sent.ok ? "sent" : "failed",
    replyError: sent.ok ? "" : sent.error ?? "send failed",
    duplicate: false,
    kind,
  };
  await options.store.recordOutcome(message.messageId, outcome);
  return outcome;
}

/** Extracts text messages from a Meta webhook body (statuses are ignored). */
export function extractInboundTextMessages(body: unknown): InboundTextMessage[] {
  const out: InboundTextMessage[] = [];
  const entries = (body as { entry?: unknown[] } | null)?.entry;
  if (!Array.isArray(entries)) return out;
  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = (change as { value?: Record<string, unknown> })?.value;
      const contacts = (value?.contacts as Array<{ wa_id?: string; profile?: { name?: string } }> | undefined) ?? [];
      const messages = value?.messages as Array<Record<string, unknown>> | undefined;
      if (!Array.isArray(messages)) continue;
      for (const raw of messages) {
        const id = typeof raw.id === "string" ? raw.id.trim() : "";
        const from = typeof raw.from === "string" ? raw.from.replace(/[^\d]/g, "") : "";
        if (!id || !from) continue;
        let text = "";
        if (raw.type === "text") {
          text = String((raw.text as { body?: string } | undefined)?.body ?? "");
        } else if (raw.type === "button") {
          text = String((raw.button as { text?: string } | undefined)?.text ?? "");
        } else if (raw.type === "interactive") {
          const interactive = raw.interactive as { button_reply?: { title?: string }; list_reply?: { title?: string } } | undefined;
          text = interactive?.button_reply?.title ?? interactive?.list_reply?.title ?? "";
        } else {
          continue; // media / location / reactions never trigger a search
        }
        const profileName = contacts.find((contact) => contact.wa_id === from)?.profile?.name ?? "";
        out.push({ messageId: id, fromPhone: from, text: text.slice(0, 2000), profileName });
      }
    }
  }
  return out;
}
