import type { ViewRole } from "./types";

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
