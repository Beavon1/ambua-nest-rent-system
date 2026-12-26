import crypto from "crypto";
import { and, eq, gt, gte, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import {
  houseRequestClaims,
  houseRequestPhoneUnlocks,
  houseRequests,
  propertyListings,
  scoutLeadPenalties,
} from "@/db/schema";
import { PRIMARY_AGENT_ID, isAllAreasActive } from "@/lib/marketplace/constants";
import {
  canScoutClaimRequest,
  computeClaimExpiry,
  DAILY_UNLOCK_CAP_PER_SCOUT,
  isMatchingLiveUnit,
  MAX_ACTIVE_CLAIMS_PER_REQUEST,
} from "@/lib/marketplace/request-unlock";
import { isPlatformOwnerActor, resolveMarketplaceActor } from "@/lib/marketplace/server";
import { resolveActorContext } from "@/lib/rbac";
import { clientCheckForPhone } from "@/lib/marketplace/trust-server";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/house-requests/[id]/unlock (verified scouts + admin)
 *
 * 1. Check scout_lead_penalties suspension.
 * 2. If `listingCode` is supplied: verify ownership + status === "live" +
 *    isMatchingLiveUnit(), and log `matching_listing` unlock.
 * 3. Otherwise: run a DB transaction enforcing MAX_ACTIVE_CLAIMS_PER_REQUEST = 2,
 *    24h expiry, and DAILY_UNLOCK_CAP_PER_SCOUT = 15, logging `scouting_claim`.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id: requestId } = await context.params;
  if (!requestId) {
    return Response.json(
      { error: "Missing request id." },
      { status: 400, headers: NO_STORE }
    );
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  const actor = await resolveActorContext(request, body);
  if (!actor.authenticated) {
    return Response.json(
      { error: "Authentication required.", code: "UNAUTHENTICATED" },
      { status: 401, headers: NO_STORE }
    );
  }

  const isAdmin = await isPlatformOwnerActor(actor);
  const resolved = await resolveMarketplaceActor(actor);
  const agent = resolved.agent;
  const isVerifiedScout =
    agent != null && agent.verificationStatus === "verified";

  if (!isAdmin && !isVerifiedScout) {
    return Response.json(
      {
        error: "Forbidden: only verified scouts and admins can unlock client requests.",
        code: "FORBIDDEN",
      },
      { status: 403, headers: NO_STORE }
    );
  }

  const [reqRow] = await db
    .select()
    .from(houseRequests)
    .where(eq(houseRequests.id, requestId))
    .limit(1);

  if (!reqRow) {
    return Response.json(
      { error: "House request not found." },
      { status: 404, headers: NO_STORE }
    );
  }

  const rawPhone = reqRow.requesterPhone || reqRow.clientPhone;
  // Client blacklist: an ACTIVE flag hard-blocks scouts (admins may still act
  // and see the warning). PENDING/DISPUTED flags add an amber banner only.
  const clientCheck = await clientCheckForPhone(rawPhone);
  const clientCheckPayload = { level: clientCheck.level, message: clientCheck.message };
  if (clientCheck.blocking && !isAdmin) {
    return Response.json(
      { error: clientCheck.message, code: "CLIENT_BLACKLISTED", clientCheck: clientCheckPayload },
      { status: 403, headers: NO_STORE }
    );
  }
  // A client who picked All Eldoret Areas (`["all"]`) has no single area; the
  // listing's own area decides the match instead.
  const targetArea = reqRow.area || (isAllAreasActive(reqRow.preferredAreas) ? "" : reqRow.preferredAreas[0] || "");
  const targetBudget = reqRow.budgetMaxKes || reqRow.maxBudgetKes || 0;
  const scoutId = agent?.id ?? PRIMARY_AGENT_ID;
  const listingCode =
    typeof body.listingCode === "string" ? body.listingCode.trim().toUpperCase() : "";

  // Admins bypass penalty & claim caps and log an `admin` unlock.
  if (isAdmin && !listingCode) {
    await db.insert(houseRequestPhoneUnlocks).values({
      id: `unl_${crypto.randomUUID()}`,
      requestId,
      scoutId,
      method: "admin",
      listingCode: "",
    });
    return Response.json(
      {
        unlocked: true,
        method: "admin",
        requesterPhone: rawPhone,
        clientCheck: clientCheckPayload,
      },
      { headers: NO_STORE }
    );
  }

  // Check scout_lead_penalties suspension for non-admin scouts.
  const now = new Date();
  const [penalty] = await db
    .select()
    .from(scoutLeadPenalties)
    .where(eq(scoutLeadPenalties.scoutId, scoutId))
    .limit(1);

  if (
    !isAdmin &&
    penalty?.unlocksSuspendedUntil &&
    penalty.unlocksSuspendedUntil.getTime() > now.getTime()
  ) {
    return Response.json(
      {
        error: `Your lead unlocks are suspended until ${penalty.unlocksSuspendedUntil.toISOString()}.`,
        suspendedUntil: penalty.unlocksSuspendedUntil,
      },
      { status: 403, headers: NO_STORE }
    );
  }

  // Path A: Unlock with a matching live listing (does not consume a 24h claim slot).
  if (listingCode) {
    const [listing] = await db
      .select()
      .from(propertyListings)
      .where(eq(propertyListings.listingCode, listingCode))
      .limit(1);

    if (!listing) {
      return Response.json(
        { error: `Listing ${listingCode} was not found.` },
        { status: 404, headers: NO_STORE }
      );
    }

    const matches = isMatchingLiveUnit(
      {
        scoutId: listing.agentId,
        status: listing.moderationStatus,
        area: listing.eldoretArea,
        unitType: listing.unitType,
        monthlyRentKes: listing.monthlyRentKes,
      },
      scoutId,
      {
        area: targetArea,
        areas: reqRow.preferredAreas,
        unitType: reqRow.unitType,
        budgetMaxKes: targetBudget,
      }
    );

    if (!matches) {
      return Response.json(
        {
          error:
            "Listing must belong to you, have status 'live', match the requested estate and unit type, and have rent within 110% of the client's budget.",
        },
        { status: 422, headers: NO_STORE }
      );
    }

    await db.insert(houseRequestPhoneUnlocks).values({
      id: `unl_${crypto.randomUUID()}`,
      requestId,
      scoutId,
      method: "matching_listing",
      listingCode: listing.listingCode,
    });

    return Response.json(
      {
        unlocked: true,
        method: "matching_listing",
        listingCode: listing.listingCode,
        requesterPhone: rawPhone,
        clientCheck: clientCheckPayload,
      },
      { headers: NO_STORE }
    );
  }

  // Path B: 24h Scouting Claim inside a DB transaction.
  const startOfDay = new Date(now);
  startOfDay.setUTCHours(0, 0, 0, 0);

  const txResult = await db.transaction(async (tx) => {
    const [activeCountRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(houseRequestClaims)
      .where(
        and(
          eq(houseRequestClaims.requestId, requestId),
          eq(houseRequestClaims.status, "active"),
          gt(houseRequestClaims.expiresAt, now)
        )
      );

    const [existingClaim] = await tx
      .select()
      .from(houseRequestClaims)
      .where(
        and(
          eq(houseRequestClaims.requestId, requestId),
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
      return { ok: false as const, error: eligibility.reason ?? "Cannot claim request." };
    }

    if (existingClaim) {
      return {
        ok: true as const,
        alreadyClaimed: true,
        expiresAt: existingClaim.expiresAt,
        activeClaimsCount: activeCountRow?.count ?? 1,
      };
    }

    const expiresAt = computeClaimExpiry(now);
    await tx.insert(houseRequestClaims).values({
      id: `clm_${crypto.randomUUID()}`,
      requestId,
      scoutId,
      claimedAt: now,
      expiresAt,
      status: "active",
    });

    await tx.insert(houseRequestPhoneUnlocks).values({
      id: `unl_${crypto.randomUUID()}`,
      requestId,
      scoutId,
      method: "scouting_claim",
      listingCode: "",
      unlockedAt: now,
    });

    return {
      ok: true as const,
      alreadyClaimed: false,
      expiresAt,
      activeClaimsCount: (activeCountRow?.count ?? 0) + 1,
    };
  });

  if (!txResult.ok) {
    return Response.json(
      {
        error: txResult.error,
        maxActiveClaims: MAX_ACTIVE_CLAIMS_PER_REQUEST,
        dailyUnlockCap: DAILY_UNLOCK_CAP_PER_SCOUT,
      },
      { status: 409, headers: NO_STORE }
    );
  }

  return Response.json(
    {
      unlocked: true,
      method: "scouting_claim",
      alreadyClaimed: txResult.alreadyClaimed,
      expiresAt: txResult.expiresAt,
      activeClaimsCount: txResult.activeClaimsCount,
      maxActiveClaims: MAX_ACTIVE_CLAIMS_PER_REQUEST,
      requesterPhone: rawPhone,
      clientCheck: clientCheckPayload,
    },
    { headers: NO_STORE }
  );
}
