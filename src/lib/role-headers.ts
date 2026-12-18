import type { ViewRole } from "./types";

/**
 * @deprecated Client-supplied scope headers are no longer trusted.
 *
 * The server derives the actor (role, agency, landlord/caretaker/tenant scope)
 * exclusively from the httpOnly `ambua_session` cookie — see `src/lib/rbac.ts`.
 * These headers are still sent by some components for backward compatibility
 * but they cannot widen access: `resolveActorContext` ignores them entirely.
 *
 * Keep new code on `credentials: "same-origin"` fetches (the default) and let
 * the browser carry the session cookie.
 */

export interface ClientRoleScope {
  role: ViewRole;
  agencyId: string;
  landlordName?: string;
  caretakerName?: string;
  tenantId?: string;
}

export function buildApiHeaders(
  scope: ClientRoleScope,
  includeJson = true
): Record<string, string> {
  const headers: Record<string, string> = {
    "x-ambua-role": scope.role,
    "x-ambua-agency-id": scope.agencyId,
  };
  if (includeJson) {
    headers["Content-Type"] = "application/json";
  }
  if (scope.landlordName) {
    headers["x-ambua-landlord"] = scope.landlordName;
  }
  if (scope.caretakerName) {
    headers["x-ambua-caretaker"] = scope.caretakerName;
  }
  if (scope.tenantId) {
    headers["x-ambua-tenant-id"] = scope.tenantId;
  }
  return headers;
}
