/**
 * Multi-staff office accounts (Maker-Checker).
 * -------------------------------------------
 * Three staff roles live inside one agency (`agency_id`):
 *
 *  - `agency_owner`   — the CEO. Approves the queue, edits branding/Paybill,
 *                       edits commission, manages the team, deletes payments.
 *  - `office_manager` — office staff. Writes directly to the ledger, but cannot
 *                       touch branding/Paybill/commission, the team, or approve.
 *  - `field_agent`    — field staff. Every write is staged as `pending_approval`
 *                       for the CEO; office-wide plot visibility by default.
 *
 * Portal roles (caretaker / landlord / tenant) are NOT staff roles — they keep
 * using portal access codes and are handled by `src/lib/rbac.ts`.
 */

export type StaffRole = "agency_owner" | "office_manager" | "field_agent";

export const STAFF_ROLES: StaffRole[] = [
  "agency_owner",
  "office_manager",
  "field_agent",
];

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  agency_owner: "Agency Owner / CEO",
  office_manager: "Office Manager",
  field_agent: "Field Agent",
};

export const STAFF_ROLE_HINTS: Record<StaffRole, string> = {
  agency_owner:
    "Full control: approves the queue, manages staff, edits branding, Paybill and commission.",
  office_manager:
    "Posts tenants, payments and notices directly. Cannot approve, manage staff or change branding, Paybill or commission.",
  field_agent:
    "Submits tenants, payments, plots, adjustments and notices for CEO approval. Office-wide plot visibility.",
};

/** Unknown / empty staff roles resolve to the CEO (legacy access-code logins). */
export function normalizeStaffRole(raw: string | null | undefined): StaffRole {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "office_manager" || value === "field_agent") return value;
  return "agency_owner";
}

export function isStaffRole(value: unknown): value is StaffRole {
  return (
    value === "agency_owner" ||
    value === "office_manager" ||
    value === "field_agent"
  );
}

export interface StaffActorLike {
  role: string;
  staffRole?: string | null;
  userId?: string | null;
  agencyId?: string | null;
}

/** True when this actor is a field agent (writes must be staged). */
export function isFieldAgent(actor: StaffActorLike | null | undefined): boolean {
  if (!actor) return false;
  if (actor.role !== "admin") return false;
  return normalizeStaffRole(actor.staffRole) === "field_agent";
}

/** True for the agency CEO (and for legacy sessions with no staff role). */
export function isAgencyOwner(actor: StaffActorLike | null | undefined): boolean {
  if (!actor) return false;
  if (actor.role !== "admin") return false;
  return normalizeStaffRole(actor.staffRole) === "agency_owner";
}

export type StaffCapability =
  | "approve_records"
  | "manage_team"
  | "edit_branding"
  | "edit_paybill"
  | "edit_commission"
  | "delete_payments"
  | "direct_write"
  | "manage_whatsapp"
  | "view_whatsapp";

const CAPABILITIES: Record<StaffRole, StaffCapability[]> = {
  agency_owner: [
    "approve_records",
    "manage_team",
    "edit_branding",
    "edit_paybill",
    "edit_commission",
    "delete_payments",
    "direct_write",
    // WhatsApp credentials are tenant secrets: CEO only, never delegated.
    "manage_whatsapp",
    "view_whatsapp",
  ],
  office_manager: ["delete_payments", "direct_write", "view_whatsapp"],
  field_agent: [],
};

export function staffCan(
  actor: StaffActorLike | null | undefined,
  capability: StaffCapability
): boolean {
  if (!actor) return false;
  // Portal roles never get staff capabilities.
  if (actor.role !== "admin") return false;
  return CAPABILITIES[normalizeStaffRole(actor.staffRole)].includes(capability);
}

/**
 * Plot-level field-agent restriction.
 *
 * `restrictedAgentIds` is a JSON array of `agency_users.id`. An empty list means
 * the plot is open to every field agent in the agency (office-wide coverage, so
 * teammates can stand in for one another).
 */
export function parseRestrictedAgentIds(raw: string | null | undefined): string[] {
  const value = (raw ?? "").trim();
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string" && Boolean(id));
  } catch {
    return [];
  }
}

/** Serialises a list of agent ids for storage (deduped, trimmed, stable). */
export function serializeRestrictedAgentIds(ids: string[] | null | undefined): string {
  const clean = Array.from(
    new Set((ids ?? []).map((id) => (id ?? "").trim()).filter(Boolean))
  ).sort();
  return clean.length ? JSON.stringify(clean) : "";
}

/**
 * Whether a staff actor may see a plot.
 *  - Agency owner / office manager → every plot in their agency.
 *  - Field agent → every plot with no restriction, or one that lists them.
 */
export function staffCanSeePlot(
  actor: StaffActorLike | null | undefined,
  plot: { restrictedAgentIds?: string | null }
): boolean {
  if (!actor) return false;
  if (normalizeStaffRole(actor.staffRole) !== "field_agent") return true;
  const restricted = parseRestrictedAgentIds(plot.restrictedAgentIds);
  if (restricted.length === 0) return true;
  const userId = (actor.userId ?? "").trim();
  return Boolean(userId) && restricted.includes(userId);
}

/** Validation shared by the team API and the invite form. */
export function validateStaffPassword(password: string): string | null {
  if (password.length < 8) return "Password must be at least 8 characters.";
  if (password.length > 200) return "Password is too long.";
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return "Password must contain at least one letter and one number.";
  }
  return null;
}
