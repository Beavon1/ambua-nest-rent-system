/**
 * Physical-unit identity.
 *
 * A unit is typed in many ways — "A3", "a-3", " A 3", "Unit A3" — but it is one
 * door. `unitKey()` collapses those spellings, and `UNIT_KEY_SQL` is the exact
 * same rule in SQL, used by the partial unique index so the database enforces
 * what the app checks. Keep the two in step.
 *
 * Digits separated by punctuation stay distinct ("1-2" is not "12").
 */
export const LIVE_UNIT_STATUSES = ["active", "notice", "vacant"] as const;

export function isLiveUnitStatus(status: string | null | undefined): boolean {
  return (LIVE_UNIT_STATUSES as readonly string[]).includes(status ?? "");
}

/**
 * A unit is OCCUPIED when a resident is still in it. That is an `active`
 * tenancy or a tenancy on `notice` (the tenant is moving out but has not
 * left yet). This is the single definition shared by the dashboard KPI card
 * (`ledgerKpis`), the workspace KPIs, the portal summaries and the
 * portfolio/Executive-Brief reports, so every "occupied" figure agrees.
 *
 * A `vacant` unit is not occupied; a former tenant row is not occupied.
 */
export function isOccupiedTenantStatus(status: string | null | undefined): boolean {
  return status === "active" || status === "notice";
}

export function unitKey(raw: string | null | undefined): string {
  return (raw ?? "")
    .toUpperCase()
    .replace(/^\s*(UNIT|HOUSE|HSE|ROOM|RM|DOOR)([\s.:#-]+|(?=[0-9]))/, "")
    .replace(/([0-9])[^A-Z0-9]+(?=[0-9])/g, "$1~")
    .replace(/[^A-Z0-9~]/g, "");
}

export const UNIT_KEY_SQL = `regexp_replace(
  regexp_replace(
    regexp_replace(upper(unit_number), '^\\s*(UNIT|HOUSE|HSE|ROOM|RM|DOOR)([\\s.:#-]+|(?=[0-9]))', ''),
    '([0-9])[^A-Z0-9]+(?=[0-9])', '\\1~', 'g'
  ),
  '[^A-Z0-9~]', '', 'g'
)`;

/** Fails with 23505 while duplicate live units still exist. */
export const UNIT_UNIQUE_INDEX_SQL = `
  CREATE UNIQUE INDEX IF NOT EXISTS uq_tenants_plot_unit_live
  ON tenants(plot_id, (${UNIT_KEY_SQL}))
  WHERE status IN ('active', 'notice', 'vacant')
`;
