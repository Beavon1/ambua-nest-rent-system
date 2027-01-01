import crypto from "crypto";
import { and, desc, eq, gt, inArray, ne, or, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import { ensureHouseAlertDatabaseReady, withHouseAlertDatabaseReady } from "@/db/bootstrap";
import {
  clientBlacklist,
  houseRequestClaims,
  houseRequestPhoneUnlocks,
  houseRequests,
} from "@/db/schema";
import {
  ALL_AREAS_SELECTION,
  HOUSE_REQUEST_STATUSES,
  PRIMARY_AGENT_ID,
  isAllAreasActive,
  selectedAreaLabels,
  type HouseRequestStatus,
} from "@/lib/marketplace/constants";
import {
  formatRequestCode,
  maskPhoneForFeed,
  normalizeHouseRequestInput,
  parseHouseRequestAreaFilter,
} from "@/lib/marketplace/house-requests";
import { MAX_ACTIVE_CLAIMS_PER_REQUEST } from "@/lib/marketplace/request-unlock";
import { resolveMarketplaceActor } from "@/lib/marketplace/server";
import {
  boardFailureReason,
  canViewClientRequests,
  scoutAreaCondition,
  type BoardFailureLog,
} from "@/lib/marketplace/house-request-board";
import { resolveActorContext } from "@/lib/rbac";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { writeAuditLog } from "@/lib/audit";
import { serverPhoneHmac } from "@/lib/marketplace/phone-hmac";
import { isAllowedMutationOrigin, originDeniedResponse } from "@/lib/marketplace/security";
import { phoneHashFor } from "@/lib/marketplace/trust-server";
import { decidePitchBlacklist } from "@/lib/marketplace/trust";
import { normalizeUnitCategory, toStorageUnitType } from "@/lib/marketplace/unit-categories";
import { houseRequestIdempotencyKey, replayHouseAlertConsentSafely, saveHouseAlertConsentSafely } from "@/lib/marketplace/house-alert-server";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/house-requests (public)
 * Validates with normalizeHouseRequestInput(), normalizes phone via src/lib/phone.ts,
 * assigns REQ-ELD- code, and inserts with status = "open".
 */
function rateLimited(retryAfterMs: number) {
  return Response.json(
    { error: "Too many requests. Please wait and try again.", code: "RATE_LIMITED" },
    { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) } }
  );
}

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

  // Honeypot: bots fill `website`; humans never see it. Pretend success.
  if (typeof body.website === "string" && body.website.trim()) {
    return Response.json({ ok: true }, { status: 201, headers: NO_STORE });
  }
  if (!isAllowedMutationOrigin(request)) return originDeniedResponse();

  const ip = clientIpFromRequest(request);
  const ipLimit = checkRateLimit({ key: "house-request-create", limit: 10, windowMs: 10 * 60_000, identity: ip });
  if (!ipLimit.ok) return rateLimited(ipLimit.retryAfterMs);

  const parsed = normalizeHouseRequestInput(body);
  if (!parsed.ok) {
    return Response.json(
      { error: parsed.error },
      { status: 400, headers: NO_STORE }
    );
  }

  await ensureHouseAlertDatabaseReady();

  const {
    clientName,
    requesterPhone,
    unitType,
    unitCategory,
    area,
    selectedAreas,
    preferredAreas,
    budgetMaxKes,
    notes,
    source,
    listingCode,
  } = parsed.data;

  // Per-account (per-phone-HMAC) limit on top of the per-IP limit.
  const phoneHmac = serverPhoneHmac(requesterPhone);
  if (phoneHmac) {
    const phoneLimit = checkRateLimit({ key: "house-request-phone", limit: 5, windowMs: 10 * 60_000, identity: phoneHmac });
    if (!phoneLimit.ok) return rateLimited(phoneLimit.retryAfterMs);
  }

  // Idempotency: a retried submission (double-tap, network retry) returns the
  // original request instead of creating a duplicate.
  const rawIdempotencyKey =
    request.headers.get("idempotency-key") ??
    (typeof body.idempotencyKey === "string" ? body.idempotencyKey : "");
  const idempotencyKey = houseRequestIdempotencyKey(rawIdempotencyKey, phoneHmac);
  if (idempotencyKey) {
    const [existing] = await db
      .select()
      .from(houseRequests)
      .where(eq(houseRequests.idempotencyKey, idempotencyKey))
      .limit(1);
    if (existing) {
      const consent = await replayHouseAlertConsentSafely(existing);
      return Response.json(
        {
          id: existing.id,
          requestCode: existing.requestCode,
          status: existing.status,
          statusUpper: existing.status.toUpperCase(),
          area: existing.area,
          estate: existing.estate || existing.area,
          selectedAreas: existing.preferredAreas,
          unitType: existing.unitType,
          unitCategory: existing.unitCategory,
          budgetMaxKes: existing.budgetMaxKes,
          budgetKes: existing.budgetKes || existing.budgetMaxKes,
          expiresAt: existing.expiresAt,
          maskedPhone: maskPhoneForFeed(existing.requesterPhone || existing.clientPhone),
          ...(consent ? { alertToken: consent.token, alertManageUrl: consent.manageUrl } : existing.alertOptIn ? { alertRegistrationPending: true } : {}),
          idempotentReplay: true,
        },
        { status: 200, headers: NO_STORE }
      );
    }
  }

  const id = `req_${crypto.randomUUID()}`;
  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(houseRequests);
  const nextSeq = (countRow?.count ?? 0) + 1;
  const requestCode = formatRequestCode(nextSeq);

  const expiresAt = new Date(Date.now() + 30 * 86_400_000);
  let created;
  try {
    created = await db.transaction(async (tx) => {
      const [row] = await tx.insert(houseRequests).values({
        id, requestCode, clientName, clientPhone: requesterPhone, requesterPhone, phoneHmac, unitType, unitCategory,
        // The chip state (`selectedAreas`) is what the record stores: either
        // canonical labels or `["all"]` for All Eldoret Areas.
        estate: area, budgetKes: budgetMaxKes, expiresAt, idempotencyKey, area, preferredAreas: selectedAreas, maxBudgetKes: budgetMaxKes,
        budgetMaxKes, notes, source, listingCode, status: "open", alertOptIn: parsed.data.alertOptIn,
        alertChannels: parsed.data.alertChannels, alertUnitTags: parsed.data.alertUnitTags,
      }).returning();
      return row;
    });
  } catch (error) {
    // Lost an idempotency race: return the winning row.
    if (idempotencyKey && ((error as { code?: string })?.code === "23505" || (error as { cause?: { code?: string } })?.cause?.code === "23505")) {
      const [existing] = await db.select().from(houseRequests).where(eq(houseRequests.idempotencyKey, idempotencyKey)).limit(1);
      if (existing) {
        const replay = await replayHouseAlertConsentSafely(existing);
        return Response.json({ id: existing.id, requestCode: existing.requestCode, status: existing.status, idempotentReplay: true, ...(replay ? { alertToken: replay.token, alertManageUrl: replay.manageUrl } : existing.alertOptIn ? { alertRegistrationPending: true } : {}) }, { status: 200, headers: NO_STORE });
      }
    }
    throw error;
  }

  const consent = parsed.data.alertOptIn
    ? await saveHouseAlertConsentSafely({ phone: requesterPhone, requestId: id, channels: parsed.data.alertChannels })
    : null;

  // Append-only audit (never the raw phone — masked + HMAC prefix only).
  try {
    await writeAuditLog({
      agencyId: "",
      actorRole: "public",
      actorName: "House request (web)",
      actorPortal: "public",
      action: "house_request.create",
      entityType: "house_request",
      entityId: created.id,
      summary: `${created.requestCode} ${unitCategory} in ${area} — budget KES ${budgetMaxKes}`,
      after: {
        requestCode: created.requestCode,
        estate: area,
        unitCategory,
        budgetKes: budgetMaxKes,
        expiresAt: expiresAt.toISOString(),
        maskedPhone: maskPhoneForFeed(created.requesterPhone || created.clientPhone),
        phoneHmacRef: phoneHmac.slice(0, 10),
      },
      ip,
      userAgent: request.headers.get("user-agent") ?? "",
    });
  } catch (auditError) { console.error("house_request.create audit failed", auditError); }

  return Response.json(
    {
      id: created.id,
      requestCode: created.requestCode,
      status: created.status,
      statusUpper: created.status.toUpperCase(),
      area: created.area,
      estate: created.estate || created.area,
      selectedAreas: created.preferredAreas,
      unitType: created.unitType,
      unitCategory: created.unitCategory,
      budgetMaxKes: created.budgetMaxKes,
      budgetKes: created.budgetKes || created.budgetMaxKes,
      expiresAt: created.expiresAt,
      maskedPhone: maskPhoneForFeed(created.requesterPhone || created.clientPhone),
      ...(consent ? { alertToken: consent.token, alertManageUrl: consent.manageUrl } : parsed.data.alertOptIn ? { alertRegistrationPending: true } : {}),
    },
    { status: 201, headers: NO_STORE }
  );
}

/** Metadata-only diagnostic for a non-200 board response (never phones or PII). */
function boardFailure(
  status: number,
  code: string,
  message: string,
  reason: string,
  countOnly: boolean
): Response {
  console.warn("[GET /api/house-requests] non-200", { status, code, reason, countOnly } satisfies BoardFailureLog);
  return Response.json({ error: message, code }, { status, headers: NO_STORE });
}

const VERIFICATION_STATUSES = new Set(["pending", "verified", "flagged", "suspended"]);

/**
 * GET /api/house-requests (verified scouts + admin)
 * - Default status = "open"
 * - Filter by canonicalArea(area) when provided
 * - Includes all existing/backfilled rows (never filters by createdAt >= deploy time)
 * - Returns maskedPhone by default
 * - Returns requesterPhone ONLY for admin/primary-agent or scouts with an active claim / prior unlock
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const countOnly = url.searchParams.get("countOnly") === "1";
  try {
    return await withHouseAlertDatabaseReady(() => handleBoardGet(request, url, countOnly));
  } catch (error) {
    // A structured JSON 500 with a metadata-only reason replaces Next's
    // generic HTML 500, which the board could only show as
    // "The request failed. Try again."
    return boardFailure(
      500,
      "BOARD_UNAVAILABLE",
      "Client requests are temporarily unavailable. Try again.",
      boardFailureReason(error),
      countOnly
    );
  }
}

async function handleBoardGet(request: NextRequest, url: URL, countOnly: boolean): Promise<Response> {
  const empty = () => Response.json(countOnly ? { count: 0 } : { requests: [] }, { headers: NO_STORE });
  const actor = await resolveActorContext(request);
  if (!actor.authenticated) {
    return boardFailure(401, "UNAUTHENTICATED", "Authentication required.", "session_missing_or_expired", countOnly);
  }

  // `resolveMarketplaceActor` looks up the agent strictly inside
  // `actor.agencyId` and resolves platform ownership from the same
  // server-side session — no client header or body can widen the scope.
  const resolved = await resolveMarketplaceActor(actor);
  const { agent, isPlatformAdmin: isAdmin } = resolved;
  const isPrimaryAgent = agent?.id === PRIMARY_AGENT_ID;

  if (!canViewClientRequests({ isAdmin, agent })) {
    const status = agent?.verificationStatus ?? "";
    const reason =
      actor.role === "scout_only" && !actor.userId
        ? "scout_session_unbound"
        : !agent
          ? "no_agent_profile"
          : `verification_${VERIFICATION_STATUSES.has(status) ? status : "other"}`;
    return boardFailure(
      403,
      "FORBIDDEN",
      "Forbidden: only verified scouts and admins can view client requests.",
      reason,
      countOnly
    );
  }

  const statusParam = (url.searchParams.get("status") ?? "open").trim().toLowerCase();
  const areaValues = url.searchParams.getAll("area");
  if (!areaValues.length) areaValues.push(...url.searchParams.getAll("estate"));
  const areaFilter = parseHouseRequestAreaFilter(areaValues);
  const unitTypeParam = (url.searchParams.get("unitType") ?? "").trim().toLowerCase();

  const conditions = [];

  // Strict multi-tenant scoping: verified scouts only see requests in their
  // operating areas (eldoretAreas + operatingEstates). Admins see all.
  if (!isAdmin) {
    const areaCondition = scoutAreaCondition(agent);
    if (!areaCondition) return empty();
    conditions.push(areaCondition);
  }

  if (statusParam !== "all") {
    const validStatus: HouseRequestStatus = (
      HOUSE_REQUEST_STATUSES as readonly string[]
    ).includes(statusParam)
      ? (statusParam as HouseRequestStatus)
      : "open";
    conditions.push(eq(houseRequests.status, validStatus));
  }

  if (areaFilter.areas.length) {
    // A request that picked "All Eldoret Areas" (`selectedAreas: ["all"]`)
    // matches every area filter — that is the multi-corridor demand scouts
    // must see without clicking through each chip.
    conditions.push(or(
      sql`${ALL_AREAS_SELECTION} = ANY(${houseRequests.preferredAreas})`,
      inArray(houseRequests.area, areaFilter.areas),
      ...areaFilter.areas.map((area) => sql`${area} = ANY(${houseRequests.preferredAreas})`),
    ));
  } else if (areaFilter.invalid) {
    // Unknown-only filters return empty list cleanly (and never broaden to all requests).
    return empty();
  }

  const categoryParam = normalizeUnitCategory(url.searchParams.get("category") ?? unitTypeParam);
  if (categoryParam) {
    conditions.push(
      or(
        eq(houseRequests.unitCategory, categoryParam),
        eq(houseRequests.unitType, toStorageUnitType(categoryParam))
      )!
    );
  } else if (unitTypeParam) {
    conditions.push(eq(houseRequests.unitType, unitTypeParam));
  }

  if (countOnly) {
    const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(houseRequests)
      .where(conditions.length ? and(...conditions) : undefined);
    return Response.json({ count: row?.count ?? 0 }, { headers: NO_STORE });
  }

  const rows = await db
    .select()
    .from(houseRequests)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(houseRequests.createdAt));

  if (rows.length === 0) {
    return empty();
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

  // Blacklist warnings per request: batch-lookup statuses for both HMAC
  // flavours (new phone_hmac + legacy blacklist hash). Statuses only —
  // reasons, notes and reporters never leave the server.
  const hashToStatuses = new Map<string, string[]>();
  const allHashes = new Set<string>();
  const hashesByRequest = new Map<string, string[]>();
  for (const row of rows) {
    const rawPhone = row.requesterPhone || row.clientPhone;
    const hashes = [...new Set([row.phoneHmac, serverPhoneHmac(rawPhone), phoneHashFor(rawPhone)].filter(Boolean) as string[])];
    hashesByRequest.set(row.id, hashes);
    for (const h of hashes) allHashes.add(h);
  }
  if (allHashes.size) {
    const flagRows = await db
      .select({ phoneHash: clientBlacklist.phoneHash, status: clientBlacklist.status })
      .from(clientBlacklist)
      .where(and(inArray(clientBlacklist.phoneHash, [...allHashes]), ne(clientBlacklist.status, "CLEARED")));
    for (const flag of flagRows) {
      const list = hashToStatuses.get(flag.phoneHash) ?? [];
      list.push(flag.status);
      hashToStatuses.set(flag.phoneHash, list);
    }
  }

  const canSeeAllPhones = isAdmin || isPrimaryAgent;

  const payload = rows.map((row) => {
    const rawPhone = row.requesterPhone || row.clientPhone;
    const hasActiveClaim = myActiveClaimByReq.has(row.id);
    const hasPriorUnlock = unlockedSet.has(row.id);
    const isUnlocked = canSeeAllPhones || hasActiveClaim || hasPriorUnlock;
    const activeClaimsCount = activeCountByReq.get(row.id) ?? 0;

    const clientCheck = decidePitchBlacklist(
      (hashesByRequest.get(row.id) ?? []).flatMap((h) => hashToStatuses.get(h) ?? [])
    );
    return {
      id: row.id,
      requestCode: row.requestCode || "",
      clientName: row.clientName || "Tenant",
      unitType: row.unitType,
      unitCategory: row.unitCategory,
      area: row.area || (isAllAreasActive(row.preferredAreas) ? "" : row.preferredAreas[0] || ""),
      estate: row.estate || row.area || (isAllAreasActive(row.preferredAreas) ? "" : row.preferredAreas[0] || ""),
      /** `["all"]` or canonical labels — rendered as one badge or compact pills. */
      selectedAreas: row.preferredAreas,
      selectedAreaLabels: selectedAreaLabels(row.preferredAreas),
      preferredAreas: row.preferredAreas,
      budgetMaxKes: row.budgetMaxKes || row.maxBudgetKes || 0,
      budgetKes: row.budgetKes || row.budgetMaxKes || row.maxBudgetKes || 0,
      expiresAt: row.expiresAt,
      statusUpper: row.status.toUpperCase(),
      clientCheck: { level: clientCheck.level, blocking: clientCheck.blocking, message: clientCheck.message },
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
