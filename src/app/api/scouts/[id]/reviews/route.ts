import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents, scoutReviews } from "@/db/schema";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { corsHeaders, preflight, publicJson } from "@/lib/marketplace/cors";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { normalizeKenyanPhone } from "@/lib/phone";
import { isUniqueViolation } from "@/lib/marketplace/server";
import {
  checkReviewLimits,
  decideReviewPublication,
  normalizeContactReference,
  parseRatingInput,
  REVIEW_RULES,
} from "@/lib/marketplace/trust";
import {
  clientFlagStatuses,
  gatherReviewFacts,
  insertReview,
  listApprovedReviews,
  phoneHashFor,
  recomputeScoutRating,
  toPublicReview,
  verifyContactReference,
} from "@/lib/marketplace/trust-server";

export const dynamic = "force-dynamic";

const METHODS = "GET, POST, OPTIONS";

const reviewSchema = z.object({
  reviewerName: z.string().trim().min(2, "Enter your name.").max(REVIEW_RULES.maxReviewerNameChars),
  phone: z.string().trim().min(9, "Enter the phone number you used with the hunter.").max(20),
  contactRef: z
    .string()
    .trim()
    .min(8, "Enter the listing code (ANR-ELD-…) or request code (REQ-ELD-…) from your enquiry.")
    .max(20),
  rating: z.union([z.number(), z.string()]),
  comment: z.string().trim().max(REVIEW_RULES.maxCommentChars).optional().default(""),
});

export async function OPTIONS(request: NextRequest) {
  return preflight(request, METHODS);
}

function jsonResponse(request: NextRequest, status: number, body: Record<string, unknown>, retryAfterSeconds?: number) {
  const headers: Record<string, string> = { ...corsHeaders(request, METHODS), "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };
  if (retryAfterSeconds) headers["Retry-After"] = String(Math.max(1, Math.ceil(retryAfterSeconds)));
  return new Response(JSON.stringify(body), { status, headers });
}

function jsonError(request: NextRequest, status: number, body: Record<string, unknown>, retryAfterSeconds?: number) {
  return jsonResponse(request, status, body, retryAfterSeconds);
}

/**
 * GET /api/scouts/[id]/reviews — public hunter rating. Only APPROVED reviews,
 * with first name + last initial and contact details redacted.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return withDatabaseReady(async () => {
    const [scout] = await db
      .select({
        id: marketplaceAgents.id,
        fullName: marketplaceAgents.fullName,
        agencyName: marketplaceAgents.agencyName,
        ratingAvg: marketplaceAgents.ratingAvg,
        reviewCount: marketplaceAgents.reviewCount,
      })
      .from(marketplaceAgents)
      .where(and(eq(marketplaceAgents.id, id), eq(marketplaceAgents.verificationStatus, "verified")))
      .limit(1);
    if (!scout) {
      return publicJson(request, { error: "Hunter not found", code: "NOT_FOUND" }, { status: 404, methods: METHODS });
    }
    const limit = Number(request.nextUrl.searchParams.get("limit") ?? "10");
    const reviews = await listApprovedReviews(scout.id, Number.isFinite(limit) ? limit : 10);
    return publicJson(
      request,
      {
        scout: { id: scout.id, name: scout.fullName, agencyName: scout.agencyName },
        ratingAvg: Number(scout.ratingAvg) || 0,
        reviewCount: Number(scout.reviewCount) || 0,
        reviews,
      },
      { methods: METHODS }
    );
  });
}

/**
 * POST /api/scouts/[id]/reviews — rate & review a hunter. Public, because the
 * reviewer is a tenant. Trust comes from the server-side checks, in order:
 *   1. IP rate limit, then the phone-hash cooldown, phone cap and hunter cap;
 *   2. one review per phone per hunter (409);
 *   3. the contact reference must match the request/listing trail (or the
 *      review is held);
 *   4. the publication rules in `decideReviewPublication` (blacklist holds,
 *      payment-dispute and repeat low-star holds).
 * Only the reviewer's phone hash is stored, never the number.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const ipLimit = checkRateLimit({
    key: "scout-review",
    limit: 10,
    windowMs: 10 * 60 * 1000,
    identity: clientIpFromRequest(request),
  });
  if (!ipLimit.ok) {
    return jsonError(request, 429, { error: "Too many requests. Please wait a few minutes.", code: "RATE_LIMITED" }, ipLimit.retryAfterMs / 1000);
  }

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = reviewSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(request, 422, { error: parsed.error.issues[0]?.message ?? "Invalid review", code: "VALIDATION" });
  }
  const rating = parseRatingInput(parsed.data.rating);
  if (rating === null) {
    return jsonError(request, 422, { error: "Choose a rating from 1 to 5 stars.", code: "RATING_INVALID", field: "rating" });
  }
  const canonicalPhone = normalizeKenyanPhone(parsed.data.phone);
  const phoneHash = phoneHashFor(parsed.data.phone);
  if (!canonicalPhone || !phoneHash) {
    return jsonError(request, 422, { error: "Enter a valid Kenyan phone number (07XX XXX XXX).", code: "PHONE_INVALID", field: "phone" });
  }
  const reference = normalizeContactReference(parsed.data.contactRef);
  if (!reference) {
    return jsonError(request, 422, {
      error: "That reference does not look right. Use the listing code (ANR-ELD-001) or request code (REQ-ELD-001) from your enquiry.",
      code: "REFERENCE_INVALID",
      field: "contactRef",
    });
  }

  return withDatabaseReady(async () => {
    const [scout] = await db
      .select({ id: marketplaceAgents.id })
      .from(marketplaceAgents)
      .where(and(eq(marketplaceAgents.id, id), eq(marketplaceAgents.verificationStatus, "verified")))
      .limit(1);
    if (!scout) {
      return jsonError(request, 404, { error: "Hunter not found.", code: "NOT_FOUND" });
    }

    const [duplicate] = await db
      .select({ id: scoutReviews.id })
      .from(scoutReviews)
      .where(and(eq(scoutReviews.scoutId, scout.id), eq(scoutReviews.phoneHash, phoneHash)))
      .limit(1);
    if (duplicate) {
      return jsonError(request, 409, { error: "You have already reviewed this hunter.", code: "DUPLICATE_REVIEW" });
    }

    const now = new Date();
    const facts = await gatherReviewFacts(scout.id, phoneHash, now);
    const limits = checkReviewLimits({
      lastSubmissionAt: facts.lastSubmissionAt,
      phoneWindowCount: facts.phoneWindowCount,
      scoutDayCount: facts.scoutDayCount,
      now: now.getTime(),
    });
    if (!limits.allowed) {
      return jsonError(request, 429, { error: limits.message, code: limits.code, retryAfterSeconds: limits.retryAfterSeconds }, limits.retryAfterSeconds);
    }

    const verifiedMatch = await verifyContactReference({
      scoutId: scout.id,
      canonicalPhone,
      kind: reference.kind,
      code: reference.code,
    });
    const blacklistStatuses = await clientFlagStatuses(phoneHash);
    const comment = sanitizeMultilineText(parsed.data.comment, REVIEW_RULES.maxCommentChars);
    const decision = decideReviewPublication({
      rating,
      comment,
      verifiedMatch,
      blacklistStatuses,
      priorLowStarCount: facts.priorLowStarCount,
    });

    let row;
    try {
      row = await insertReview({
        scoutId: scout.id,
        reviewerName: sanitizePlainLine(parsed.data.reviewerName, REVIEW_RULES.maxReviewerNameChars),
        contactRef: reference.code,
        phoneHash,
        rating,
        comment,
        verifiedMatch,
        status: decision.status,
        holdReason: decision.holdReason,
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return jsonError(request, 409, {
          error: "You have already reviewed this hunter.",
          code: "DUPLICATE_REVIEW",
        });
      }
      throw error;
    }

    if (decision.status === "APPROVED") {
      await recomputeScoutRating(scout.id);
    }

    const published = decision.status === "APPROVED";
    const message = published
      ? "Thank you. Your review is now live."
      : verifiedMatch
        ? "Thank you. Your review was received and will appear after a quick check."
        : "Thank you. We could not match that reference to an enquiry with this phone number, so your review will be checked before it appears.";
    return jsonResponse(request, published ? 201 : 202, {
      published,
      message,
      review: published ? toPublicReview(row) : { id: row.id, status: row.status },
    });
  });
}
