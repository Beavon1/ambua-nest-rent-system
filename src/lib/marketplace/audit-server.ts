/** PostgreSQL adapter for the pure Anti-Scam Audit Gate (server only). */
import crypto from "crypto";
import { and, desc, eq, gte, inArray, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  houseRequests,
  listingPhoneHistory,
  marketplaceAgents,
  marketplaceAuditSettings,
  propertyListings,
  whatsappInboundLog,
  type MarketplaceAgentRow,
  type PropertyListingRow,
} from "@/db/schema";
import {
  auditConfigFromEnv,
  evaluateListingAudit,
  fetchTikTokOEmbed,
  resolveAuditConfig,
  type AuditConfig,
  type AuditListing,
  type AuditStatus,
  type ListingAuditResult,
  type PhoneChange,
} from "./tiktok-audit";
import { resolveTikTokVideo, tiktokVideoUrl } from "./tiktok";
import { normalizeKenyanPhone } from "../phone";
import {
  buildPhoneHistoryEntry,
  type ListingPhoneSource,
  type ListingPhoneType,
} from "./phone-history";

export interface RunListingAuditInput {
  agent: MarketplaceAgentRow;
  listing: AuditListing;
  /** Raw short/canonical link. Defaults to the listing's canonical URL. */
  rawUrl?: string;
  currentListingId?: string;
  fetchImpl?: typeof fetch;
  postInquiryPhoneChange?: boolean;
}

/** Load the optional DB policy row, with environment values taking precedence. */
export async function loadMarketplaceAuditConfig(): Promise<Partial<AuditConfig>> {
  let stored: Partial<AuditConfig> = {};
  try {
    const [row] = await db
      .select()
      .from(marketplaceAuditSettings)
      .where(eq(marketplaceAuditSettings.id, "default"))
      .limit(1);
    if (row) {
      stored = {
        denylistHandles: Array.isArray(row.denylistHandles) ? row.denylistHandles : [],
        denylistNames: Array.isArray(row.denylistNames) ? row.denylistNames : [],
        rentBands: row.rentBands && typeof row.rentBands === "object" ? row.rentBands : {},
        firstPostProbationListings: row.firstPostProbationListings,
        phoneChangeWindowDays: row.phoneChangeWindowDays,
      };
    }
  } catch {
    // A pre-0022 database must fail closed to the built-in policy, not publish.
  }
  const env = auditConfigFromEnv();
  return { ...stored, ...env };
}

async function duplicateListings(videoId: string, currentListingId?: string) {
  if (!videoId) return [];
  const conditions = [eq(propertyListings.tiktokVideoId, videoId)];
  if (currentListingId) conditions.push(ne(propertyListings.id, currentListingId));
  return db
    .select({
      listingId: propertyListings.id,
      agentId: propertyListings.agentId,
      eldoretArea: propertyListings.eldoretArea,
      county: propertyListings.county,
    })
    .from(propertyListings)
    .where(and(...conditions))
    .limit(100);
}

/**
 * A phone swap is suspicious when a saved web/WhatsApp inquiry for the same
 * listing (or one of the old/new contact numbers) predates it. This evidence is
 * loaded server-side; a scout cannot suppress it by omitting a client flag.
 */
async function hasPostInquiryEvidence(listing: AuditListing, changes: PhoneChange[]): Promise<boolean> {
  const times = changes.map((change) => new Date(change.changedAt).getTime()).filter(Number.isFinite);
  if (!times.length) return false;
  const since = new Date(Math.min(...times) - 30 * 24 * 60 * 60 * 1000);
  const phones = [...new Set(changes.flatMap((change) => [change.oldPhone ?? "", change.newPhone ?? ""]).flatMap((phone) => {
    const canonical = normalizeKenyanPhone(phone);
    return canonical ? [phone, canonical] : [phone];
  }).filter(Boolean))];
  const code = listing.listingCode?.trim() || "";
  const requestEvidence: Array<ReturnType<typeof eq>> = [];
  if (code) requestEvidence.push(eq(houseRequests.listingCode, code));
  if (phones.length) requestEvidence.push(inArray(houseRequests.clientPhone, phones));
  const [request] = requestEvidence.length
    ? await db.select({ id: houseRequests.id }).from(houseRequests).where(and(gte(houseRequests.createdAt, since), or(...requestEvidence))).limit(1)
    : [];
  if (request) return true;

  const identifiers = [...new Set([listing.id, code].filter((value): value is string => Boolean(value?.trim())))];
  if (!identifiers.length) return false;
  const [inbound] = await db
    .select({ messageId: whatsappInboundLog.messageId })
    .from(whatsappInboundLog)
    .where(and(
      gte(whatsappInboundLog.receivedAt, since),
      or(...identifiers.map((identifier) => sql`${whatsappInboundLog.matchedListingIds}::text LIKE ${`%${identifier}%`}`))
    ))
    .limit(1);
  return Boolean(inbound);
}

async function recentPhoneChanges(agentId: string, windowDays: number): Promise<PhoneChange[]> {
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({
      oldPhone: listingPhoneHistory.oldPhone,
      newPhone: listingPhoneHistory.newPhone,
      changedAt: listingPhoneHistory.changedAt,
      source: listingPhoneHistory.source,
    })
    .from(listingPhoneHistory)
    .where(and(eq(listingPhoneHistory.agentId, agentId), gte(listingPhoneHistory.changedAt, since)))
    .orderBy(desc(listingPhoneHistory.changedAt))
    .limit(100);
  return rows.map((row) => ({ ...row, changedAt: row.changedAt.toISOString() }));
}

/**
 * Resolve + verify a TikTok listing and evaluate it with current DB evidence.
 * Any failure to load security evidence becomes a blocked audit, never a live
 * listing. Legacy R2 manager listings bypass only the TikTok-specific policy.
 */
export async function runListingAudit(input: RunListingAuditInput): Promise<ListingAuditResult> {
  const { agent, listing } = input;
  const fetchImpl = input.fetchImpl ?? fetch;
  const config = await loadMarketplaceAuditConfig();
  const isTikTok = Boolean(listing.tiktokVideoId || listing.tiktokVideoUrl);
  if (!isTikTok && agent.accountType !== "scout_only") {
    return evaluateListingAudit({ agent, listing, config, skipPolicy: true });
  }

  const rawUrl = input.rawUrl || listing.tiktokVideoUrl || (listing.tiktokVideoId ? tiktokVideoUrl(listing.tiktokVideoId, agent.tiktokHandle) : "");
  let resolved: Awaited<ReturnType<typeof resolveTikTokVideo>>;
  try {
    resolved = await resolveTikTokVideo(rawUrl, fetchImpl);
  } catch (error) {
    resolved = { ok: false, error: error instanceof Error ? error.message : "TikTok link could not be resolved." };
  }
  if (!resolved.ok) {
    return evaluateListingAudit({
      agent,
      listing: { ...listing, tiktokVideoUrl: rawUrl || listing.tiktokVideoUrl },
      config,
      videoExists: false,
      oembedError: resolved.error,
    });
  }

  const resolvedListing: AuditListing = {
    ...listing,
    tiktokVideoId: resolved.videoId,
    tiktokVideoUrl: resolved.videoUrl,
  };
  let duplicates: Awaited<ReturnType<typeof duplicateListings>> = [];
  let phoneChanges: PhoneChange[] = [];
  let inquiryEvidence = false;
  try {
    const resolvedConfig = resolveAuditConfig(config);
    [duplicates, phoneChanges] = await Promise.all([
      duplicateListings(resolved.videoId, input.currentListingId),
      recentPhoneChanges(agent.id, resolvedConfig.phoneChangeWindowDays),
    ]);
    inquiryEvidence = await hasPostInquiryEvidence(resolvedListing, phoneChanges);
  } catch {
    return evaluateListingAudit({
      agent,
      listing: resolvedListing,
      config,
      videoExists: false,
      oembedError: "Audit evidence could not be loaded; the listing is held closed.",
    });
  }

  try {
    const metadata = await fetchTikTokOEmbed(resolved.videoUrl, fetchImpl);
    return evaluateListingAudit({
      agent,
      listing: resolvedListing,
      config,
      duplicates,
      phoneChanges,
      oembed: metadata,
      resolvedHandle: resolved.handle,
      videoExists: true,
      postInquiryPhoneChange: input.postInquiryPhoneChange || inquiryEvidence,
    });
  } catch (error) {
    return evaluateListingAudit({
      agent,
      listing: resolvedListing,
      config,
      duplicates,
      phoneChanges,
      videoExists: false,
      oembedError: error instanceof Error ? error.message : "TikTok oEmbed could not verify the video.",
      resolvedHandle: resolved.handle,
      postInquiryPhoneChange: input.postInquiryPhoneChange || inquiryEvidence,
    });
  }
}

/** Another convenient entry point for callers that already have a raw URL. */
export async function auditListingWithDatabase(input: RunListingAuditInput): Promise<ListingAuditResult> {
  return runListingAudit(input);
}

/** JSONB columns written after every create/edit audit. */
export function auditPatch(result: ListingAuditResult): Partial<PropertyListingRow> {
  return {
    auditStatus: result.auditStatus as AuditStatus,
    riskScore: result.riskScore,
    auditFlags: result.auditFlags as unknown as Record<string, unknown>[],
    oembedMetadata: result.oembed ?? {},
    auditedAt: new Date(),
  };
}

export interface ListingPhoneChangeInput {
  phoneType: ListingPhoneType;
  oldPhone: string;
  newPhone: string;
}

/** Append every actual Call/WhatsApp change; never update or delete history. */
export async function recordListingPhoneChanges(
  listingId: string,
  agentId: string,
  changes: ListingPhoneChangeInput[],
  changedBy: string,
  source: ListingPhoneSource = "scout",
  changedAt = new Date()
): Promise<void> {
  const entries = changes
    .map((change) =>
      buildPhoneHistoryEntry({
        listingId,
        agentId,
        phoneType: change.phoneType,
        oldPhone: change.oldPhone,
        newPhone: change.newPhone,
        changedBy,
        source,
        changedAt,
      })
    )
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
  if (!entries.length) return;
  await db.insert(listingPhoneHistory).values(
    entries.map((entry) => ({
      id: `phone_${crypto.randomBytes(10).toString("hex")}`,
      listingId: entry.listingId,
      agentId: entry.agentId,
      phoneType: entry.phoneType,
      oldPhone: entry.oldPhone,
      newPhone: entry.newPhone,
      changedBy: entry.changedBy,
      source: entry.source,
      changedAt: entry.changedAt,
    }))
  );
}

export async function getListingPhoneHistory(listingId: string) {
  return db
    .select()
    .from(listingPhoneHistory)
    .where(eq(listingPhoneHistory.listingId, listingId))
    .orderBy(desc(listingPhoneHistory.changedAt))
    .limit(100);
}

/** Keep the probation counter derived from the actual live ledger. */
export async function syncApprovedListingsCount(agentId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`COUNT(*)::int` })
    .from(propertyListings)
    .where(and(eq(propertyListings.agentId, agentId), eq(propertyListings.moderationStatus, "live")));
  const count = Number(row?.total ?? 0);
  await db.update(marketplaceAgents).set({ approvedListingsCount: count, updatedAt: new Date() }).where(eq(marketplaceAgents.id, agentId));
  return count;
}

/** Convert stored history rows into the pure audit input shape. */
export function phoneHistoryAuditInput(rows: Array<{ changedAt: Date; source: string; oldPhone: string; newPhone: string }>): PhoneChange[] {
  return rows.map((row) => ({
    changedAt: row.changedAt,
    source: row.source,
    oldPhone: row.oldPhone,
    newPhone: row.newPhone,
  }));
}
