/**
 * Server-only data access for hunter reviews and the client blacklist.
 *
 * Decisions live in `trust.ts`. This module answers factual questions from the
 * database (did this phone really engage this hunter? how many reviews has this
 * phone left?) and writes the results.
 */
import crypto from "crypto";
import { and, asc, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  clientBlacklist,
  houseRequestClaims,
  houseRequestPhoneUnlocks,
  houseRequestResponses,
  houseRequests,
  marketplaceAgents,
  propertyListings,
  scoutReviews,
  type ClientBlacklistRow,
  type ScoutReviewRow,
} from "@/db/schema";
import { normalizeKenyanPhone } from "@/lib/phone";
import { newId } from "./server";
import {
  publicReviewerName,
  redactContactDetails,
  summarizeClientCheck,
  type ClientCheckSummary,
  type ReviewStatus,
} from "./trust";

let warnedUnkeyed = false;

/**
 * Keyed hash of a canonical Kenyan phone. Keyed so a leaked table cannot be
 * reversed by enumerating the 10^9 possible numbers. The key comes from the
 * deployment's auth secret. Rotating that secret resets the dedupe history,
 * which is an acceptable failure mode.
 */
export function phoneHashFor(rawPhone: string): string | null {
  const canonical = normalizeKenyanPhone(rawPhone);
  if (!canonical) return null;
  const secret = process.env.AUTH_SECRET || process.env.SESSION_SECRET || "";
  if (!secret && process.env.NODE_ENV === "production" && !warnedUnkeyed) {
    warnedUnkeyed = true;
    console.warn("[trust] AUTH_SECRET/SESSION_SECRET is unset; phone hashes are unkeyed. Set a secret.");
  }
  const key = secret || "ambua-nest-unkeyed-phone-hash";
  return crypto.createHmac("sha256", key).update(`phone:v1:${canonical}`).digest("hex");
}

// ---------------------------------------------------------------------------
// Contact references
// ---------------------------------------------------------------------------

/**
 * True only when the reviewer's phone appears in the request trail for this
 * hunter. Two paths count:
 *  - listing code: the hunter posted that listing, and a client request that
 *    names it (inquiry) or that the hunter unlocked against it has this phone;
 *  - request code: a request with this phone that the hunter responded to,
 *    claimed or unlocked.
 * The check is server-side, so the reviewer cannot self-certify a match.
 */
export async function verifyContactReference(input: {
  scoutId: string;
  canonicalPhone: string;
  kind: "listing" | "request";
  code: string;
}): Promise<boolean> {
  const phoneMatches = (row: { clientPhone: string; requesterPhone: string }) =>
    normalizeKenyanPhone(row.clientPhone) === input.canonicalPhone ||
    normalizeKenyanPhone(row.requesterPhone) === input.canonicalPhone;

  if (input.kind === "listing") {
    const [listing] = await db
      .select({ id: propertyListings.id })
      .from(propertyListings)
      .where(and(eq(propertyListings.listingCode, input.code), eq(propertyListings.agentId, input.scoutId)))
      .limit(1);
    if (!listing) return false;

    const inquiries = await db
      .select({ clientPhone: houseRequests.clientPhone, requesterPhone: houseRequests.requesterPhone })
      .from(houseRequests)
      .where(eq(houseRequests.listingCode, input.code))
      .limit(200);
    if (inquiries.some(phoneMatches)) return true;

    const unlocked = await db
      .select({ requestId: houseRequestPhoneUnlocks.requestId })
      .from(houseRequestPhoneUnlocks)
      .where(and(eq(houseRequestPhoneUnlocks.scoutId, input.scoutId), eq(houseRequestPhoneUnlocks.listingCode, input.code)))
      .limit(200);
    const ids = [...new Set(unlocked.map((row) => row.requestId))];
    if (!ids.length) return false;
    const requests = await db
      .select({ clientPhone: houseRequests.clientPhone, requesterPhone: houseRequests.requesterPhone })
      .from(houseRequests)
      .where(inArray(houseRequests.id, ids));
    return requests.some(phoneMatches);
  }

  const [request] = await db
    .select({
      id: houseRequests.id,
      clientPhone: houseRequests.clientPhone,
      requesterPhone: houseRequests.requesterPhone,
    })
    .from(houseRequests)
    .where(eq(houseRequests.requestCode, input.code))
    .limit(1);
  if (!request || !phoneMatches(request)) return false;

  const [response, claim, unlock] = await Promise.all([
    db.select({ id: houseRequestResponses.id }).from(houseRequestResponses)
      .where(and(eq(houseRequestResponses.requestId, request.id), eq(houseRequestResponses.scoutId, input.scoutId))).limit(1),
    db.select({ id: houseRequestClaims.id }).from(houseRequestClaims)
      .where(and(eq(houseRequestClaims.requestId, request.id), eq(houseRequestClaims.scoutId, input.scoutId))).limit(1),
    db.select({ id: houseRequestPhoneUnlocks.id }).from(houseRequestPhoneUnlocks)
      .where(and(eq(houseRequestPhoneUnlocks.requestId, request.id), eq(houseRequestPhoneUnlocks.scoutId, input.scoutId))).limit(1),
  ]);
  return response.length > 0 || claim.length > 0 || unlock.length > 0;
}

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

export interface ReviewLimitFacts {
  lastSubmissionAt: number | null;
  phoneWindowCount: number;
  scoutDayCount: number;
  priorLowStarCount: number;
}

export async function gatherReviewFacts(scoutId: string, phoneHash: string, now: Date): Promise<ReviewLimitFacts> {
  const windowStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const dayStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [recent] = await db
    .select({
      lastAt: sql<string | null>`MAX(${scoutReviews.createdAt})`,
      windowCount: sql<number>`COUNT(*) FILTER (WHERE ${scoutReviews.createdAt} >= ${windowStart})::int`,
      lowStar: sql<number>`COUNT(*) FILTER (WHERE ${scoutReviews.createdAt} >= ${windowStart} AND ${scoutReviews.rating} <= 2)::int`,
    })
    .from(scoutReviews)
    .where(eq(scoutReviews.phoneHash, phoneHash));
  const [scoutDay] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(scoutReviews)
    .where(and(eq(scoutReviews.scoutId, scoutId), gte(scoutReviews.createdAt, dayStart)));
  return {
    lastSubmissionAt: recent?.lastAt ? new Date(recent.lastAt).getTime() : null,
    phoneWindowCount: Number(recent?.windowCount ?? 0),
    scoutDayCount: Number(scoutDay?.count ?? 0),
    priorLowStarCount: Number(recent?.lowStar ?? 0),
  };
}

/** Recomputes the aggregates on the scout profile from APPROVED reviews only. */
export async function recomputeScoutRating(scoutId: string): Promise<{ ratingAvg: number; reviewCount: number }> {
  const [row] = await db
    .select({
      avg: sql<number | null>`AVG(${scoutReviews.rating}) FILTER (WHERE ${scoutReviews.status} = 'APPROVED')`,
      count: sql<number>`COUNT(*) FILTER (WHERE ${scoutReviews.status} = 'APPROVED')::int`,
    })
    .from(scoutReviews)
    .where(eq(scoutReviews.scoutId, scoutId));
  const reviewCount = Number(row?.count ?? 0);
  const ratingAvg = reviewCount && row?.avg != null ? Math.round(Number(row.avg) * 10) / 10 : 0;
  await db
    .update(marketplaceAgents)
    .set({ ratingAvg, reviewCount, updatedAt: new Date() })
    .where(eq(marketplaceAgents.id, scoutId));
  return { ratingAvg, reviewCount };
}

export interface PublicReview {
  id: string;
  reviewerName: string;
  rating: number;
  comment: string;
  verifiedMatch: boolean;
  createdAt: string;
}

export async function listApprovedReviews(scoutId: string, limit: number): Promise<PublicReview[]> {
  const rows = await db
    .select()
    .from(scoutReviews)
    .where(and(eq(scoutReviews.scoutId, scoutId), eq(scoutReviews.status, "APPROVED")))
    .orderBy(desc(scoutReviews.createdAt))
    .limit(Math.max(1, Math.min(20, limit)));
  return rows.map((row) => toPublicReview(row));
}

/** Public shape: first name + last initial, contact details redacted, no reference or hash. */
export function toPublicReview(row: ScoutReviewRow): PublicReview {
  return {
    id: row.id,
    reviewerName: publicReviewerName(row.reviewerName),
    rating: row.rating,
    comment: redactContactDetails(row.comment),
    verifiedMatch: row.verifiedMatch,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function insertReview(values: {
  scoutId: string;
  reviewerName: string;
  contactRef: string;
  phoneHash: string;
  rating: number;
  comment: string;
  verifiedMatch: boolean;
  status: ReviewStatus;
  holdReason: string;
}): Promise<ScoutReviewRow> {
  const [row] = await db
    .insert(scoutReviews)
    .values({ id: newId("rev"), ...values })
    .returning();
  return row;
}

// ---------------------------------------------------------------------------
// Client blacklist
// ---------------------------------------------------------------------------

/** Non-cleared flags for a phone (any reporter). Statuses only, never the notes. */
export async function clientFlagStatuses(phoneHash: string): Promise<string[]> {
  const rows = await db
    .select({ status: clientBlacklist.status })
    .from(clientBlacklist)
    .where(and(eq(clientBlacklist.phoneHash, phoneHash), ne(clientBlacklist.status, "CLEARED")));
  return rows.map((row) => row.status);
}

/** Booking/dispatch check for a raw phone. Returns a neutral summary for `null` (no number). */
export async function clientCheckForPhone(rawPhone: string): Promise<ClientCheckSummary & { phoneHash: string | null }> {
  const phoneHash = phoneHashFor(rawPhone);
  if (!phoneHash) return { ...summarizeClientCheck([]), phoneHash: null };
  const statuses = await clientFlagStatuses(phoneHash);
  return { ...summarizeClientCheck(statuses), phoneHash };
}

/** Admin list, with reporter and hunter names joined in (not returned to scouts). */
export async function listBlacklistForAdmin(status: string, limit: number) {
  const where = status && status !== "all" ? eq(clientBlacklist.status, status) : undefined;
  return db
    .select({
      flag: clientBlacklist,
      reporterName: marketplaceAgents.fullName,
      reporterAgency: marketplaceAgents.agencyName,
    })
    .from(clientBlacklist)
    .leftJoin(marketplaceAgents, eq(marketplaceAgents.id, clientBlacklist.reportedByScoutId))
    .where(where)
    .orderBy(sql`CASE ${clientBlacklist.status} WHEN 'PENDING_REVIEW' THEN 0 WHEN 'DISPUTED' THEN 1 WHEN 'ACTIVE' THEN 2 ELSE 3 END`, desc(clientBlacklist.createdAt))
    .limit(Math.max(1, Math.min(300, limit)));
}

export async function findBlacklistFlag(id: string): Promise<ClientBlacklistRow | null> {
  const [row] = await db.select().from(clientBlacklist).where(eq(clientBlacklist.id, id)).limit(1);
  return row ?? null;
}

/** Flags a scout has filed in the last 24 hours (abuse brake). */
export async function scoutFlagsToday(scoutId: string, now: Date): Promise<number> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [row] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(clientBlacklist)
    .where(and(eq(clientBlacklist.reportedByScoutId, scoutId), gte(clientBlacklist.createdAt, since)));
  return Number(row?.count ?? 0);
}

export async function pendingFlagFor(phoneHash: string, scoutId: string): Promise<ClientBlacklistRow | null> {
  const [row] = await db
    .select()
    .from(clientBlacklist)
    .where(
      and(
        eq(clientBlacklist.phoneHash, phoneHash),
        eq(clientBlacklist.reportedByScoutId, scoutId),
        eq(clientBlacklist.status, "PENDING_REVIEW")
      )
    )
    .orderBy(asc(clientBlacklist.createdAt))
    .limit(1);
  return row ?? null;
}
