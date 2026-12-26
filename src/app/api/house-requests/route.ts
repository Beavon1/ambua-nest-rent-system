import crypto from "crypto";
import { and, desc, eq, gt, inArray, or, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import {
  houseRequestClaims,
  houseRequestPhoneUnlocks,
  houseRequests,
} from "@/db/schema";
import {
  canonicalArea,
  HOUSE_REQUEST_STATUSES,
  PRIMARY_AGENT_ID,
  type HouseRequestStatus,
} from "@/lib/marketplace/constants";
import {
  formatRequestCode,
  maskPhoneForFeed,
  normalizeHouseRequestInput,
} from "@/lib/marketplace/house-requests";
import { MAX_ACTIVE_CLAIMS_PER_REQUEST } from "@/lib/marketplace/request-unlock";
import { isPlatformOwnerActor, resolveMarketplaceActor } from "@/lib/marketplace/server";
import { resolveActorContext } from "@/lib/rbac";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/house-requests (public)
 * Validates with normalizeHouseRequestInput(), normalizes phone via src/lib/phone.ts,
 * assigns REQ-ELD- code, and inserts with status = "open".
 */
export async function POST(request: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "Invalid JSON body." },
      { status: 400, headers: NO_STORE }
    );
  }

  const parsed = normalizeHouseRequestInput(body);
  if (!parsed.ok) {
    return Response.json(
      { error: parsed.error },
      { status: 400, headers: NO_STORE }
    );
  }

  const {
    clientName,
    requesterPhone,
    unitType,
    area,
    preferredAreas,
    budgetMaxKes,
    notes,
    source,
    listingCode,
  } = parsed.data;

  const id = `req_${crypto.randomUUID()}`;
  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(houseRequests);
  const nextSeq = (countRow?.count ?? 0) + 1;
  const requestCode = formatRequestCode(nextSeq);

  const [created] = await db
    .insert(houseRequests)
    .values({
      id,
      requestCode,
      clientName,
      clientPhone: requesterPhone,
      requesterPhone,
      unitType,
      area,
      preferredAreas,
      maxBudgetKes: budgetMaxKes,
      budgetMaxKes,
      notes,
      source,
      listingCode,
      status: "open",
    })
    .returning();

  return Response.json(
    {
      id: created.id,
      requestCode: created.requestCode,
      status: created.status,
      area: created.area,
      unitType: created.unitType,
      budgetMaxKes: created.budgetMaxKes,
      maskedPhone: maskPhoneForFeed(created.requesterPhone || created.clientPhone),
    },
    { status: 201, headers: NO_STORE }
  );
}

/**
 * GET /api/house-requests (verified scouts + admin)
 * - Default status = "open"
 * - Filter by canonicalArea(area) when provided
 * - Includes all existing/backfilled rows (never filters by createdAt >= deploy time)
 * - Returns maskedPhone by default
 * - Returns requesterPhone ONLY for admin/primary-agent or scouts with an active claim / prior unlock
 */
export async function GET(request: NextRequest) {
  const actor = await resolveActorContext(request);
  if (!actor.authenticated) {
    return Response.json(
      { error: "Authentication required.", code: "UNAUTHENTICATED" },
      { status: 401, headers: NO_STORE }
    );
  }

  const isAdmin = await isPlatformOwnerActor(actor);
  const resolved = await resolveMarketplaceActor(actor);
  const agent = resolved.agent;
  const isPrimaryAgent = agent?.id === PRIMARY_AGENT_ID;
  const isVerifiedScout =
    agent != null && agent.verificationStatus === "verified";

  if (!isAdmin && !isVerifiedScout) {
    return Response.json(
      {
        error: "Forbidden: only verified scouts and admins can view client requests.",
        code: "FORBIDDEN",
      },
      { status: 403, headers: NO_STORE }
    );
  }

  const url = new URL(request.url);
  const statusParam = (url.searchParams.get("status") ?? "open").trim().toLowerCase();
  const areaParam = (url.searchParams.get("area") ?? "").trim();
  const unitTypeParam = (url.searchParams.get("unitType") ?? "").trim().toLowerCase();

  const conditions = [];
  if (statusParam !== "all") {
    const validStatus: HouseRequestStatus = (
      HOUSE_REQUEST_STATUSES as readonly string[]
    ).includes(statusParam)
      ? (statusParam as HouseRequestStatus)
      : "open";
    conditions.push(eq(houseRequests.status, validStatus));
  }

  if (areaParam) {
    const canonical = canonicalArea(areaParam);
    if (canonical) {
      conditions.push(
        or(
          eq(houseRequests.area, canonical),
          sql`${canonical} = ANY(${houseRequests.preferredAreas})`
        )
      );
    } else {
      // Unknown area filter returns empty list cleanly.
      return Response.json({ requests: [] }, { headers: NO_STORE });
    }
  }

  if (unitTypeParam) {
    conditions.push(eq(houseRequests.unitType, unitTypeParam));
  }

  const rows = await db
    .select()
    .from(houseRequests)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(houseRequests.createdAt));

  if (rows.length === 0) {
    return Response.json({ requests: [] }, { headers: NO_STORE });
  }

  const requestIds = rows.map((r) => r.id);
  const now = new Date();

  const activeClaims = await db
    .select({
      requestId: houseRequestClaims.requestId,
      scoutId: houseRequestClaims.scoutId,
      expiresAt: houseRequestClaims.expiresAt,
    })
    .from(houseRequestClaims)
    .where(
      and(
        inArray(houseRequestClaims.requestId, requestIds),
        eq(houseRequestClaims.status, "active"),
        gt(houseRequestClaims.expiresAt, now)
      )
    );

  const activeCountByReq = new Map<string, number>();
  const myActiveClaimByReq = new Map<string, Date>();
  for (const claim of activeClaims) {
    activeCountByReq.set(
      claim.requestId,
      (activeCountByReq.get(claim.requestId) ?? 0) + 1
    );
    if (agent && claim.scoutId === agent.id) {
      myActiveClaimByReq.set(claim.requestId, claim.expiresAt);
    }
  }

  const unlockedSet = new Set<string>();
  if (agent) {
    const unlocks = await db
      .select({ requestId: houseRequestPhoneUnlocks.requestId })
      .from(houseRequestPhoneUnlocks)
      .where(
        and(
          inArray(houseRequestPhoneUnlocks.requestId, requestIds),
          eq(houseRequestPhoneUnlocks.scoutId, agent.id)
        )
      );
    for (const u of unlocks) unlockedSet.add(u.requestId);
  }

  const canSeeAllPhones = isAdmin || isPrimaryAgent;

  const payload = rows.map((row) => {
    const rawPhone = row.requesterPhone || row.clientPhone;
    const hasActiveClaim = myActiveClaimByReq.has(row.id);
    const hasPriorUnlock = unlockedSet.has(row.id);
    const isUnlocked = canSeeAllPhones || hasActiveClaim || hasPriorUnlock;
    const activeClaimsCount = activeCountByReq.get(row.id) ?? 0;

    return {
      id: row.id,
      requestCode: row.requestCode || "",
      clientName: row.clientName || "Tenant",
      unitType: row.unitType,
      area: row.area || row.preferredAreas[0] || "",
      preferredAreas: row.preferredAreas,
      budgetMaxKes: row.budgetMaxKes || row.maxBudgetKes || 0,
      notes: row.notes,
      source: row.source,
      listingCode: row.listingCode,
      status: row.status,
      createdAt: row.createdAt,
      maskedPhone: maskPhoneForFeed(rawPhone),
      ...(isUnlocked ? { requesterPhone: rawPhone } : {}),
      isUnlocked,
      hasActiveClaim,
      myClaimExpiresAt: myActiveClaimByReq.get(row.id) ?? null,
      activeClaimsCount,
      maxActiveClaims: MAX_ACTIVE_CLAIMS_PER_REQUEST,
    };
  });

  return Response.json({ requests: payload }, { headers: NO_STORE });
}
