import crypto from "crypto";
import { cookies } from "next/headers";
import { db } from "@/db";
import { agencies, authSessions } from "@/db/schema";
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

export const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const PORTAL_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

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
}

/** The agency's shared admin code: no login of their own, so no name to print. */
export function isSharedCodeSession(session: ResolvedSession): boolean {
  return session.role === "admin" && !session.userId && !session.staffRole;
}

export function normalizeRole(raw: string | null | undefined): ViewRole {
  const val = (raw ?? "").trim().toLowerCase();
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

/** Creates a persisted session and returns the plaintext token (shown once). */
export async function createSession(
  scope: SessionScope,
  meta?: { userAgent?: string; ip?: string }
): Promise<{ token: string; session: ResolvedSession }> {
  const token = generateSessionToken();
  const tokenHash = hashToken(token);
  const ttl = sessionTtlMs(scope.role);
  const expiresAt = new Date(Date.now() + ttl);
  const now = new Date();

  const [row] = await db
    .insert(authSessions)
    .values({
      id: `ses-${crypto.randomUUID().slice(0, 16)}`,
      tokenHash,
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
    session: {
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
    },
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

  // Throttled "last seen" heartbeat so every request does not write.
  const lastSeen = session.lastSeenAt?.getTime() ?? 0;
  if (Date.now() - lastSeen > LAST_SEEN_THROTTLE_MS) {
    await db
      .update(authSessions)
      .set({ lastSeenAt: new Date() })
      .where(eq(authSessions.id, session.id))
      .catch(() => undefined);
  }

  return resolved;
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
  return resolveSessionToken(token);
}

/**
 * Serialises the session cookie. Written onto the Response object rather than
 * through `cookies()` so the behaviour is identical in every Route Handler and
 * cannot be lost when the response is constructed manually.
 */
function sessionCookieHeader(token: string, expiresAt: Date | null): string {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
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

/** Attaches the session cookie to a response. */
export function withSessionCookie(
  response: Response,
  token: string,
  expiresAt: Date
): Response {
  response.headers.append("Set-Cookie", sessionCookieHeader(token, expiresAt));
  return response;
}

/** Clears the session cookie on a response. */
export function withClearedSessionCookie(response: Response): Response {
  response.headers.append("Set-Cookie", sessionCookieHeader("", null));
  return response;
}

export async function revokeSessionByToken(
  token: string | null | undefined
): Promise<number> {
  const clean = (token ?? "").trim();
  if (!clean) return 0;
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

  const rows = await db
    .update(authSessions)
    .set({ revokedAt: sql`NOW()::text` })
    .where(and(...conditions))
    .returning({ id: authSessions.id });
  return rows.length;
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
    default:
      return "/dashboard";
  }
}
