/**
 * Property management indicator (`managed_by`) — pure, client-safe helpers.
 *
 * `AGENT`    → Ambua Nest Realty (or a scout) runs the property day to day.
 * `LANDLORD` → the owner manages it directly; the agency only lists or collects.
 */

export const MANAGED_BY_VALUES = ["AGENT", "LANDLORD"] as const;
export type ManagedBy = (typeof MANAGED_BY_VALUES)[number];

export const DEFAULT_MANAGED_BY: ManagedBy = "AGENT";

export const MANAGED_BY_LABELS: Record<ManagedBy, string> = {
  AGENT: "Managed by Agent",
  LANDLORD: "Managed by Landlord",
};

export const MANAGED_BY_OPTION_HINTS: Record<ManagedBy, string> = {
  AGENT: "The agency or a scout handles tenants, rent and maintenance.",
  LANDLORD: "The owner handles tenants, rent and maintenance directly.",
};

export function isManagedBy(value: unknown): value is ManagedBy {
  return typeof value === "string" && (MANAGED_BY_VALUES as readonly string[]).includes(value);
}

/**
 * Accepts `agent`, ` LANDLORD `, etc. Blank/missing input returns the default
 * (so omitted fields keep the legacy behaviour). Any other value returns null,
 * which callers must reject with a 422 rather than silently coercing.
 */
export function parseManagedByInput(raw: unknown): ManagedBy | null {
  if (raw === undefined || raw === null) return DEFAULT_MANAGED_BY;
  if (typeof raw !== "string") return null;
  const value = raw.trim().toUpperCase();
  if (!value) return DEFAULT_MANAGED_BY;
  return isManagedBy(value) ? value : null;
}

/** Badge text, or "" for unknown values so nothing misleading is rendered. */
export function managedByLabel(value: unknown): string {
  return isManagedBy(value) ? MANAGED_BY_LABELS[value] : "";
}
