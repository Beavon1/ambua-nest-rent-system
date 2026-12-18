import type { NextRequest } from "next/server";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import { DEFAULT_AGENCY_ID } from "@/db/bootstrap";
import { asc, desc, eq } from "drizzle-orm";
import type { ViewRole } from "./types";

export interface ActorContext {
  role: ViewRole;
  agencyId: string;
  agencyExplicit: boolean;
  landlordName: string;
  caretakerName: string;
  tenantId: string;
}

function normalizeRole(raw: string | null | undefined): ViewRole {
  const val = (raw ?? "").trim().toLowerCase();
  if (val === "caretaker" || val === "landlord" || val === "tenant") {
    return val;
  }
  return "admin";
}

function normStr(val: string | null | undefined): string {
  return (val ?? "").trim().toLowerCase();
}

export async function resolveActorContext(
  request: NextRequest,
  body?: Record<string, unknown> | null
): Promise<ActorContext> {
  const sp = request.nextUrl.searchParams;
  const h = request.headers;

  const rawRole =
    h.get("x-ambua-role") ??
    sp.get("role") ??
    (typeof body?.actorRole === "string" ? body.actorRole : null);

  const rawAgencyId =
    h.get("x-ambua-agency-id") ??
    sp.get("agencyId") ??
    (typeof body?.agencyId === "string" ? body.agencyId : null);

  const landlordName =
    h.get("x-ambua-landlord") ??
    sp.get("landlordName") ??
    (typeof body?.actorLandlordName === "string"
      ? body.actorLandlordName
      : "") ??
    "";

  const caretakerName =
    h.get("x-ambua-caretaker") ??
    sp.get("caretakerName") ??
    (typeof body?.actorCaretakerName === "string"
      ? body.actorCaretakerName
      : "") ??
    "";

  const tenantId =
    h.get("x-ambua-tenant-id") ??
    sp.get("tenantIdScope") ??
    (typeof body?.actorTenantId === "string" ? body.actorTenantId : "") ??
    "";

  const explicitAgencyId = (rawAgencyId ?? "").trim();
  let resolvedAgencyId = explicitAgencyId;

  if (explicitAgencyId) {
    const [found] = await db
      .select({ id: agencies.id })
      .from(agencies)
      .where(eq(agencies.id, explicitAgencyId))
      .limit(1);
    if (found) {
      resolvedAgencyId = found.id;
    }
  } else {
    const [primary] = await db
      .select({ id: agencies.id })
      .from(agencies)
      .orderBy(desc(agencies.isPrimary), asc(agencies.createdAt))
      .limit(1);
    resolvedAgencyId = primary?.id ?? DEFAULT_AGENCY_ID;
  }

  return {
    role: normalizeRole(rawRole),
    agencyId: resolvedAgencyId,
    agencyExplicit: Boolean(explicitAgencyId),
    landlordName: landlordName.trim(),
    caretakerName: caretakerName.trim(),
    tenantId: tenantId.trim(),
  };
}

export function forbiddenResponse(message: string): Response {
  return Response.json(
    {
      error: message,
      code: "FORBIDDEN",
    },
    { status: 403 }
  );
}

export function requireRoles(
  actor: ActorContext,
  allowed: ViewRole[],
  actionDescription: string
): Response | null {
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
  if (!recordAgencyId) return null;
  if (actor.agencyId && recordAgencyId !== actor.agencyId) {
    return forbiddenResponse(
      `Forbidden: Cross-agency isolation violation — cannot access ${resourceLabel} belonging to another agency workspace.`
    );
  }
  return null;
}

export function isPlotAccessibleByActor(
  actor: ActorContext,
  plot: {
    agencyId: string;
    landlordName: string;
    caretakerName: string;
  }
): boolean {
  if (plot.agencyId !== actor.agencyId) return false;
  if (actor.role === "admin") return true;
  if (actor.role === "landlord") {
    if (!actor.landlordName) return true;
    return normStr(plot.landlordName) === normStr(actor.landlordName);
  }
  if (actor.role === "caretaker") {
    if (!plot.caretakerName.trim()) return false;
    if (!actor.caretakerName) return true;
    return normStr(plot.caretakerName) === normStr(actor.caretakerName);
  }
  return true;
}

export function assertPlotScope(
  actor: ActorContext,
  plot: {
    agencyId: string;
    name?: string;
    landlordName: string;
    caretakerName: string;
  },
  actionLabel = "access this plot"
): Response | null {
  const agErr = assertSameAgency(actor, plot.agencyId, "plot");
  if (agErr) return agErr;

  if (actor.role === "admin") return null;

  if (actor.role === "landlord") {
    if (
      actor.landlordName &&
      normStr(plot.landlordName) !== normStr(actor.landlordName)
    ) {
      return forbiddenResponse(
        `Forbidden: Landlord "${actor.landlordName}" cannot ${actionLabel} outside their assigned property portfolio.`
      );
    }
    return null;
  }

  if (actor.role === "caretaker") {
    if (!plot.caretakerName.trim()) {
      return forbiddenResponse(
        `Forbidden: Plot "${plot.name ?? ""}" has no caretaker assigned (direct agency management only).`
      );
    }
    if (
      actor.caretakerName &&
      normStr(plot.caretakerName) !== normStr(actor.caretakerName)
    ) {
      return forbiddenResponse(
        `Forbidden: Caretaker "${actor.caretakerName}" is not assigned to plot "${plot.name ?? ""}".`
      );
    }
    return null;
  }

  return null;
}
