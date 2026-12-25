import type { NextRequest } from "next/server";
import { db } from "@/db";
import { agencies, plots as plotsTable } from "@/db/schema";
import { DEFAULT_AGENCY_ID } from "@/db/bootstrap";
import { asc, desc, eq } from "drizzle-orm";
import type { ViewRole } from "./types";
import { staffCanSeePlot } from "./staff";
import {
  normalizeRole,
  readSessionTokenFromRequest,
  resolveSessionToken,
  type ResolvedSession,
} from "./session";

/**
 * Authorization model (fail-closed)
 * ---------------------------------
 *  - The actor is derived ONLY from the server-side session cookie.
 *  - Client supplied `x-ambua-*` headers, query params and body fields are
 *    ignored for identity purposes (they used to be trusted — that was the
 *    single largest hole in the app).
 *  - Every route must call `requireActorScope` (reads) or `requireRoles`
 *    (writes) before touching data. Both return 401 when unauthenticated.
 *  - A portal session without its scope (e.g. a caretaker session with no
 *    caretaker name) is rejected with 403 instead of silently widening access.
 */

export interface ActorContext {
  authenticated: boolean;
  role: ViewRole;
  agencyId: string;
  /** `agency_users.id` — empty for legacy access-code / portal sessions. */
  userId: string;
  /** `agency_owner` | `office_manager` | `field_agent` ("" = agency owner). */
  staffRole: string;
  agencyExplicit: boolean;
  landlordName: string;
  caretakerName: string;
  tenantId: string;
  actorName: string;
  sessionId: string;
  expiresAt: string;
  /** Marketplace profile resolved server-side; never accepted from the client. */
  marketplaceAgentId?: string;
  accountType?: "scout_only" | "manager" | "admin" | string;
}

function anonymousActor(): ActorContext {
  return {
    authenticated: false,
    role: "admin",
    agencyId: "",
    userId: "",
    staffRole: "",
    agencyExplicit: false,
    landlordName: "",
    caretakerName: "",
    tenantId: "",
    actorName: "",
    sessionId: "",
    expiresAt: "",
  };
}

export function actorFromSession(session: ResolvedSession): ActorContext {
  return {
    authenticated: true,
    role: normalizeRole(session.role),
    agencyId: session.agencyId,
    userId: session.userId ?? "",
    staffRole: session.staffRole ?? "",
    agencyExplicit: true,
    landlordName: session.landlordName,
    caretakerName: session.caretakerName,
    tenantId: session.tenantId,
    actorName: session.actorName,
    sessionId: session.id,
    expiresAt: session.expiresAt.toISOString(),
    ...(session.marketplaceAgentId !== undefined ? { marketplaceAgentId: session.marketplaceAgentId } : {}),
    ...(session.accountType !== undefined ? { accountType: session.accountType } : {}),
  };
}

/**
 * Resolves the actor for a request from its session cookie.
 *
 * The `body` argument is accepted for backwards compatibility with existing
 * call sites but is deliberately ignored: request bodies can never choose the
 * role or the workspace.
 */
export async function resolveActorContext(
  request: NextRequest,
  body?: Record<string, unknown> | null
): Promise<ActorContext> {
  void body;

  const token = readSessionTokenFromRequest(request);
  const session = await resolveSessionToken(token);
  if (!session) return anonymousActor();

  // Defensive: confirm the workspace still exists and is reachable.
  const [agency] = await db
    .select({ id: agencies.id })
    .from(agencies)
    .where(eq(agencies.id, session.agencyId))
    .limit(1);

  if (!agency) return anonymousActor();

  // resolveSessionToken has already applied the marketplace account boundary,
  // including downgrading a legacy admin cookie and failing closed on scope
  // lookup errors. Keep one identity decision for APIs, refresh and pages.
  return actorFromSession(session);
}

/** Resolves the primary workspace id (used only for unauthenticated branding). */
export async function resolvePrimaryAgencyId(): Promise<string> {
  const [primary] = await db
    .select({ id: agencies.id })
    .from(agencies)
    .orderBy(desc(agencies.isPrimary), asc(agencies.createdAt))
    .limit(1);
  return primary?.id ?? DEFAULT_AGENCY_ID;
}

export function unauthorizedResponse(
  message = "Authentication required. Sign in to continue."
): Response {
  return Response.json(
    { error: message, code: "UNAUTHENTICATED" },
    { status: 401, headers: { "Cache-Control": "no-store" } }
  );
}

export function forbiddenResponse(message: string): Response {
  return Response.json(
    { error: message, code: "FORBIDDEN" },
    { status: 403, headers: { "Cache-Control": "no-store" } }
  );
}

export function notFoundResponse(message = "Record not found"): Response {
  return Response.json(
    { error: message, code: "NOT_FOUND" },
    { status: 404, headers: { "Cache-Control": "no-store" } }
  );
}

/** 401 when unauthenticated, otherwise null. */
export function requireAuth(actor: ActorContext): Response | null {
  if (!actor.authenticated) return unauthorizedResponse();
  return null;
}

/** The only role check permitted on the dedicated scout APIs. */
export function requireScoutOnly(actor: ActorContext, actionDescription = "use the Scout Portal"): Response | null {
  const authErr = requireAuth(actor);
  if (authErr) return authErr;
  if (actor.role !== "scout_only" || !actor.agencyId || !actor.userId) {
    return forbiddenResponse(`Forbidden: ${actionDescription} is reserved for scout_only accounts.`);
  }
  return null;
}

/**
 * 401 when unauthenticated and 403 when the session's role scope is incomplete
 * (a caretaker session with no caretaker name, a tenant session with no tenant
 * id, …). Scout-only sessions are denied here by default, which protects every
 * landlord, lease, rent-ledger and reconciliation handler that uses this guard.
 * The scout APIs opt in explicitly through `requireScoutOnly` / `requireRoles`.
 */
export function requireActorScope(actor: ActorContext): Response | null {
  const authErr = requireAuth(actor);
  if (authErr) return authErr;

  if (actor.role === "scout_only") {
    return forbiddenResponse("Forbidden: scout_only accounts cannot access landlord, lease, rent-ledger or reconciliation routes.");
  }
  if (actor.role === "admin") return null;

  if (!actor.agencyId) {
    return forbiddenResponse(
      "Forbidden: this session is not bound to a workspace."
    );
  }

  if (actor.role === "landlord" && !actor.landlordName) {
    return forbiddenResponse(
      "Forbidden: this landlord session has no landlord scope assigned. Ask the agency to re-issue your portal link."
    );
  }

  if (actor.role === "caretaker" && !actor.caretakerName) {
    return forbiddenResponse(
      "Forbidden: this caretaker session has no caretaker scope assigned. Ask the agency to re-issue your portal link."
    );
  }

  if (actor.role === "tenant" && !actor.tenantId) {
    return forbiddenResponse(
      "Forbidden: this tenant session has no tenant scope assigned. Ask the agency to re-issue your portal link."
    );
  }

  return null;
}

/** Role allowlist check. Always performs the auth + scope checks first. */
export function requireRoles(
  actor: ActorContext,
  allowed: ViewRole[],
  actionDescription: string
): Response | null {
  const scopeErr =
    actor.role === "scout_only" && allowed.includes("scout_only")
      ? requireScoutOnly(actor, actionDescription)
      : requireActorScope(actor);
  if (scopeErr) return scopeErr;

  if (!allowed.includes(actor.role)) {
    return forbiddenResponse(
      `Forbidden: Role "${actor.role}" is not permitted to ${actionDescription}.`
    );
  }
  return null;
}

export function assertSameAgency(
  actor: ActorContext,
  recordAgencyId: string | null | undefined,
  resourceLabel = "record"
): Response | null {
  const authErr = requireAuth(actor);
  if (authErr) return authErr;

  // Fail closed: a record without an owning workspace is never served.
  if (!recordAgencyId) {
    return forbiddenResponse(
      `Forbidden: ${resourceLabel} has no workspace ownership recorded.`
    );
  }

  if (recordAgencyId !== actor.agencyId) {
    return forbiddenResponse(
      `Forbidden: Cross-agency isolation violation — cannot access ${resourceLabel} belonging to another agency workspace.`
    );
  }
  return null;
}

function normStr(val: string | null | undefined): string {
  return (val ?? "").trim().toLowerCase();
}

/**
 * Strict plot visibility. Every branch fails closed:
 *  - admin      → all plots in their workspace
 *  - landlord   → plots whose landlord matches the session's landlord exactly
 *  - caretaker  → plots assigned to the session's caretaker (never a plot with
 *                 no caretaker, never another caretaker's plot)
 *  - tenant     → only the plot that owns their own tenancy (resolved by the
 *                 caller, which must also filter by tenantId)
 */
export function isPlotAccessibleByActor(
  actor: ActorContext,
  plot: {
    agencyId: string;
    landlordName: string;
    caretakerName: string;
    /** Optional: per-plot field-agent restriction. */
    restrictedAgentIds?: string | null;
  }
): boolean {
  if (!actor.authenticated) return false;
  if (!actor.agencyId || plot.agencyId !== actor.agencyId) return false;

  // Office staff (owner / manager / field agent). Field agents see every plot in
  // their agency unless the plot names specific agents.
  if (actor.role === "admin") return staffCanSeePlot(actor, plot);

  if (actor.role === "landlord") {
    if (!actor.landlordName) return false;
    return normStr(plot.landlordName) === normStr(actor.landlordName);
  }

  if (actor.role === "caretaker") {
    if (!actor.caretakerName) return false;
    const plotCaretaker = (plot.caretakerName ?? "").trim();
    if (!plotCaretaker) return false;
    return normStr(plotCaretaker) === normStr(actor.caretakerName);
  }

  // Tenants: visibility is decided per-record by tenantId, never by plot.
  if (actor.role === "tenant") return Boolean(actor.tenantId);

  return false;
}

/**
 * Accessible plot ids for the actor, computed in one query. Routes use this to
 * scope every list/detail query at the database level instead of filtering
 * after the fact.
 */
export async function getAccessiblePlotIds(
  actor: ActorContext,
  allPlots?: Array<{
    id: string;
    agencyId: string;
    landlordName: string;
    caretakerName: string;
    restrictedAgentIds?: string | null;
  }>
): Promise<string[]> {
  if (!actor.authenticated || !actor.agencyId) return [];

  const rows =
    allPlots ??
    (await db
      .select({
        id: plotsTable.id,
        agencyId: plotsTable.agencyId,
        landlordName: plotsTable.landlordName,
        caretakerName: plotsTable.caretakerName,
        restrictedAgentIds: plotsTable.restrictedAgentIds,
      })
      .from(plotsTable)
      .where(eq(plotsTable.agencyId, actor.agencyId)));

  return rows.filter((plot) => isPlotAccessibleByActor(actor, plot)).map((p) => p.id);
}

export function assertPlotScope(
  actor: ActorContext,
  plot: {
    agencyId: string;
    name?: string;
    landlordName: string;
    caretakerName: string;
    restrictedAgentIds?: string | null;
  },
  actionLabel = "access this plot"
): Response | null {
  const authErr = requireAuth(actor);
  if (authErr) return authErr;

  const agErr = assertSameAgency(actor, plot.agencyId, "plot");
  if (agErr) return agErr;

  if (actor.role === "admin") {
    if (!staffCanSeePlot(actor, plot)) {
      return forbiddenResponse(
        `Forbidden: plot "${plot.name ?? ""}" is restricted to specific agents by the agency owner.`
      );
    }
    return null;
  }

  if (actor.role === "landlord") {
    if (!actor.landlordName) {
      return forbiddenResponse(
        "Forbidden: this landlord session has no landlord scope assigned."
      );
    }
    if (normStr(plot.landlordName) !== normStr(actor.landlordName)) {
      return forbiddenResponse(
        `Forbidden: you cannot ${actionLabel} outside your assigned property portfolio.`
      );
    }
    return null;
  }

  if (actor.role === "caretaker") {
    if (!actor.caretakerName) {
      return forbiddenResponse(
        "Forbidden: this caretaker session has no caretaker scope assigned."
      );
    }
    const plotCaretaker = (plot.caretakerName ?? "").trim();
    if (!plotCaretaker) {
      return forbiddenResponse(
        `Forbidden: Plot "${plot.name ?? ""}" is managed directly by the agency and is not assigned to any caretaker.`
      );
    }
    if (normStr(plotCaretaker) !== normStr(actor.caretakerName)) {
      return forbiddenResponse(
        `Forbidden: Caretaker "${actor.caretakerName}" is not assigned to plot "${plot.name ?? ""}".`
      );
    }
    return null;
  }

  // Tenants are scoped per record (tenantId) by the calling route.
  if (actor.role === "tenant") return null;

  return forbiddenResponse("Forbidden: unknown role scope.");
}

/**
 * Tenant record scope. Call this with the record's tenantId for every
 * tenant-owned detail route.
 */
export function assertTenantScope(
  actor: ActorContext,
  recordTenantId: string | null | undefined,
  actionLabel = "access this tenant record"
): Response | null {
  const authErr = requireAuth(actor);
  if (authErr) return authErr;

  if (actor.role !== "tenant") return null;

  if (!actor.tenantId) {
    return forbiddenResponse(
      "Forbidden: this tenant session has no tenant scope assigned."
    );
  }
  if ((recordTenantId ?? "").trim() !== actor.tenantId) {
    return forbiddenResponse(
      `Forbidden: you cannot ${actionLabel} for another tenant.`
    );
  }
  return null;
}
