import crypto from "crypto";
import { and, desc, eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import {
  houseRequestPitches,
  houseRequests,
  propertyListings,
  type MarketplaceAgentRow,
} from "@/db/schema";
import { isListingCode, PRIMARY_AGENT_ID } from "@/lib/marketplace/constants";
import { isPlatformOwnerActor, resolveMarketplaceActor } from "@/lib/marketplace/server";
import { resolveActorContext, type ActorContext } from "@/lib/rbac";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { writeAuditLog } from "@/lib/audit";
import { serverPhoneHmac } from "@/lib/marketplace/phone-hmac";
import { clientFlagStatuses, phoneHashFor } from "@/lib/marketplace/trust-server";
import { decidePitchBlacklist, type PitchBlacklistDecision } from "@/lib/marketplace/trust";
import { isAllowedMutationOrigin, originDeniedResponse } from "@/lib/marketplace/security";
import { canViewListingScope, normalizeVisibilityScope } from "@/lib/marketplace/visibility";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

interface PitchActor {
  actor: ActorContext;
  agent: MarketplaceAgentRow | null;
  isAdmin: boolean;
  scoutId: string;
}

/** Verified-scout or platform-admin resolution (server-side, never client flags). */
async function resolvePitchActor(
  request: NextRequest,
  body: Record<string, unknown>
): Promise<{ pitchActor: PitchActor } | { denied: Response }> {
  const actor = await resolveActorContext(request, body);
  if (!actor.authenticated) {
    return { denied: Response.json({ error: "Authentication required.", code: "UNAUTHENTICATED" }, { status: 401, headers: NO_STORE }) };
  }
  const isAdmin = await isPlatformOwnerActor(actor);
  const resolved = await resolveMarketplaceActor(actor);
  const agent = resolved.agent;
  const isVerifiedScout = agent != null && agent.verificationStatus === "verified";
  if (!isAdmin && !isVerifiedScout) {
    return {
      denied: Response.json(
        { error: "Forbidden: only verified scouts and admins can pitch on house requests.", code: "FORBIDDEN" },
        { status: 403, headers: NO_STORE }
      ),
    };
  }
  return { pitchActor: { actor, agent, isAdmin, scoutId: agent?.id ?? PRIMARY_AGENT_ID } };
}

async function blacklistDecisionFor(requestRow: typeof houseRequests.$inferSelect): Promise<PitchBlacklistDecision> {
  const rawPhone = requestRow.requesterPhone || requestRow.clientPhone;
  const hashes = [...new Set([requestRow.phoneHmac, serverPhoneHmac(rawPhone), phoneHashFor(rawPhone)].filter(Boolean) as string[])];
  const statusLists = await Promise.all(hashes.map((hash) => clientFlagStatuses(hash)));
  return decidePitchBlacklist(statusLists.flat());
}

function asTrimmed(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * POST /api/house-requests/[id]/pitches — verified scout pitch (growth spec §1).
 * ACTIVE client-blacklist flags hard-block; PENDING_REVIEW/DISPUTED warn.
 * Rate-limited per scout + per IP, idempotent via Idempotency-Key, audited.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id: requestId } = await context.params;
  if (!requestId) return Response.json({ error: "Missing request id." }, { status: 400, headers: NO_STORE });

  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400, headers: NO_STORE });
  }
  if (!isAllowedMutationOrigin(request)) return originDeniedResponse();

  const resolved = await resolvePitchActor(request, body);
  if ("denied" in resolved) return resolved.denied;
  const { actor, agent, isAdmin, scoutId } = resolved.pitchActor;
  const ip = clientIpFromRequest(request);

  const scoutLimit = checkRateLimit({ key: "house-request-pitch-scout", limit: 30, windowMs: 60 * 60_000, identity: scoutId });
  if (!scoutLimit.ok) {
    return Response.json(
      { error: "Too many pitches. Please wait and try again.", code: "RATE_LIMITED" },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.ceil(scoutLimit.retryAfterMs / 1000)) } }
    );
  }
  const ipLimit = checkRateLimit({ key: "house-request-pitch-ip", limit: 60, windowMs: 60 * 60_000, identity: ip });
  if (!ipLimit.ok) {
    return Response.json(
      { error: "Too many pitches. Please wait and try again.", code: "RATE_LIMITED" },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.ceil(ipLimit.retryAfterMs / 1000)) } }
    );
  }

  const [requestRow] = await db.select().from(houseRequests).where(eq(houseRequests.id, requestId)).limit(1);
  if (!requestRow) {
    return Response.json({ error: "House request not found.", code: "REQUEST_NOT_FOUND" }, { status: 404, headers: NO_STORE });
  }
  if (requestRow.status === "closed") {
    return Response.json({ error: "This house request is closed.", code: "REQUEST_CLOSED" }, { status: 409, headers: NO_STORE });
  }
  if (requestRow.expiresAt && requestRow.expiresAt.getTime() <= Date.now()) {
    return Response.json({ error: "This house request has expired.", code: "REQUEST_EXPIRED" }, { status: 409, headers: NO_STORE });
  }

  const message = asTrimmed(body.message ?? body.pitchNote, 1000);
  if (!message) {
    return Response.json({ error: "Please include a short pitch message.", code: "MESSAGE_REQUIRED" }, { status: 400, headers: NO_STORE });
  }

  const rawListingId = asTrimmed(body.listingId, 80);
  const rawListingCode = asTrimmed(body.listingCode, 30).toUpperCase();
  if (rawListingCode && !isListingCode(rawListingCode)) {
    return Response.json({ error: "Listing code must follow the ANR-ELD-XXX format.", code: "LISTING_CODE_INVALID" }, { status: 400, headers: NO_STORE });
  }

  let listingId = "";
  let listingCode = "";
  if (rawListingId || rawListingCode) {
    const [listing] = await db
      .select()
      .from(propertyListings)
      .where(rawListingId ? eq(propertyListings.id, rawListingId) : eq(propertyListings.listingCode, rawListingCode))
      .limit(1);
    if (!listing) {
      return Response.json({ error: "Listing not found.", code: "LISTING_NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }
    if (!isAdmin && listing.agentId !== scoutId) {
      return Response.json({ error: "You can only pitch your own listings.", code: "LISTING_NOT_OWNED" }, { status: 403, headers: NO_STORE });
    }
    const scope = normalizeVisibilityScope(listing.visibilityScope);
    if (!canViewListingScope(scope, { isOwner: listing.agentId === scoutId, isPlatformAdmin: isAdmin, isVerifiedScout: true })) {
      return Response.json({ error: "That listing is private.", code: "LISTING_PRIVATE" }, { status: 403, headers: NO_STORE });
    }
    listingId = listing.id;
    listingCode = listing.listingCode;
  }

  // Two-tier blacklist gate: ACTIVE hard-blocks, pending/disputed warn.
  const clientCheck = await blacklistDecisionFor(requestRow);
  const clientCheckDto = { level: clientCheck.level, blocking: clientCheck.blocking, message: clientCheck.message };
  if (clientCheck.action === "block") {
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "house_request.pitch_blocked_blacklist",
      entityType: "house_request",
      entityId: requestRow.id,
      summary: `Pitch blocked by ACTIVE client blacklist on ${requestRow.requestCode || requestRow.id}`,
      after: { scoutId, listingCode, level: clientCheckDto.level },
      ip,
      userAgent: request.headers.get("user-agent") ?? "",
    });
    return Response.json(
      { error: clientCheck.message, code: "CLIENT_BLACKLISTED", clientCheck: clientCheckDto },
      { status: 403, headers: NO_STORE }
    );
  }

  const rawIdempotencyKey =
    request.headers.get("idempotency-key") ?? (typeof body.idempotencyKey === "string" ? body.idempotencyKey : "");
  const idempotencyKey = rawIdempotencyKey.trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  if (idempotencyKey) {
    const [existing] = await db
      .select()
      .from(houseRequestPitches)
      .where(eq(houseRequestPitches.idempotencyKey, idempotencyKey))
      .limit(1);
    if (existing) {
      return Response.json({ pitch: existing, clientCheck: clientCheckDto, idempotentReplay: true }, { status: 200, headers: NO_STORE });
    }
  }

  let created: typeof houseRequestPitches.$inferSelect;
  try {
    [created] = await db
      .insert(houseRequestPitches)
      .values({
        id: `pitch_${crypto.randomUUID()}`,
        requestId: requestRow.id,
        scoutId,
        listingId,
        listingCode,
        message,
        idempotencyKey,
      })
      .returning();
  } catch (error) {
    if (idempotencyKey && (error as { code?: string })?.code === "23505") {
      const [existing] = await db
        .select()
        .from(houseRequestPitches)
        .where(eq(houseRequestPitches.idempotencyKey, idempotencyKey))
        .limit(1);
      if (existing) {
        return Response.json({ pitch: existing, clientCheck: clientCheckDto, idempotentReplay: true }, { status: 200, headers: NO_STORE });
      }
    }
    throw error;
  }

  await writeAuditLog({
    agencyId: actor.agencyId,
    actor,
    action: "house_request.pitch",
    entityType: "house_request",
    entityId: requestRow.id,
    summary: `Pitch by ${agent?.fullName ?? "admin"} on ${requestRow.requestCode || requestRow.id}${listingCode ? ` — ${listingCode}` : ""}`,
    after: {
      pitchId: created.id,
      scoutId,
      listingId,
      listingCode,
      clientCheck: clientCheckDto,
    },
    ip,
    userAgent: request.headers.get("user-agent") ?? "",
  });

  return Response.json({ pitch: created, clientCheck: clientCheckDto }, { status: 201, headers: NO_STORE });
}

/** GET /api/house-requests/[id]/pitches — own pitches (admin: all pitches). */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id: requestId } = await context.params;
  if (!requestId) return Response.json({ error: "Missing request id." }, { status: 400, headers: NO_STORE });

  const resolved = await resolvePitchActor(request, {});
  if ("denied" in resolved) return resolved.denied;
  const { actor, isAdmin, scoutId } = resolved.pitchActor;

  const limit = checkRateLimit({ key: "house-request-pitches-list", limit: 120, windowMs: 60_000, identity: actor.userId || clientIpFromRequest(request) });
  if (!limit.ok) {
    return Response.json({ error: "Too many requests.", code: "RATE_LIMITED" }, { status: 429, headers: NO_STORE });
  }

  const [requestRow] = await db.select({ id: houseRequests.id }).from(houseRequests).where(eq(houseRequests.id, requestId)).limit(1);
  if (!requestRow) {
    return Response.json({ error: "House request not found.", code: "REQUEST_NOT_FOUND" }, { status: 404, headers: NO_STORE });
  }

  const rows = await db
    .select()
    .from(houseRequestPitches)
    .where(isAdmin ? eq(houseRequestPitches.requestId, requestId) : and(eq(houseRequestPitches.requestId, requestId), eq(houseRequestPitches.scoutId, scoutId)))
    .orderBy(desc(houseRequestPitches.createdAt))
    .limit(100);

  return Response.json({ pitches: rows }, { headers: NO_STORE });
}
