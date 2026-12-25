/**
 * Server-side TikTok / Anti-Scam Audit Gate.
 *
 * The policy in this file is deliberately pure: routes supply a resolved video,
 * oEmbed metadata and database facts, while tests can supply the same facts
 * directly. Network access is confined to the two async functions at the bottom
 * and always uses TikTok's allowlisted hosts, manual redirect hops and timeouts.
 */
import {
  normalizeTikTokHandle,
  parseTikTokVideoLink,
  resolveTikTokVideo,
  tiktokVideoUrl,
  TIKTOK_VIDEO_ID_PATTERN,
} from "./tiktok";
import { canonicalArea, normalizeAreaKey } from "./constants";
import { findEldoretLocationAlias, isCompleteApproximateLocation } from "./location";

export type AuditStatus = "clean" | "flagged_review" | "blocked";
export type AuditSeverity = "review" | "block";

export interface AuditFlag {
  code: string;
  severity: AuditSeverity;
  message: string;
  /** Contribution to risk_score (0–100). */
  risk: number;
  /** Optional evidence, never a raw phone number. */
  detail?: string;
}

export interface TikTokOEmbedMetadata {
  author_unique_id?: string;
  author_nickname?: string;
  authorHandle?: string;
  authorNickname?: string;
  title?: string;
  html?: string;
  thumbnail_url?: string;
  provider_name?: string;
  [key: string]: unknown;
}

export interface AuditAgent {
  id: string;
  accountType?: string;
  verificationStatus: string;
  trustedBypass?: boolean;
  tiktokHandle?: string | null;
  allowedSecondaryHandles?: string[] | null;
  primaryCounty?: string;
  primaryCity?: string;
  operatingEstates?: string[] | null;
  /** Legacy text[] profile field; used as a fallback for older profiles. */
  eldoretAreas?: string[] | null;
  approvedListingsCount?: number;
  verifiedAt?: Date | string | null;
}

export interface AuditListing {
  id?: string;
  agentId?: string;
  listingCode?: string;
  title?: string;
  description?: string;
  unitType?: string;
  eldoretArea?: string;
  county?: string;
  city?: string;
  monthlyRentKes?: number;
  /**
   * Optional one-off viewing fee (KES). Informational only: it is never added to
   * `monthlyRentKes`, so it cannot shift the rent-band anomaly checks.
   */
  viewingFeeKes?: number | null;
  tiktokVideoId?: string | null;
  tiktokVideoUrl?: string | null;
  /** A non-TikTok R2 URL is a hard error for scout_only accounts. */
  videoUrl?: string;
  amenities?: string[];
}

export interface DuplicateListing {
  listingId?: string;
  id?: string;
  agentId: string;
  eldoretArea?: string;
  county?: string;
}

export interface PhoneChange {
  oldPhone?: string;
  newPhone?: string;
  changedAt: Date | string;
  source?: string;
}

export interface RentBand {
  minKes: number;
  maxKes: number;
}

export interface AuditConfig {
  denylistHandles: string[];
  denylistNames: string[];
  /** Keys are `unitType`, `estate`, or `unitType:estate`; values are KES bands. */
  rentBands: Record<string, RentBand>;
  firstPostProbationListings: number;
  phoneChangeWindowDays: number;
  /** 0 disables fuzzy matching; exact denylist matches always remain blocks. */
  fuzzyThreshold: number;
}

export interface ListingAuditInput {
  agent: AuditAgent;
  listing: AuditListing;
  /** `null` explicitly means oEmbed could not verify the canonical video. */
  oembed?: TikTokOEmbedMetadata | null;
  oembedError?: string;
  videoExists?: boolean;
  duplicates?: DuplicateListing[];
  /** Alias accepted by callers that load existing listings from a repository. */
  existingListings?: DuplicateListing[];
  phoneChanges?: PhoneChange[];
  config?: Partial<AuditConfig>;
  now?: Date;
  resolvedHandle?: string;
  postInquiryPhoneChange?: boolean;
  /** Internal legacy/R2 path: no TikTok policy facts need to be collected. */
  skipPolicy?: boolean;
}

export interface ListingAuditResult {
  audit_status: AuditStatus;
  auditStatus: AuditStatus;
  risk_score: number;
  riskScore: number;
  /** Structured flags suitable for JSONB and AdminQueue. */
  audit_flags: AuditFlag[];
  auditFlags: AuditFlag[];
  flagCodes: string[];
  /** Flags suppressed by a trusted bypass, retained for the admin evidence trail. */
  bypassedFlags: AuditFlag[];
  allFlags: AuditFlag[];
  oembed: TikTokOEmbedMetadata | null;
  oEmbedMetadata: TikTokOEmbedMetadata | null;
  canonicalVideoUrl: string;
  videoId: string;
  handle: string;
  decision: "approve" | "hold" | "block";
  moderationStatus: "live" | "pending" | "rejected";
  reasons: string[];
}

export const TIKTOK_AUDIT_HOSTS = new Set([
  "tiktok.com",
  "www.tiktok.com",
  "m.tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com",
]);
export const TIKTOK_OEMBED_ENDPOINT = "https://www.tiktok.com/oembed";
export const AUDIT_RESOLVE_TIMEOUT_MS = 5000;
export const AUDIT_MAX_REDIRECT_HOPS = 3;

/** Exact normalized variants are blocked; fuzzy variants only go to review. */
export const DEFAULT_DENYLIST_HANDLES = [
  "cribhunterseldoret",
  "cribhuntereldoret",
  "cribhunters",
  "cribhunter",
];
export const DEFAULT_DENYLIST_NAMES = ["Crib Hunters Eldoret", "Crib Hunter Eldoret"];

export const DEFAULT_RENT_BANDS: Record<string, RentBand> = {
  bedsitter: { minKes: 3000, maxKes: 30000 },
  "1br": { minKes: 5000, maxKes: 45000 },
  "2br": { minKes: 10000, maxKes: 90000 },
  "3br_plus": { minKes: 15000, maxKes: 180000 },
  commercial_shop: { minKes: 10000, maxKes: 250000 },
  // A few common Eldoret adjustments make luxury/furnished outliers visible
  // without turning every normal listing into a review item.
  "1br:kapsoya": { minKes: 6000, maxKes: 50000 },
  "2br:kapsoya": { minKes: 12000, maxKes: 100000 },
  "1br:pioneer": { minKes: 5000, maxKes: 40000 },
  "2br:pioneer": { minKes: 10000, maxKes: 80000 },
  "1br:westindies": { minKes: 5000, maxKes: 40000 },
  "2br:westindies": { minKes: 10000, maxKes: 80000 },
};

/** These flags can never be suppressed by trusted_bypass. */
export const HARD_BLOCK_FLAG_CODES = new Set([
  "agent_missing",
  "suspended_account",
  "denylist_hit",
  "impersonator_exact",
  "unresolvable_url",
  "video_not_found",
  "duplicate_video_id_conflict",
  "r2_media_not_allowed",
]);

/**
 * Review flags a trusted scout may bypass. Phone-change flags intentionally
 * remain active: the bypass is not a licence to swap contact details after an
 * inquiry, and every change is still written to listing_phone_history.
 */
export const TRUSTED_BYPASS_REVIEW_CODES = new Set([
  "handle_mismatch",
  "vague_location",
  "secondary_page_post",
  "first_post_probation",
  "out_of_county",
  "outside_operating_estates",
  "multi_county_spam",
  "duplicate_video_estate",
  "price_outlier",
  "price_too_low",
  "suspicious_bait",
  "luxury_furnished_outlier",
]);

export function normalizeHandleForAudit(raw: unknown): string {
  const value = normalizeTikTokHandle(raw ?? "");
  return (value || String(raw ?? "")).toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function normalizeAuditText(raw: unknown): string {
  return String(raw ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function parseJsonArray(value: string | undefined): string[] {
  if (!value?.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(String).map((item) => item.trim()).filter(Boolean);
  } catch {
    // Comma-separated environment values are also supported.
  }
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function parseJsonObject<T>(value: string | undefined): T | null {
  if (!value?.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as T) : null;
  } catch {
    return null;
  }
}

/** Environment configuration is optional and fail-safe when malformed. */
export function auditConfigFromEnv(env: Record<string, string | undefined> = process.env): Partial<AuditConfig> {
  const handles = parseJsonArray(env.SCOUT_AUDIT_DENYLIST_HANDLES || env.TIKTOK_DENYLIST_HANDLES || env.AUDIT_DENYLIST_HANDLES);
  const names = parseJsonArray(env.SCOUT_AUDIT_DENYLIST_NAMES || env.AUDIT_DENYLIST_NAMES);
  const bands = parseJsonObject<Record<string, RentBand>>(env.SCOUT_RENT_BANDS || env.RENT_BANDS || env.AUDIT_RENT_BANDS) ?? undefined;
  const probation = Number(env.SCOUT_FIRST_POST_PROBATION_LISTINGS ?? env.FIRST_POST_PROBATION_LISTINGS);
  const windowDays = Number(env.SCOUT_PHONE_CHANGE_WINDOW_DAYS ?? env.PHONE_CHANGE_WINDOW_DAYS);
  return {
    ...(handles.length ? { denylistHandles: handles } : {}),
    ...(names.length ? { denylistNames: names } : {}),
    ...(bands ? { rentBands: bands } : {}),
    ...(Number.isFinite(probation) && probation >= 0 ? { firstPostProbationListings: Math.floor(probation) } : {}),
    ...(Number.isFinite(windowDays) && windowDays > 0 ? { phoneChangeWindowDays: Math.floor(windowDays) } : {}),
  };
}

export function resolveAuditConfig(overrides: Partial<AuditConfig> = {}): AuditConfig {
  const env = auditConfigFromEnv();
  const merged = { ...env, ...overrides };
  const bands: Record<string, RentBand> = { ...DEFAULT_RENT_BANDS };
  for (const [key, band] of Object.entries(merged.rentBands ?? {})) {
    const minKes = Number(band?.minKes ?? (band as unknown as { min?: number })?.min);
    const maxKes = Number(band?.maxKes ?? (band as unknown as { max?: number })?.max);
    if (Number.isFinite(minKes) && Number.isFinite(maxKes) && minKes >= 0 && maxKes >= minKes) {
      bands[key] = { minKes, maxKes };
    }
  }
  return {
    // An empty/missing stored override must not silently disable the built-in
    // anti-impersonator protections. Environment and explicit non-empty policy
    // values still replace the defaults.
    denylistHandles: merged.denylistHandles?.length ? merged.denylistHandles : DEFAULT_DENYLIST_HANDLES,
    denylistNames: merged.denylistNames?.length ? merged.denylistNames : DEFAULT_DENYLIST_NAMES,
    rentBands: bands,
    firstPostProbationListings: Math.max(0, Math.floor(merged.firstPostProbationListings ?? 2)),
    phoneChangeWindowDays: Math.max(1, Math.floor(merged.phoneChangeWindowDays ?? 7)),
    fuzzyThreshold: Math.max(0, Math.min(1, merged.fuzzyThreshold ?? 0.82)),
  };
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[b.length];
}

function fuzzyMatch(value: string, candidate: string, threshold: number): boolean {
  if (!value || !candidate || threshold <= 0) return false;
  if (value.length < 7 || candidate.length < 7) return false;
  const distance = levenshtein(value, candidate);
  const similarity = 1 - distance / Math.max(value.length, candidate.length);
  return similarity >= threshold || (distance <= 1 && Math.max(value.length, candidate.length) >= 10);
}

function flag(code: string, severity: AuditSeverity, message: string, risk: number, detail?: string): AuditFlag {
  return { code, severity, message, risk, ...(detail ? { detail } : {}) };
}

function addFlag(flags: AuditFlag[], next: AuditFlag): void {
  if (!flags.some((item) => item.code === next.code)) flags.push(next);
}

function videoIdFromListing(listing: AuditListing): string {
  if (listing.tiktokVideoId && TIKTOK_VIDEO_ID_PATTERN.test(listing.tiktokVideoId)) return listing.tiktokVideoId;
  if (listing.tiktokVideoUrl) {
    const parsed = parseTikTokVideoLink(listing.tiktokVideoUrl);
    if (parsed.kind === "canonical") return parsed.videoId;
  }
  return "";
}

function handleFromListing(listing: AuditListing): string {
  if (!listing.tiktokVideoUrl) return "";
  const parsed = parseTikTokVideoLink(listing.tiktokVideoUrl);
  return parsed.kind === "canonical" ? parsed.handle : "";
}

function bandFor(config: AuditConfig, unitType: string, estate: string): RentBand | null {
  const unit = normalizeAuditText(unitType);
  const area = normalizeAreaKey(estate);
  const candidates = [`${unit}:${area}`, unit, area];
  for (const candidate of candidates) {
    for (const [key, band] of Object.entries(config.rentBands)) {
      const normalizedKey = normalizeAuditText(key).replace(/[^a-z0-9]/g, "");
      const normalizedCandidate = normalizeAuditText(candidate);
      if (normalizedKey === normalizedCandidate) return band;
    }
  }
  return null;
}

/**
 * Location policy for the real Eldoret house-hunter workflow.
 *
 * A Uasin Gishu corridor/estate plus an approximate landmark is a **complete**
 * location — "1 bedroom to let along Kisumu Road near Tamasha", "near Ndupawa",
 * "near Unit Homes", "near Kona Junction" all pass without an exact plot,
 * building or apartment name (that is what protects the viewing fee).
 *
 * Only vague city-only strings ("Eldoret" on its own) and locations outside the
 * scout's registered county are held for review.
 */
function locationFlags(input: ListingAuditInput, flags: AuditFlag[]): void {
  const { agent, listing } = input;
  const primaryCounty = agent.primaryCounty || "Uasin Gishu";
  const county = listing.county || primaryCounty;
  const countyKey = normalizeAuditText(county);
  const primaryKey = normalizeAuditText(primaryCounty);
  if (countyKey.includes("multi") || /[,;/]/.test(county) || countyKey.split("").length > 80) {
    addFlag(flags, flag("multi_county_spam", "review", "The listing contains multiple counties or suspicious location spam.", 18, county));
  }
  if (countyKey !== primaryKey) {
    addFlag(flags, flag("out_of_county", "review", `Listing county ${county} is outside the scout's registered county ${primaryCounty}.`, 24, county));
  }

  const operating = agent.operatingEstates?.length ? agent.operatingEstates : agent.eldoretAreas ?? [];
  const area = (listing.eldoretArea ?? "").trim();
  const areaLandmark = findEldoretLocationAlias(area);
  const captionLandmark = findEldoretLocationAlias(`${listing.title ?? ""} ${listing.description ?? ""}`);
  const approximate = Boolean(areaLandmark || captionLandmark);

  // "Eldoret" alone (or a blank area) tells a house-hunter nothing about where
  // to meet, so it is held for review until a road/estate + landmark is given.
  if (!isCompleteApproximateLocation(area, listing.title, listing.description)) {
    addFlag(
      flags,
      flag(
        "vague_location",
        "review",
        "Location is too vague. Name the road/estate and a nearby landmark (e.g. '1 bedroom to let along Kisumu Road near Tamasha') — never the exact plot or apartment name.",
        15,
        area || listing.city
      )
    );
  }

  if (area && operating.length) {
    const allowed = new Set(operating.map((item) => normalizeAreaKey(item)));
    if (!allowed.has(normalizeAreaKey(area))) {
      // An approximate landmark/corridor ("near Ndupawa") is a complete Uasin
      // Gishu location, not an estate mismatch. A *different canonical estate*
      // (Kapsoya vs Langas) still needs review.
      const canonical = canonicalArea(area);
      if (canonical || !approximate) {
        addFlag(flags, flag("outside_operating_estates", "review", `Estate ${area} is outside the scout's registered operating estates.`, 20, area));
      }
    }
  }
}

function priceFlags(input: ListingAuditInput, config: AuditConfig, flags: AuditFlag[]): void {
  const { listing } = input;
  // `viewing_fee_kes` is a separate one-off charge and is deliberately never
  // added to the monthly rent here: a KES 500 viewing fee must not push a
  // KES 12,000 bedsitter out of its rent band.
  const rent = Number(listing.monthlyRentKes);
  if (!Number.isFinite(rent) || rent <= 0) {
    addFlag(flags, flag("price_missing", "review", "Monthly rent is missing or invalid.", 20));
    return;
  }
  const band = bandFor(config, listing.unitType ?? "", listing.eldoretArea ?? "");
  if (!band) return;
  if (rent < band.minKes) {
    addFlag(flags, flag("price_too_low", "review", `Rent KES ${rent} is below the ${listing.unitType || "unit"} band minimum KES ${band.minKes}.`, 25));
    if (rent < Math.max(1000, band.minKes * 0.5)) {
      addFlag(flags, flag("suspicious_bait", "review", "Suspiciously cheap bait pricing detected.", 30));
    }
  }
  if (rent > band.maxKes) {
    addFlag(flags, flag("price_outlier", "review", `Rent KES ${rent} exceeds the ${listing.unitType || "unit"} band maximum KES ${band.maxKes}.`, 25));
  }
  const text = `${listing.title ?? ""} ${listing.description ?? ""} ${(listing.amenities ?? []).join(" ")}`.toLowerCase();
  if (/luxury|furnished|serviced apartment|penthouse/.test(text) && rent > band.maxKes * 0.8) {
    addFlag(flags, flag("luxury_furnished_outlier", "review", "Luxury/furnished description with an outlying rent needs review.", 20));
  }
}

function phoneFlags(input: ListingAuditInput, config: AuditConfig, flags: AuditFlag[], now: Date): void {
  const cutoff = now.getTime() - config.phoneChangeWindowDays * 24 * 60 * 60 * 1000;
  const changes = (input.phoneChanges ?? []).filter((change) => {
    const time = change.changedAt instanceof Date ? change.changedAt.getTime() : new Date(change.changedAt).getTime();
    return Number.isFinite(time) && time >= cutoff && time <= now.getTime() + 60_000;
  });
  if (changes.length > 1) {
    addFlag(flags, flag("rapid_phone_changes", "review", `${changes.length} phone edits in ${config.phoneChangeWindowDays} days require review.`, 25));
  }
  const inquiry = input.postInquiryPhoneChange || changes.some((change) => /inquiry|enquiry|whatsapp/i.test(change.source ?? ""));
  if (inquiry) {
    addFlag(flags, flag("post_inquiry_phone_swap", "review", "A phone number changed after a tenant inquiry.", 35));
  }
}

function finalize(input: ListingAuditInput, allFlags: AuditFlag[], config: AuditConfig, now: Date): ListingAuditResult {
  const { agent, listing } = input;
  const trusted = Boolean(agent?.trustedBypass) && agent?.verificationStatus === "verified";
  const active: AuditFlag[] = [];
  const bypassed: AuditFlag[] = [];
  for (const item of allFlags) {
    const hard = item.severity === "block" || HARD_BLOCK_FLAG_CODES.has(item.code);
    // Only the explicitly reviewable flags may be bypassed. In particular,
    // post-inquiry phone swaps and rapid contact edits always require review;
    // hard blocks are never suppressible.
    const bypassable = trusted && !hard && TRUSTED_BYPASS_REVIEW_CODES.has(item.code);
    if (bypassable) bypassed.push(item);
    else active.push(item);
  }
  const blocked = active.some((item) => item.severity === "block" || HARD_BLOCK_FLAG_CODES.has(item.code));
  const status: AuditStatus = blocked ? "blocked" : active.length ? "flagged_review" : "clean";
  const riskScore = blocked ? 100 : Math.min(100, active.reduce((sum, item) => sum + item.risk, 0));
  const videoId = videoIdFromListing(listing);
  const handle = input.resolvedHandle || handleFromListing(listing) || String(input.oembed?.author_unique_id ?? input.oembed?.authorHandle ?? "");
  const canonicalVideoUrl = listing.tiktokVideoUrl || (videoId ? tiktokVideoUrl(videoId, handle) : "");
  const decision = status === "blocked" ? "block" : status === "flagged_review" ? "hold" : "approve";
  const moderationStatus = status === "blocked" ? "rejected" : status === "flagged_review" || agent?.verificationStatus !== "verified" ? "pending" : "live";
  return {
    audit_status: status,
    auditStatus: status,
    risk_score: riskScore,
    riskScore,
    audit_flags: active,
    auditFlags: active,
    flagCodes: active.map((item) => item.code),
    bypassedFlags: bypassed,
    allFlags,
    oembed: input.oembed ?? null,
    oEmbedMetadata: input.oembed ?? null,
    canonicalVideoUrl,
    videoId,
    handle,
    decision,
    moderationStatus,
    reasons: active.map((item) => item.message),
  };
}

/**
 * Evaluate all policy inputs without I/O. `oembed: null` is intentionally a
 * hard failure; omitting it lets pure policy tests supply a resolved handle.
 */
export function evaluateListingAudit(input: ListingAuditInput): ListingAuditResult {
  const config = resolveAuditConfig(input.config);
  const now = input.now ?? new Date();
  const flags: AuditFlag[] = [];
  const { agent, listing } = input;

  if (input.skipPolicy) {
    // Legacy R2 submissions skip TikTok/location policy, but never skip the
    // account safety checks. This matters when an admin re-audits a suspended
    // profile or a missing profile is supplied by a caller.
    if (!agent) {
      addFlag(flags, flag("agent_missing", "block", "No marketplace profile is attached to this listing.", 100));
    } else if (agent.verificationStatus === "suspended") {
      addFlag(flags, flag("suspended_account", "block", "The agent account is suspended.", 100));
    }
    return finalize(input, flags, config, now);
  }

  if (!agent) {
    addFlag(flags, flag("agent_missing", "block", "No verified marketplace profile is attached to this listing.", 100));
    return finalize(input, flags, config, now);
  }
  if (agent.verificationStatus === "suspended") {
    addFlag(flags, flag("suspended_account", "block", "The scout account is suspended.", 100));
  } else if (agent.verificationStatus === "flagged") {
    addFlag(flags, flag("account_flagged", "review", "The scout account is flagged for review.", 20));
  } else if (agent.verificationStatus !== "verified") {
    addFlag(flags, flag("agent_not_verified", "review", "The scout profile is not verified yet.", 25));
  }

  const isTikTok = Boolean(listing.tiktokVideoId || listing.tiktokVideoUrl);
  const isScout = agent.accountType === "scout_only" || (!agent.accountType && agent.id.startsWith("scout_"));
  if (isScout && !isTikTok && listing.videoUrl) {
    addFlag(flags, flag("r2_media_not_allowed", "block", "Scout-only listings cannot use R2 media.", 100));
  }

  if (isTikTok) {
    const unresolved = input.videoExists === false || Boolean(input.oembedError) || ("oembed" in input && input.oembed === null);
    if (unresolved) {
      addFlag(flags, flag(input.oembedError ? "unresolvable_url" : "video_not_found", "block", input.oembedError || "The canonical TikTok video could not be verified.", 100, input.oembedError));
    } else {
      const metadata = input.oembed;
      const authorHandle = normalizeHandleForAudit(metadata?.author_unique_id || metadata?.authorHandle || input.resolvedHandle || handleFromListing(listing));
      const authorName = String(metadata?.author_nickname || metadata?.authorNickname || "");
      const primaryHandle = normalizeHandleForAudit(agent.tiktokHandle);
      const secondaryHandles = (agent.allowedSecondaryHandles ?? []).map(normalizeHandleForAudit).filter(Boolean);
      const verifiedHandles = new Set([primaryHandle, ...secondaryHandles].filter(Boolean));

      if (!authorHandle) {
        addFlag(flags, flag("handle_metadata_missing", "review", "TikTok oEmbed did not return a creator handle.", 20));
      } else if (!verifiedHandles.has(authorHandle)) {
        addFlag(flags, flag("handle_mismatch", "review", `Video creator @${authorHandle} does not match the verified scout handle.`, 30, authorHandle));
      } else if (secondaryHandles.includes(authorHandle) && authorHandle !== primaryHandle) {
        addFlag(flags, flag("secondary_page_post", "review", "This post belongs to an allowed secondary page and needs review.", 15, authorHandle));
      }

      const denylistHandles = new Set(config.denylistHandles.map(normalizeHandleForAudit).filter(Boolean));
      const denylistNames = new Set(config.denylistNames.map(normalizeAuditText).filter(Boolean));
      const candidates = [authorHandle, normalizeAuditText(authorName), normalizeHandleForAudit(agent.tiktokHandle), normalizeAuditText(listing.title), normalizeAuditText(listing.description)];
      let exactMatch = "";
      let fuzzy = "";
      for (const candidate of candidates) {
        if (!candidate) continue;
        for (const denied of denylistHandles) {
          if (candidate === denied || denylistNames.has(candidate)) {
            exactMatch = denied;
            break;
          }
          if (!fuzzy && fuzzyMatch(candidate, denied, config.fuzzyThreshold)) fuzzy = denied;
        }
        for (const deniedName of denylistNames) {
          const normalizedName = normalizeAuditText(deniedName);
          if (candidate === normalizedName) exactMatch = normalizedName;
          else if (!fuzzy && fuzzyMatch(candidate, normalizedName, config.fuzzyThreshold)) fuzzy = normalizedName;
        }
        if (exactMatch) break;
      }
      if (exactMatch) {
        addFlag(flags, flag("denylist_hit", "block", `Exact denylist/impersonator match: ${exactMatch}.`, 100, exactMatch));
      } else if (fuzzy) {
        addFlag(flags, flag("impersonator_fuzzy", "review", `Possible impersonator variant: ${fuzzy}.`, 35, fuzzy));
      }

      const videoId = videoIdFromListing(listing);
      const duplicates = input.duplicates ?? input.existingListings ?? [];
      for (const duplicate of duplicates) {
        const duplicateId = duplicate.listingId ?? duplicate.id;
        if (duplicateId && duplicateId === listing.id) continue;
        if (duplicate.agentId !== (listing.agentId || agent.id)) {
          addFlag(flags, flag("duplicate_video_id_conflict", "block", `TikTok video ${videoId || "(unknown)"} is already used by another agent.`, 100, duplicate.agentId));
          break;
        }
        const oldArea = normalizeAreaKey(duplicate.eldoretArea ?? "");
        const newArea = normalizeAreaKey(listing.eldoretArea ?? "");
        if (oldArea && newArea && oldArea !== newArea) {
          addFlag(flags, flag("duplicate_video_estate", "review", "The same video was recycled for an unrelated estate.", 20, duplicate.eldoretArea));
        }
      }
    }
  }

  locationFlags(input, flags);
  priceFlags(input, config, flags);

  const isProbationScout = agent.accountType !== "manager" && agent.accountType !== "admin";
  if (isProbationScout && agent.verificationStatus === "verified" && Number(agent.approvedListingsCount ?? 0) < config.firstPostProbationListings) {
    addFlag(flags, flag("first_post_probation", "review", `First-post probation: ${agent.approvedListingsCount ?? 0} approved listing(s) so far.`, 20));
  }
  phoneFlags(input, config, flags, now);

  return finalize(input, flags, config, now);
}

export class TikTokAuditError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "TikTokAuditError";
    this.code = code;
  }
}

function assertTikTokHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new TikTokAuditError("TIKTOK_URL_INVALID", "Invalid TikTok URL.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || !TIKTOK_AUDIT_HOSTS.has(url.hostname.toLowerCase())) {
    throw new TikTokAuditError("TIKTOK_HOST_DENIED", "Only allowlisted TikTok HTTPS links are accepted.");
  }
  return url;
}

/** Fetch and normalize TikTok oEmbed metadata for a canonical video URL. */
export async function fetchTikTokOEmbed(rawUrl: string, fetchImpl: typeof fetch = fetch): Promise<TikTokOEmbedMetadata> {
  const canonical = assertTikTokHttpUrl(rawUrl);
  const resolved = await resolveTikTokVideo(canonical.toString(), fetchImpl);
  if (!resolved.ok) throw new TikTokAuditError("TIKTOK_UNRESOLVABLE", resolved.error);
  const endpoint = `${TIKTOK_OEMBED_ENDPOINT}?url=${encodeURIComponent(resolved.videoUrl)}`;
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      headers: { Accept: "application/json", "User-Agent": "AmbuaNestRealty-AntiScam-Audit/1.0" },
      signal: AbortSignal.timeout(AUDIT_RESOLVE_TIMEOUT_MS),
    });
  } catch {
    throw new TikTokAuditError("TIKTOK_UNRESOLVABLE", "TikTok oEmbed could not be reached.");
  }
  if (!response.ok) {
    throw new TikTokAuditError(response.status === 404 ? "TIKTOK_VIDEO_NOT_FOUND" : "TIKTOK_UNRESOLVABLE", `TikTok oEmbed returned HTTP ${response.status}.`);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new TikTokAuditError("TIKTOK_UNRESOLVABLE", "TikTok oEmbed returned invalid JSON.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new TikTokAuditError("TIKTOK_UNRESOLVABLE", "TikTok oEmbed returned no video metadata.");
  }
  const metadata = data as TikTokOEmbedMetadata;
  // A response with none of the identifying fields is not proof of existence.
  if (!metadata.author_unique_id && !metadata.authorHandle && !metadata.title && !metadata.html) {
    throw new TikTokAuditError("TIKTOK_VIDEO_NOT_FOUND", "TikTok oEmbed did not confirm the video.");
  }
  return {
    ...metadata,
    authorHandle: metadata.author_unique_id || metadata.authorHandle || "",
    authorNickname: metadata.author_nickname || metadata.authorNickname || "",
  };
}

export interface AsyncAuditInput extends Omit<ListingAuditInput, "listing" | "oembed" | "oembedError" | "videoExists" | "resolvedHandle"> {
  listing: AuditListing;
  /** Raw canonical or short link; defaults to listing.tiktokVideoUrl. */
  rawUrl?: string;
}

/** Resolve short links safely, verify oEmbed, then evaluate the complete policy. */
export async function auditTikTokListing(input: AsyncAuditInput, fetchImpl: typeof fetch = fetch): Promise<ListingAuditResult> {
  const rawUrl = input.rawUrl || input.listing.tiktokVideoUrl || "";
  let resolved: Awaited<ReturnType<typeof resolveTikTokVideo>>;
  try {
    resolved = await resolveTikTokVideo(rawUrl, fetchImpl);
  } catch (error) {
    resolved = { ok: false, error: error instanceof Error ? error.message : "TikTok link could not be resolved." };
  }
  if (!resolved.ok) {
    return evaluateListingAudit({
      ...input,
      listing: { ...input.listing, tiktokVideoUrl: rawUrl || input.listing.tiktokVideoUrl },
      videoExists: false,
      oembedError: resolved.error,
    });
  }
  const listing: AuditListing = {
    ...input.listing,
    tiktokVideoId: resolved.videoId,
    tiktokVideoUrl: resolved.videoUrl,
  };
  try {
    const metadata = await fetchTikTokOEmbed(resolved.videoUrl, fetchImpl);
    return evaluateListingAudit({ ...input, listing, oembed: metadata, resolvedHandle: resolved.handle, videoExists: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "TikTok oEmbed could not verify the video.";
    return evaluateListingAudit({ ...input, listing, videoExists: false, oembedError: message, resolvedHandle: resolved.handle });
  }
}

/** Descriptive aliases for route handlers and integration tests. */
export const runAntiScamAudit = auditTikTokListing;
export const auditListing = evaluateListingAudit;
