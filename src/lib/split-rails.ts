/**
 * Split payment rails — where RENT goes vs where PENALTIES / AGENCY FEES go.
 *
 * Two independent rails per workspace, each overridable per property (0033):
 *
 *   Rent rail      `rent_paybill` / `rent_till` / `rent_account_name`
 *                  Ambua Nest Realty direct-to-landlord plots: Paybill 100400,
 *                  account `benom` (the landlord's own rail).
 *   Penalty rail   `penalty_till` / `penalty_paybill` / `penalty_account_name`
 *                  Penalties, viewing/commitment fees and agency charges:
 *                  Buy Goods Till 9597373 (registered under Beavon Atambo).
 *
 * The two never mix. An agency-collected property keeps using the agency's own
 * receiving rail for rent, so a seeded landlord Paybill can never capture
 * agency-collected money; the penalty rail is independent of who collects rent.
 *
 * This module is pure and client-safe: it only decides which destination to
 * *print*. It never recalculates a ledger figure, commission (5%–6%), a viewing
 * or commitment fee, or a receipt.
 */

export type RailKind = "paybill" | "till" | "";

export interface Rail {
  kind: RailKind;
  /** Paybill business number or Buy Goods till number. */
  number: string;
  /** Account / reference the payer quotes ('' when not applicable). */
  account: string;
  /** Pre-composed "Paybill 100400 · Account: benom" line ('' when unset). */
  line: string;
  /** TRUE when at least one number is present. */
  configured: boolean;
  /** Where the value came from, for the settings UI and the AI prompt. */
  source: "property" | "landlord" | "receiving" | "workspace" | "agency-default" | "none";
}

/** Ambua Nest Realty's Buy Goods till — the platform's penalty / agency rail. */
export const PLATFORM_PENALTY_TILL = "9597373";
/** Ambua Nest Realty's registered till owner (printed next to the till). */
export const PLATFORM_PENALTY_TILL_OWNER = "Beavon Atambo";

export interface RailAgency {
  name?: string | null;
  isPlatformOwner?: boolean | null;
  /** Workspace rent rail (direct-to-landlord default). */
  rentPaybill?: string | null;
  rentTill?: string | null;
  rentAccountName?: string | null;
  /** Workspace penalty / agency-fee rail. */
  penaltyTill?: string | null;
  penaltyPaybill?: string | null;
  penaltyAccountName?: string | null;
  /** Legacy agency receiving rail, used for agency-collected rent. */
  paybillNumber?: string | null;
  tillNumber?: string | null;
  accountPrefix?: string | null;
}

export interface RailPlot {
  rentCollectionMode?: string | null;
  collectionMode?: string | null;
  /** 0033 overrides. */
  rentPaybill?: string | null;
  rentTill?: string | null;
  rentAccountName?: string | null;
  penaltyTill?: string | null;
  penaltyPaybill?: string | null;
  penaltyAccountName?: string | null;
  /** Existing per-plot rails (0020-era). */
  landlordPaybill?: string | null;
  landlordTill?: string | null;
  receivingPaybill?: string | null;
  receivingTill?: string | null;
  receivingAccountRef?: string | null;
}

const clean = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function rail(
  kind: RailKind,
  number: string,
  account: string,
  source: Rail["source"]
): Rail {
  const n = clean(number);
  const a = clean(account);
  const configured = Boolean(n);
  const line = configured
    ? `${kind === "till" ? "Till" : "Paybill"} ${n}${a ? ` · Account: ${a}` : ""}`
    : "";
  return { kind: configured ? kind : "", number: n, account: a, line, configured, source: configured ? source : "none" };
}

/** TRUE when the property is in direct-to-landlord mode (0032 or legacy value). */
export function isDirectToLandlord(plot: RailPlot | null | undefined): boolean {
  const mode = clean(plot?.rentCollectionMode) || clean(plot?.collectionMode);
  return mode === "direct_to_landlord";
}

/**
 * Where this property's RENT is paid.
 *
 * 1. the property's own `rent_*` override,
 * 2. direct-to-landlord: the landlord rail (`landlord_paybill` / `landlord_till`),
 *    then the workspace rent rail,
 * 3. agency-collected: the property's receiving rail, then the workspace rent
 *    rail, then the agency's own Paybill / Till.
 */
export function resolveRentRail(
  plot: RailPlot | null | undefined,
  agency: RailAgency | null | undefined
): Rail {
  const propertyNumber = clean(plot?.rentPaybill) || clean(plot?.rentTill);
  if (propertyNumber) {
    const isTill = !clean(plot?.rentPaybill) && Boolean(clean(plot?.rentTill));
    const account = clean(plot?.rentAccountName) || (!isTill ? clean(agency?.rentAccountName) : "");
    return rail(isTill ? "till" : "paybill", propertyNumber, account, "property");
  }

  if (isDirectToLandlord(plot)) {
    const landlordNumber = clean(plot?.landlordPaybill) || clean(plot?.landlordTill);
    if (landlordNumber) {
      const isTill = !clean(plot?.landlordPaybill) && Boolean(clean(plot?.landlordTill));
      return rail(
        isTill ? "till" : "paybill",
        landlordNumber,
        clean(plot?.rentAccountName) || clean(agency?.rentAccountName),
        "landlord"
      );
    }
    const workspaceNumber = clean(agency?.rentPaybill) || clean(agency?.rentTill);
    if (workspaceNumber) {
      const isTill = !clean(agency?.rentPaybill) && Boolean(clean(agency?.rentTill));
      return rail(
        isTill ? "till" : "paybill",
        workspaceNumber,
        clean(agency?.rentAccountName),
        "workspace"
      );
    }
    return rail("paybill", "", "", "none");
  }

  // Agency-collected: the property's receiving rail first, then the agency's.
  const receivingNumber = clean(plot?.receivingPaybill) || clean(plot?.receivingTill);
  if (receivingNumber) {
    const isTill = !clean(plot?.receivingPaybill) && Boolean(clean(plot?.receivingTill));
    return rail(
      isTill ? "till" : "paybill",
      receivingNumber,
      clean(plot?.receivingAccountRef) || clean(agency?.accountPrefix),
      "receiving"
    );
  }
  // Agency-collected: the agency's OWN receiving rail wins. The workspace
  // `rent_*` columns describe the landlord rail used on direct plots, so using
  // them here would send agency-collected rent to a landlord's Paybill.
  const agencyNumber = clean(agency?.paybillNumber) || clean(agency?.tillNumber);
  if (agencyNumber) {
    const isTill = !clean(agency?.paybillNumber) && Boolean(clean(agency?.tillNumber));
    return rail(isTill ? "till" : "paybill", agencyNumber, clean(agency?.accountPrefix), "agency-default");
  }
  return rail("paybill", "", "", "none");
}

/**
 * The workspace-level rent rail: `rent_*` when configured, otherwise the
 * agency's own Paybill/Till. Used for guest answers and the settings preview —
 * a specific property always resolves through `resolveRentRail()`.
 */
export function resolveWorkspaceRentRail(agency: RailAgency | null | undefined): Rail {
  const railNumber = clean(agency?.rentPaybill) || clean(agency?.rentTill);
  if (railNumber) {
    const isTill = !clean(agency?.rentPaybill) && Boolean(clean(agency?.rentTill));
    return rail(isTill ? "till" : "paybill", railNumber, clean(agency?.rentAccountName), "workspace");
  }
  const agencyNumber = clean(agency?.paybillNumber) || clean(agency?.tillNumber);
  if (agencyNumber) {
    const isTill = !clean(agency?.paybillNumber) && Boolean(clean(agency?.tillNumber));
    return rail(
      isTill ? "till" : "paybill",
      agencyNumber,
      clean(agency?.accountPrefix),
      "agency-default"
    );
  }
  return rail("paybill", "", "", "none");
}

/**
 * Where this property's LATE PENALTIES, viewing/commitment fees and agency
 * charges are paid. Never the landlord's rent rail.
 *
 * 1. the property's own `penalty_*` override,
 * 2. the workspace penalty rail,
 * 3. the platform owner's Till 9597373,
 * 4. the agency's own Paybill / Till (never blank).
 */
export function resolvePenaltyRail(
  plot: RailPlot | null | undefined,
  agency: RailAgency | null | undefined
): Rail {
  const propertyNumber = clean(plot?.penaltyTill) || clean(plot?.penaltyPaybill);
  if (propertyNumber) {
    const isTill = Boolean(clean(plot?.penaltyTill));
    return rail(
      isTill ? "till" : "paybill",
      propertyNumber,
      clean(plot?.penaltyAccountName) || clean(agency?.penaltyAccountName),
      "property"
    );
  }

  const workspaceTill = clean(agency?.penaltyTill);
  if (workspaceTill) {
    return rail("till", workspaceTill, clean(agency?.penaltyAccountName), "workspace");
  }
  const workspacePaybill = clean(agency?.penaltyPaybill);
  if (workspacePaybill) {
    return rail("paybill", workspacePaybill, clean(agency?.penaltyAccountName), "workspace");
  }
  if (agency?.isPlatformOwner) {
    return rail("till", PLATFORM_PENALTY_TILL, PLATFORM_PENALTY_TILL_OWNER, "agency-default");
  }
  const fallbackTill = clean(agency?.tillNumber);
  if (fallbackTill) {
    return rail("till", fallbackTill, clean(agency?.accountPrefix), "agency-default");
  }
  return rail("paybill", clean(agency?.paybillNumber), clean(agency?.accountPrefix), "agency-default");
}

/** "Rent → Paybill 100400 · Account: benom" or a safe fallback sentence. */
export function rentRailLine(railValue: Rail, agencyName?: string | null): string {
  if (railValue.configured) {
    const head = `${railValue.kind === "till" ? "Till" : "Paybill"} ${railValue.number}`;
    return railValue.account ? `${head} · Account: ${railValue.account}` : head;
  }
  return `Rent details for your unit${agencyName ? ` from ${agencyName}` : ""} — contact the desk for the current account`;
}

/** "Till 9597373 (Beavon Atambo)" / "Paybill 522533 · Account: AMBUA". */
export function penaltyRailLine(railValue: Rail): string {
  if (!railValue.configured) return "the agency desk (no penalty rail configured)";
  const head = `${railValue.kind === "till" ? "Till" : "Paybill"} ${railValue.number}`;
  return railValue.account ? `${head} (${railValue.account})` : head;
}

/** Guard against printing "Official M-Pesa Paybill: **" anywhere. */
export function safeRailText(railValue: Rail, fallback = "details on request"): string {
  return railValue.configured ? railValue.line : fallback;
}

/* ------------------------------------------------------------ social links */

export interface SocialLink {
  platform: string;
  label: string;
  url: string;
}

/** Normalises the JSONB column into at most six links with https URLs. */
export function normalizeSocialLinks(value: unknown): SocialLink[] {
  const rows = Array.isArray(value)
    ? value
    : typeof value === "string" && value.trim()
      ? (() => {
          try {
            const parsed = JSON.parse(value);
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        })()
      : [];
  const out: SocialLink[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const url = clean(record.url).slice(0, 300);
    if (!/^https?:\/\//i.test(url)) continue;
    const platform = clean(record.platform).toLowerCase().slice(0, 24) || "website";
    const label = clean(record.label).slice(0, 60) || platform;
    out.push({ platform, label, url });
    if (out.length >= 6) break;
  }
  return out;
}
