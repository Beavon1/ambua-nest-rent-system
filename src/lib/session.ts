import crypto from "crypto";
import { cookies } from "next/headers";
import { db } from "@/db";
import { agencies, authSessions, marketplaceAgents } from "@/db/schema";
import { and, eq, gt, sql } from "drizzle-orm";
import type { ViewRole } from "./types";

/**
 * Real, server-side session handling.
 *
 * Identity NEVER comes from client-supplied headers (`x-ambua-role`, …) any more.
 * A session is an opaque random token stored in an httpOnly cookie; only the
 * SHA-256 hash of that token is persisted, so a database leak cannot be replayed
 * as a login.
 */

export const SESSION_COOKIE = "ambua_session";
export const REFRESH_COOKIE = "ambua_refresh";

/** Short-lived access tokens — refreshed transparently via `ambua_refresh`. */
export const ADMIN_SESSION_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const PORTAL_SESSION_TTL_MS = 60 * 60 * 1000; // 60 minutes

/** Refresh-token lifetimes; admin sessions cap at 12h, portals at 30 days. */
export const ADMIN_REFRESH_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const PORTAL_REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;

export interface SessionScope {
  role: ViewRole;
  agencyId: string;
  landlordName?: string;
  caretakerName?: string;
  tenantId?: string;
  actorName?: string;
  /** `agency_users.id` — set for every staff login. */
  userId?: string;
  /** `agency_owner` | `office_manager` | `field_agent` ("" = agency owner). */
  staffRole?: string;
}

export interface ResolvedSession {
  id: string;
  role: ViewRole;
  agencyId: string;
  landlordName: string;
  caretakerName: string;
  tenantId: string;
  actorName: string;
  /** `agency_users.id` ("" for legacy access-code logins). */
  userId: string;
  /** `agency_owner` | `office_manager` | `field_agent` ("" = agency owner). */
  staffRole: string;
  expiresAt: Date;
  /** Server-resolved marketplace binding; never accepted from a client. */
  marketplaceAgentId?: string;
  accountType?: string;
}

/** The agency's shared admin code: no login of their own, so no name to print. */
export function isSharedCodeSession(session: ResolvedSession): boolean {
  return session.role === "admin" && !session.userId && !session.staffRole;
}

export function normalizeRole(raw: string | null | undefined): ViewRole {
  const val = (raw ?? "").trim().toLowerCase();
  if (val === "scout" || val === "scout_only") return "scout_only";
  if (val === "caretaker" || val === "landlord" || val === "tenant") {
    return val;
  }
  return "admin";
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function sessionTtlMs(role: ViewRole): number {
  return role === "admin" ? ADMIN_SESSION_TTL_MS : PORTAL_SESSION_TTL_MS;
}

export function refreshTtlMs(role: ViewRole): number {
  return role === "admin" ? ADMIN_REFRESH_TTL_MS : PORTAL_REFRESH_TTL_MS;
}

/** Edge-only defence-in-depth marker; authorization still uses the DB session. */
export const SCOUT_ONLY_COOKIE = "ambua_scout_only";

function resolvedFromRow(row: typeof authSessions.$inferSelect): ResolvedSession {
  return {
    id: row.id,
    role: normalizeRole(row.role),
    agencyId: row.agencyId,
    landlordName: row.landlordName,
    caretakerName: row.caretakerName,
    tenantId: row.tenantId,
    actorName: row.actorName,
    userId: row.userId,
    staffRole: row.staffRole,
    expiresAt: row.expiresAt,
  };
}

/**
 * Apply the marketplace account boundary to a database-backed session.
 *
 * A legacy admin cookie can be bound to a marketplace profile. If that profile
 * is scout_only, every consumer of this session—including refresh and server
 * components—must see the same downgraded identity. Other portal roles keep
 * their existing scope and do not need a marketplace lookup.
 */
async function applyMarketplaceScope(session: ResolvedSession): Promise<ResolvedSession> {
  if (session.role !== "admin" && session.role !== "scout_only") return session;

  const [profile] = await db
    .select({ id: marketplaceAgents.id, accountType: marketplaceAgents.accountType })
    .from(marketplaceAgents)
    .where(
      session.role === "scout_only"
        ? and(
            eq(marketplaceAgents.id, session.userId),
            eq(marketplaceAgents.agencyId, session.agencyId)
          )
        : and(
            eq(marketplaceAgents.agencyId, session.agencyId),
            eq(marketplaceAgents.userId, session.userId)
          )
    )
    .limit(1);

  if (session.role === "scout_only") {
    if (!profile || profile.accountType !== "scout_only") {
      // A stale or deleted Scout profile must not leave a usable scoped id.
      return {
        ...session,
        userId: "",
        staffRole: "",
        landlordName: "",
        caretakerName: "",
        tenantId: "",
        marketplaceAgentId: "",
        accountType: profile?.accountType,
      };
    }
    return { ...session, marketplaceAgentId: profile.id, accountType: profile.accountType };
  }

  if (profile?.accountType === "scout_only") {
    return {
      ...session,
      role: "scout_only",
      userId: profile.id,
      staffRole: "",
      landlordName: "",
      caretakerName: "",
      tenantId: "",
      marketplaceAgentId: profile.id,
      accountType: profile.accountType,
    };
  }
  return {
    ...session,
    ...(profile ? { marketplaceAgentId: profile.id, accountType: profile.accountType } : {}),
  };
}

/**
 * Creates a persisted session + rotating refresh token in one refresh family.
 * Both plaintext tokens are returned once and never stored in the database —
 * only their SHA-256 hashes.
 */
export async function createSession(
  scope: SessionScope,
  meta?: { userAgent?: string; ip?: string }
): Promise<{
  token: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  session: ResolvedSession;
}> {
  const token = generateSessionToken();
  const refreshToken = generateSessionToken();
  const tokenHash = hashToken(token);
  const refreshTokenHash = hashToken(refreshToken);
  const familyId = `fam-${crypto.randomUUID().slice(0, 16)}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + sessionTtlMs(scope.role));
  const refreshExpiresAt = new Date(now.getTime() + refreshTtlMs(scope.role));

  const [row] = await db
    .insert(authSessions)
    .values({
      id: `ses-${crypto.randomUUID().slice(0, 16)}`,
      tokenHash,
      refreshTokenHash,
      refreshExpiresAt,
      familyId,
      role: scope.role,
      agencyId: scope.agencyId,
      landlordName: (scope.landlordName ?? "").trim(),
      caretakerName: (scope.caretakerName ?? "").trim(),
      tenantId: (scope.tenantId ?? "").trim(),
      actorName: (scope.actorName ?? "").trim(),
      userId: (scope.userId ?? "").trim(),
      staffRole: (scope.staffRole ?? "").trim(),
      userAgent: (meta?.userAgent ?? "").slice(0, 400),
      ipHash: meta?.ip ? sha256(meta.ip) : "",
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      revokedAt: "",
    })
    .returning();

  return {
    token,
    refreshToken,
    refreshExpiresAt,
    // Apply the marketplace boundary before returning credentials or a redirect
    // target. A scope lookup failure aborts the login response fail-closed.
    session: await applyMarketplaceScope(resolvedFromRow(row)),
  };
}

/** Revokes every access and refresh token in a refresh family (logout / reuse). */
export async function revokeSessionFamily(familyId: string): Promise<number> {
  if (!familyId) return 0;
  const rows = await db
    .update(authSessions)
    .set({ revokedAt: sql`NOW()::text` })
    .where(and(eq(authSessions.familyId, familyId), eq(authSessions.revokedAt, "")))
    .returning({ id: authSessions.id });
  return rows.length;
}

export interface RefreshRotationResult {
  ok: boolean;
  reuseDetected: boolean;
  token?: string;
  refreshToken?: string;
  refreshExpiresAt?: Date;
  session?: ResolvedSession;
}

/**
 * Rotates a refresh token. The old token's hash stays on its row with
 * `refresh_rotated_at` set so replaying it is detectable: any reuse revokes
 * the ENTIRE family immediately. A new access + refresh token pair is issued
 * in a fresh row of the same family (the old access token is revoked).
 */
export async function rotateRefreshSession(
  refreshToken: string | null | undefined,
  meta?: { userAgent?: string; ip?: string }
): Promise<RefreshRotationResult> {
  const clean = (refreshToken ?? "").trim();
  if (!clean) return { ok: false, reuseDetected: false };
  const [row] = await db
    .select()
    .from(authSessions)
    .where(eq(authSessions.refreshTokenHash, hashToken(clean)))
    .limit(1);
  if (!row) return { ok: false, reuseDetected: false };

  if (row.refreshRotatedAt || row.revokedAt || (row.refreshExpiresAt && row.refreshExpiresAt <= new Date())) {
    if (row.familyId) await revokeSessionFamily(row.familyId);
    return { ok: false, reuseDetected: Boolean(row.refreshRotatedAt) };
  }

  const token = generateSessionToken();
  const nextRefreshToken = generateSessionToken();
  const now = new Date();
  const role = normalizeRole(row.role);
  const expiresAt = new Date(now.getTime() + sessionTtlMs(role));
  const refreshExpiresAt = new Date(now.getTime() + refreshTtlMs(role));

  const [created] = await db.transaction(async (tx) => {
    const [marked] = await tx
      .update(authSessions)
      .set({ refreshRotatedAt: now, revokedAt: sql`NOW()::text` })
      .where(and(eq(authSessions.id, row.id), eq(authSessions.revokedAt, "")))
      .returning({ id: authSessions.id });
    if (!marked) return [];
    return tx
      .insert(authSessions)
      .values({
        id: `ses-${crypto.randomUUID().slice(0, 16)}`,
        tokenHash: hashToken(token),
        refreshTokenHash: hashToken(nextRefreshToken),
        refreshExpiresAt,
        familyId: row.familyId || `fam-${crypto.randomUUID().slice(0, 16)}`,
        role: row.role,
        agencyId: row.agencyId,
        landlordName: row.landlordName,
        caretakerName: row.caretakerName,
        tenantId: row.tenantId,
        actorName: row.actorName,
        userId: row.userId,
        staffRole: row.staffRole,
        userAgent: (meta?.userAgent ?? row.userAgent ?? "").slice(0, 400),
        ipHash: meta?.ip ? sha256(meta.ip) : row.ipHash,
        createdAt: now,
        lastSeenAt: now,
        expiresAt,
        revokedAt: "",
      })
      .returning();
  });

  if (!created) {
    if (row.familyId) await revokeSessionFamily(row.familyId);
    return { ok: false, reuseDetected: true };
  }
  const scopedSession = await applyMarketplaceScope(resolvedFromRow(created)).catch(() => null);
  if (!scopedSession) {
    // Never issue a refreshed admin credential when its marketplace scope
    // cannot be verified. The caller can require a fresh sign-in.
    if (row.familyId) await revokeSessionFamily(row.familyId);
    return { ok: false, reuseDetected: false };
  }
  return {
    ok: true,
    reuseDetected: false,
    token,
    refreshToken: nextRefreshToken,
    refreshExpiresAt,
    session: scopedSession,
  };
}

/**
 * Looks up a session by plaintext token. Returns null for unknown, expired,
 * revoked sessions, or sessions whose agency no longer exists (fail closed).
 */
export async function resolveSessionToken(
  token: string | null | undefined
): Promise<ResolvedSession | null> {
  const clean = (token ?? "").trim();
  if (!clean) return null;

  const [row] = await db
    .select({ session: authSessions })
    .from(authSessions)
    .innerJoin(agencies, eq(agencies.id, authSessions.agencyId))
    .where(
      and(
        eq(authSessions.tokenHash, hashToken(clean)),
        eq(authSessions.revokedAt, ""),
        gt(authSessions.expiresAt, new Date())
      )
    )
    .limit(1);

  if (!row) return null;

  const session = row.session;
  const resolved: ResolvedSession = {
    id: session.id,
    role: normalizeRole(session.role),
    agencyId: session.agencyId,
    landlordName: (session.landlordName ?? "").trim(),
    caretakerName: (session.caretakerName ?? "").trim(),
    tenantId: (session.tenantId ?? "").trim(),
    actorName: (session.actorName ?? "").trim(),
    userId: (session.userId ?? "").trim(),
    staffRole: (session.staffRole ?? "").trim(),
    expiresAt: session.expiresAt,
  };

  let scoped: ResolvedSession;
  try {
    scoped = await applyMarketplaceScope(resolved);
  } catch {
    // A session whose marketplace/account scope cannot be verified is not
    // allowed to retain management access.
    return null;
  }

  // Throttled "last seen" heartbeat so every request does not write.
  const lastSeen = session.lastSeenAt?.getTime() ?? 0;
  if (Date.now() - lastSeen > LAST_SEEN_THROTTLE_MS) {
    await db
      .update(authSessions)
      .set({ lastSeenAt: new Date() })
      .where(eq(authSessions.id, session.id))
      .catch(() => undefined);
  }

  return scoped;
}

export function readSessionTokenFromRequest(request: {
  cookies?: { get(name: string): { value: string } | undefined };
}): string | null {
  try {
    return request.cookies?.get(SESSION_COOKIE)?.value ?? null;
  } catch {
    return null;
  }
}

/** Reads the session cookie in a Server Component / Route Handler. */
export async function readSessionTokenFromCookies(): Promise<string | null> {
  try {
    const store = await cookies();
    return store.get(SESSION_COOKIE)?.value ?? null;
  } catch {
    return null;
  }
}

export async function getServerSession(): Promise<ResolvedSession | null> {
  const token = await readSessionTokenFromCookies();
  try {
    return await resolveSessionToken(token);
  } catch {
    return null;
  }
}

/**
 * Serialises the session cookie. Written onto the Response object rather than
 * through `cookies()` so the behaviour is identical in every Route Handler and
 * cannot be lost when the response is constructed manually.
 */
function cookieHeader(name: string, token: string, expiresAt: Date | null): string {
  const parts = [
    `${name}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (expiresAt) {
    parts.push(`Expires=${expiresAt.toUTCString()}`);
    parts.push(`Max-Age=${Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000))}`);
  } else {
    parts.push("Max-Age=0");
    parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  }
  if (process.env.NODE_ENV === "production") parts.push("Secure");
  return parts.join("; ");
}

/**
 * Attaches the short-lived access cookie and (when supplied) the rotating
 * refresh cookie. Both are HttpOnly + SameSite=Lax + Secure in production.
 */
export function withSessionCookie(
  response: Response,
  token: string,
  expiresAt: Date,
  refreshToken?: string,
  refreshExpiresAt?: Date,
  role?: ViewRole
): Response {
  response.headers.append("Set-Cookie", cookieHeader(SESSION_COOKIE, token, expiresAt));
  if (refreshToken) {
    response.headers.append(
      "Set-Cookie",
      cookieHeader(REFRESH_COOKIE, refreshToken, refreshExpiresAt ?? null)
    );
  }
  // The marker lets the edge reject sensitive URLs before a handler runs. It is
  // never an authorization credential: `resolveActorContext` re-checks the
  // marketplace account_type on every protected API request.
  response.headers.append(
    "Set-Cookie",
    cookieHeader(SCOUT_ONLY_COOKIE, role === "scout_only" ? "1" : "", role === "scout_only" ? expiresAt : null)
  );
  return response;
}

/** Clears the access, refresh and scout-marker cookies on a response. */
export function withClearedSessionCookie(response: Response): Response {
  response.headers.append("Set-Cookie", cookieHeader(SESSION_COOKIE, "", null));
  response.headers.append("Set-Cookie", cookieHeader(REFRESH_COOKIE, "", null));
  response.headers.append("Set-Cookie", cookieHeader(SCOUT_ONLY_COOKIE, "", null));
  return response;
}

export async function revokeSessionByToken(
  token: string | null | undefined
): Promise<number> {
  const clean = (token ?? "").trim();
  if (!clean) return 0;
  const [row] = await db
    .select({ familyId: authSessions.familyId })
    .from(authSessions)
    .where(eq(authSessions.tokenHash, hashToken(clean)))
    .limit(1);
  if (row?.familyId) return revokeSessionFamily(row.familyId);
  const result = await db
    .update(authSessions)
    .set({ revokedAt: sql`NOW()::text` })
    .where(
      and(
        eq(authSessions.tokenHash, hashToken(clean)),
        eq(authSessions.revokedAt, "")
      )
    )
    .returning({ id: authSessions.id });
  return result.length;
}

export async function revokeSessionById(
  id: string,
  agencyId: string
): Promise<boolean> {
  const [row] = await db
    .select({ familyId: authSessions.familyId })
    .from(authSessions)
    .where(and(eq(authSessions.id, id), eq(authSessions.agencyId, agencyId)))
    .limit(1);
  if (row?.familyId) return (await revokeSessionFamily(row.familyId)) > 0;
  const rows = await db
    .update(authSessions)
    .set({ revokedAt: sql`NOW()::text` })
    .where(
      and(
        eq(authSessions.id, id),
        eq(authSessions.agencyId, agencyId),
        eq(authSessions.revokedAt, "")
      )
    )
    .returning({ id: authSessions.id });
  return rows.length > 0;
}

/** Revokes every session for a scope (used when an access code is revoked). */
export async function revokeSessionsForScope(
  agencyId: string,
  filter: {
    role?: ViewRole;
    landlordName?: string;
    caretakerName?: string;
    tenantId?: string;
  }
): Promise<number> {
  const conditions = [
    eq(authSessions.agencyId, agencyId),
    eq(authSessions.revokedAt, ""),
  ];
  if (filter.role) conditions.push(eq(authSessions.role, filter.role));
  if (filter.landlordName) {
    conditions.push(eq(authSessions.landlordName, filter.landlordName));
  }
  if (filter.caretakerName) {
    conditions.push(eq(authSessions.caretakerName, filter.caretakerName));
  }
  if (filter.tenantId) conditions.push(eq(authSessions.tenantId, filter.tenantId));

  const matched = await db
    .select({ familyId: authSessions.familyId })
    .from(authSessions)
    .where(and(...conditions));
  const families = new Set(matched.map((row) => row.familyId).filter(Boolean));
  let revoked = 0;
  for (const familyId of families) revoked += await revokeSessionFamily(familyId);
  const rows = await db
    .update(authSessions)
    .set({ revokedAt: sql`NOW()::text` })
    .where(and(...conditions))
    .returning({ id: authSessions.id });
  return Math.max(revoked, rows.length);
}

export function describeScope(session: {
  role: ViewRole;
  landlordName?: string;
  caretakerName?: string;
  tenantId?: string;
}): string {
  switch (session.role) {
    case "admin":
      return "Full agency workspace";
    case "landlord":
      return session.landlordName
        ? `Landlord portfolio — ${session.landlordName}`
        : "Landlord portfolio";
    case "caretaker":
      return session.caretakerName
        ? `Caretaker plots — ${session.caretakerName}`
        : "Caretaker plots";
    case "tenant":
      return session.tenantId
        ? `Tenant portal — ${session.tenantId}`
        : "Tenant portal";
    case "scout_only":
      return "Scout portal — marketplace listings only";
    default:
      return "Scoped portal";
  }
}

/** Canonical landing page for each role. */
export function portalPathForRole(role: ViewRole): string {
  switch (role) {
    case "landlord":
      return "/portal/landlord";
    case "caretaker":
      return "/portal/caretaker";
    case "tenant":
      return "/portal/tenant";
    case "scout_only":
      return "/scout";
    default:
      return "/dashboard";
  }
}
