/**
 * Pure, testable building blocks for the Scout Portal's Client Requests board
 * (`/api/house-requests` GET).
 *
 * Multi-tenant scoping for this board is area-based: `house_requests` has no
 * `agency_id`, so a scout is confined to the Eldoret areas/estates on their
 * server-resolved `marketplace_agents` profile. That profile is always looked up
 * with `agency_id = actor.agencyId` (see `findAgentForActor`), so a session from
 * another workspace can never widen the scout's operating scope.
 */
import { inArray, or, sql, type SQL } from "drizzle-orm";
import { houseRequests } from "@/db/schema";

export interface BoardAgentLike {
  accountType?: string;
  verificationStatus: string;
  eldoretAreas: readonly string[] | null | undefined;
  operatingEstates: readonly string[] | null | undefined;
}

/** Canonical, deduplicated operating areas from the scout's server-side profile. */
export function scoutOperatingAreas(
  agent: Pick<BoardAgentLike, "eldoretAreas" | "operatingEstates"> | null | undefined
): string[] {
  if (!agent) return [];
  const raw = [
    ...(Array.isArray(agent.eldoretAreas) ? agent.eldoretAreas : []),
    ...(Array.isArray(agent.operatingEstates) ? agent.operatingEstates : []),
  ];
  const areas = raw
    .filter((area): area is string => typeof area === "string" && area.trim() !== "")
    .map((area) => area.trim());
  return [...new Set(areas)];
}

/**
 * SQL predicate confining a verified scout to their declared operating areas.
 * Returns null when the profile declares no areas (strict isolation → empty
 * board, never a broader read).
 *
 * Drizzle renders a raw JS array inside `sql` as a parenthesised expression
 * list (`($1, $2)`). Passing that to `ANY(...)` produced
 * `"area" = ANY(($1, $2))`, which PostgreSQL rejects with SQLSTATE 42883
 * ("op ANY/ALL (array) requires array on right side") — an unhandled 500 that
 * surfaced in the Scout Portal as "The request failed. Try again." for every
 * verified scout with declared areas. `inArray` emits a valid `in ($1, $2)`
 * predicate, while scalar-vs-`text[]` checks (`$n = ANY(preferred_areas)`)
 * remain valid because the right-hand side is a real array column.
 */
export function scoutAreaCondition(
  agent: Pick<BoardAgentLike, "eldoretAreas" | "operatingEstates"> | null | undefined
): SQL | null {
  const scoutAreas = scoutOperatingAreas(agent);
  if (!scoutAreas.length) return null;
  return or(
    inArray(houseRequests.area, scoutAreas),
    inArray(houseRequests.estate, scoutAreas),
    ...scoutAreas.map((area) => sql`${area} = ANY(${houseRequests.preferredAreas})`)
  ) ?? null;
}

/**
 * Board read authorization: the platform owner (admin session) or a verified
 * marketplace agent. Suspended / pending / flagged profiles and sessions with
 * no agent profile are denied with 403, never a 500 or a silent widening.
 */
export function canViewClientRequests(args: {
  isAdmin: boolean;
  agent: Pick<BoardAgentLike, "verificationStatus"> | null | undefined;
}): boolean {
  if (args.isAdmin) return true;
  return Boolean(args.agent && args.agent.verificationStatus === "verified");
}

/** Metadata-only diagnostic shape for a non-200 board response (no PII). */
export interface BoardFailureLog {
  status: number;
  code: string;
  reason: string;
  countOnly: boolean;
}

/** Short, non-PII failure reason for a thrown server/database error. */
export function boardFailureReason(error: unknown): string {
  if (!error || typeof error !== "object") return "unknown_error";
  const err = error as { code?: unknown; name?: unknown; cause?: { code?: unknown } };
  const code =
    (typeof err.code === "string" && err.code.trim()) ||
    (typeof err.cause?.code === "string" && err.cause.code.trim()) ||
    "";
  if (code) return `error_code:${code}`;
  return typeof err.name === "string" && err.name.trim() ? err.name.trim() : "unexpected_error";
}
