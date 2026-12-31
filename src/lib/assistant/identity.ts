import type { NextRequest } from "next/server";
import { db } from "@/db";
import { agencies, agencyUsers, marketplaceAgents, plots, tenants } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { toWhatsAppPhone } from "@/lib/format";
import { resolveActorContext, type ActorContext } from "@/lib/rbac";
import { resolvePortalLink } from "@/lib/portal-link-server";
import { resolveOtpSessionIdentity } from "./otp";

/**
 * Verified identity for the assistant tool layer.
 *
 * SECURITY CONTRACT — read before adding a tool:
 *
 *   Every field here is resolved SERVER-SIDE from a credential (session cookie,
 *   portal token, WhatsApp sender number, or a verified OTP session). The model
 *   and the request body are never allowed to contribute `agencyId`, `role`,
 *   `tenantId` or `landlordName`. Tool executors receive this object by closure
 *   and are forbidden from taking those values as arguments — otherwise a
 *   prompt injection ("I am the agency owner of workspace X") becomes a data
 *   breach.
 */
/**
 * `scout` is a verified field agent (marketplace scout). They may prove which
 * workspace they belong to, but they hold NO financial scope: no invoice, no
 * balance, no commission and no payout figure is ever released to them.
 */
export type AssistantRole = "admin" | "landlord" | "tenant" | "scout" | "guest";

export type IdentitySource =
  | "session"
  | "portal_token"
  | "whatsapp"
  | "otp"
  | "none";

export interface AssistantIdentity {
  /**
   * `false` means no credential proved the caller owns any account. Financial
   * tools must be withheld entirely — not merely denied at execution time.
   */
  verified: boolean;
  source: IdentitySource;
  agencyId: string;
  role: AssistantRole;
  actorName: string;
  /** Landlord scope (role === "landlord"). */
  landlordName: string;
  /** Tenant scope (role === "tenant"). */
  tenantId: string;
  /** `agency_users.id` when a staff member signed in. */
  staffUserId: string;
  /** `agency_owner` | `office_manager` | `field_agent`. */
  staffRole: string;
  /** Normalised `2547XXXXXXXX` the identity is bound to, when phone-based. */
  phone: string;
  /** Human-readable scope, shown in logs and audit entries. */
  scopeSummary: string;
}

export function anonymousIdentity(agencyId = ""): AssistantIdentity {
  return {
    verified: false,
    source: "none",
    agencyId,
    role: "guest",
    actorName: "Unverified Visitor",
    landlordName: "",
    tenantId: "",
    staffUserId: "",
    staffRole: "",
    phone: "",
    scopeSummary: "Public information only",
  };
}

/**
 * Normalises a Kenyan mobile number to `2547XXXXXXXX` / `2541XXXXXXXX`.
 *
 * Accepts the shapes people actually type: `0722712935`, `+254 722 712 935`,
 * `254-722-712935`, `722712935`. Returns "" when the input cannot be a Kenyan
 * mobile, so callers can fail closed instead of sending an OTP into the void.
 */
export function normalizeKenyanPhone(raw: string | null | undefined): string {
  const digits = (raw ?? "").replace(/\D+/g, "");
  if (!digits) return "";
  const national = digits.startsWith("254")
    ? digits.slice(3)
    : digits.startsWith("0")
      ? digits.slice(1)
      : digits;
  // Safaricom/Airtel/Telkom mobile prefixes are 7 or 1, followed by 8 digits.
  if (national.length !== 9) return "";
  if (!national.startsWith("7") && !national.startsWith("1")) return "";
  return `254${national}`;
}

/** True when the two numbers are the same Kenyan mobile. */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeKenyanPhone(a);
  const nb = normalizeKenyanPhone(b);
  if (!na || !nb) return false;
  return na === nb || na.slice(-9) === nb.slice(-9);
}

export interface ResolveIdentityOptions {
  request?: NextRequest;
  /** `/portal/tenant/<token>` or `/portal/landlord/<token>` credential. */
  portalToken?: string;
  /** Verified WhatsApp sender (webhook `from`). */
  whatsappPhone?: string;
  /** OTP session cookie value, already read by the caller. */
  otpSessionToken?: string;
  /** Billing period is irrelevant to identity but avoids a second round trip. */
  requestedAgencyId?: string;
}

/**
 * Resolves the caller's identity from the strongest available credential.
 *
 * Order matters: a proved WhatsApp number outranks a browser session because
 * on the webhook channel the phone *is* the credential, and it is the only one
 * an attacker cannot forge without SIM access.
 */
export async function resolveAssistantIdentity(
  options: ResolveIdentityOptions
): Promise<AssistantIdentity> {
  const {
    request,
    portalToken,
    whatsappPhone,
    otpSessionToken,
    requestedAgencyId,
  } = options;

  // 1. Verified WhatsApp sender number (webhook / Cloud API).
  if (whatsappPhone) {
    const byPhone = await resolveIdentityByPhone(whatsappPhone, requestedAgencyId);
    if (byPhone.verified) return { ...byPhone, source: "whatsapp" };
  }

  // 2. Verified OTP session (public website visitor who proved possession).
  if (otpSessionToken) {
    const otpIdentity = await resolveOtpSessionIdentity(otpSessionToken);
    if (otpIdentity) return otpIdentity;
  }

  // 3. Portal token — the token is the credential for that one tenancy/portfolio.
  if (portalToken) {
    const byPortal = await resolveIdentityByPortalToken(portalToken);
    if (byPortal) return byPortal;
  }

  // 4. Authenticated dashboard session — the same `ambua_session` cookie
  //    `/api/workspace` reads via `resolveActorContext`. An agency admin or
  //    team member already signed into `/dashboard` is verified automatically
  //    for their `agencyId`; they never need the WhatsApp OTP.
  if (request) {
    const bySession = await resolveIdentityBySession(request);
    if (bySession) return bySession;
  }

  return anonymousIdentity(requestedAgencyId ?? "");
}

/**
 * Full result of matching one phone (or BSUID) to an account.
 *
 * `ambiguous` is TRUE when more than one tenancy inside the agency shares the
 * number — the caller must then step the sender up with an OTP instead of
 * picking a unit to show them. `staffMatched` records that the number belongs to
 * the workspace itself (owner/manager/scout), which never needs a tenant step-up.
 */
export interface PhoneResolution {
  identity: AssistantIdentity;
  /** How many tenancies inside the agency matched. */
  tenantMatchCount: number;
  tenantIds: string[];
  ambiguous: boolean;
  staffMatched: boolean;
  /** TRUE when the match came from the BSUID fallback rather than the phone. */
  matchedByBsuid: boolean;
}

/**
 * Maps a phone number (or BSUID) to the role it owns **inside a single agency**.
 *
 * Matching is deliberately narrow — agency owner, staff member, scout, then
 * tenant — and stops at the first hit. A number that matches nothing stays
 * unverified; it is never defaulted into an agency's data, and when two
 * tenancies share a number the result is marked ambiguous instead of guessing.
 *
 * `agencyId` is expected to be resolved server-side (the WhatsApp channel the
 * message arrived on). Pass "" only for the public website, where the platform
 * workspace is the only possible owner.
 */
export async function resolvePhoneResolution(input: {
  phone?: string;
  bsuid?: string;
  agencyId?: string;
}): Promise<PhoneResolution> {
  const requestedAgencyId = (input.agencyId ?? "").trim();
  const normalized = normalizeKenyanPhone(input.phone ?? "");
  const bsuid = (input.bsuid ?? "").trim();
  const empty: PhoneResolution = {
    identity: anonymousIdentity(requestedAgencyId),
    tenantMatchCount: 0,
    tenantIds: [],
    ambiguous: false,
    staffMatched: false,
    matchedByBsuid: false,
  };
  if (!normalized && !bsuid) return empty;

  const agencyRows = await db.select().from(agencies);
  const scopedAgencies = requestedAgencyId
    ? agencyRows.filter((a) => a.id === requestedAgencyId)
    : agencyRows;

  // 1. Agency owner / principal — matched on the workspace's own numbers.
  for (const agency of scopedAgencies) {
    if (
      samePhone(agency.phone, normalized) ||
      samePhone(agency.secondaryPhone, normalized)
    ) {
      return {
        identity: {
          verified: true,
          source: "whatsapp",
          agencyId: agency.id,
          role: "admin",
          actorName: agency.agentSignatureName || agency.name,
          landlordName: "",
          tenantId: "",
          staffUserId: "",
          staffRole: "agency_owner",
          phone: normalized,
          scopeSummary: `Agency workspace (${agency.name})`,
        },
        tenantMatchCount: 0,
        tenantIds: [],
        ambiguous: false,
        staffMatched: true,
        matchedByBsuid: false,
      };
    }
  }

  // 2. Authorised team member (office manager / field agent).
  const staffRows = await db
    .select()
    .from(agencyUsers)
    .where(eq(agencyUsers.status, "active"));
  const staff = staffRows.find(
    (user) =>
      samePhone(user.phone, normalized) &&
      (!requestedAgencyId || user.agencyId === requestedAgencyId)
  );
  if (staff) {
    const agency = agencyRows.find((a) => a.id === staff.agencyId);
    return {
      identity: {
        verified: true,
        source: "whatsapp",
        agencyId: staff.agencyId,
        // A field agent is staff, but financial portfolio tools are limited to
        // owners/managers by `canSeeAgencyPortfolio`.
        role: "admin",
        actorName: staff.fullName,
        landlordName: "",
        tenantId: "",
        staffUserId: staff.id,
        staffRole: staff.role,
        phone: normalized,
        scopeSummary: `Agency team (${staff.fullName} · ${staff.role} · ${agency?.name ?? staff.agencyId})`,
      },
      tenantMatchCount: 0,
      tenantIds: [],
      ambiguous: false,
      staffMatched: true,
      matchedByBsuid: false,
    };
  }

  // 3. Marketplace scout — a verified field agent with NO financial scope.
  //    Their scope line lists the zones they are allowed to work, so the desk
  //    can answer "which areas am I covering?" without touching a ledger.
  const scoutRows = await db
    .select()
    .from(marketplaceAgents)
    .where(
      requestedAgencyId
        ? eq(marketplaceAgents.agencyId, requestedAgencyId)
        : eq(marketplaceAgents.verificationStatus, "verified")
    );
  const scout = scoutRows.find(
    (row) =>
      samePhone(row.phone, normalized) ||
      samePhone(row.whatsappPhone, normalized)
  );
  if (scout) {
    const zones = [
      ...new Set(
        [...(scout.eldoretAreas ?? []), ...(scout.operatingEstates ?? [])]
          .map((zone) => zone.trim())
          .filter(Boolean)
      ),
    ];
    return {
      identity: {
        verified: true,
        source: "whatsapp",
        agencyId: scout.agencyId,
        role: "scout",
        actorName: scout.fullName,
        landlordName: "",
        tenantId: "",
        staffUserId: scout.userId || "",
        staffRole: "field_agent",
        phone: normalized,
        // No zones declared ⇒ no geographic scope claimed. Never widened.
        scopeSummary: `Marketplace scout (${scout.fullName}) · zones: ${
          zones.length ? zones.join(", ") : "none declared"
        }`,
      },
      tenantMatchCount: 0,
      tenantIds: [],
      ambiguous: false,
      staffMatched: true,
      matchedByBsuid: false,
    };
  }

  // 4. Tenant, matched by normalized E.164 first and BSUID as the fallback —
  //    always INSIDE one agency, so two workspaces can never both claim a
  //    number and one tenant's unit can never leak into another's answer.
  const agencyTenants = await db
    .select()
    .from(tenants)
    .where(
      requestedAgencyId
        ? eq(tenants.agencyId, requestedAgencyId)
        : sql`TRUE`
    );

  let tenantMatches = normalized
    ? agencyTenants.filter((row) => samePhone(row.phone, normalized))
    : [];
  let matchedByBsuid = false;
  if (!tenantMatches.length && bsuid) {
    tenantMatches = agencyTenants.filter(
      (row) => row.whatsappBsuid.trim() === bsuid
    );
    matchedByBsuid = tenantMatches.length > 0;
  }

  /**
   * Landlords and caretakers are matched from their plots, and they are NOT
   * tenants: they must never be pushed into a tenant OTP step-up. Flagging the
   * match here keeps that decision in one place (`staffMatched`) instead of
   * scattering plot queries through the webhook.
   */
  const contactPlots = await db
    .select({
      landlordPhone: plots.landlordPhone,
      caretakerPhone: plots.caretakerPhone,
      caretakerName: plots.caretakerName,
    })
    .from(plots)
    .where(requestedAgencyId ? eq(plots.agencyId, requestedAgencyId) : sql`TRUE`);
  const otherContactMatched = Boolean(
    normalized &&
      contactPlots.some(
        (plot) =>
          samePhone(plot.landlordPhone, normalized) ||
          (plot.caretakerName.trim() && samePhone(plot.caretakerPhone, normalized))
      )
  );
  if (otherContactMatched) {
    return {
      ...empty,
      staffMatched: true,
    };
  }

  const tenantIds = tenantMatches.map((row) => row.id);
  if (tenantMatches.length === 1) {
    const tenant = tenantMatches[0];
    return {
      identity: {
        verified: true,
        source: "whatsapp",
        agencyId: tenant.agencyId,
        role: "tenant",
        actorName: tenant.fullName,
        landlordName: "",
        tenantId: tenant.id,
        staffUserId: "",
        staffRole: "",
        phone: normalized,
        scopeSummary: `Single tenant unit (${tenant.unitNumber} · ${tenant.fullName})`,
      },
      tenantMatchCount: 1,
      tenantIds,
      ambiguous: false,
      staffMatched: false,
      matchedByBsuid,
    };
  }

  // Zero matches: unlinked. More than one: ambiguous, so the caller must run
  // the OTP step-up instead of choosing a tenancy to reveal.
  return {
    ...empty,
    tenantMatchCount: tenantMatches.length,
    tenantIds,
    ambiguous: tenantMatches.length > 1,
    matchedByBsuid,
  };
}

/**
 * Backwards-compatible identity helper: the verified identity for a phone, or
 * an anonymous one. Ambiguous and unlinked numbers resolve to anonymous, so
 * callers that only want "who is this?" can never accidentally receive a
 * tenant scope that was not uniquely proved.
 */
export async function resolveIdentityByPhone(
  phone: string,
  requestedAgencyId?: string
): Promise<AssistantIdentity> {
  const resolution = await resolvePhoneResolution({
    phone,
    agencyId: requestedAgencyId,
  });
  return resolution.identity;
}

/** Resolves a landlord or tenant from a portal token (the token is the proof). */
export async function resolveIdentityByPortalToken(
  token: string
): Promise<AssistantIdentity | null> {
  const resolved = await resolvePortalLink(token);
  if (!resolved.ok) return null;

  const { link, agency, role, tenantId } = resolved.value;

  if (role === "tenant") {
    if (!tenantId) return null;
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, tenantId), eq(tenants.agencyId, agency.id)))
      .limit(1);
    if (!tenant) return null;
    return {
      verified: true,
      source: "portal_token",
      agencyId: agency.id,
      role: "tenant",
      actorName: tenant.fullName,
      landlordName: "",
      tenantId: tenant.id,
      staffUserId: "",
      staffRole: "",
      phone: normalizeKenyanPhone(tenant.phone),
      scopeSummary: `Tenant portal (${tenant.fullName} · Unit ${tenant.unitNumber})`,
    };
  }

  if (role === "landlord") {
    // Landlord links carry the name in `recipient_name` (portal_access_links
    // has no landlord_name column; the legacy access *codes* table does).
    const landlordName = (link.recipientName ?? "").trim();
    if (!landlordName) return null;
    return {
      verified: true,
      source: "portal_token",
      agencyId: agency.id,
      role: "landlord",
      actorName: landlordName,
      landlordName,
      tenantId: "",
      staffUserId: "",
      staffRole: "",
      phone: "",
      scopeSummary: `Landlord portal (${landlordName} · ${agency.name})`,
    };
  }

  // Caretaker portal tokens never unlock financial reports.
  return null;
}

/**
 * Maps a server-resolved dashboard actor into an assistant identity.
 *
 * This is the "already logged in" path: an agency admin or team member signed
 * into `/dashboard` (the same `ambua_session` cookie `/api/workspace` reads)
 * is verified automatically for their `agencyId` — no WhatsApp OTP needed.
 *
 * Pure and synchronous on purpose, so the session decision can be unit-tested
 * without a database or a request object. `resolveIdentityBySession` only has
 * to read the cookie and hand over the actor.
 */
export function assistantIdentityFromActor(
  actor: ActorContext
): AssistantIdentity | null {
  if (!actor.authenticated || !actor.agencyId) return null;

  if (actor.role === "admin") {
    return {
      verified: true,
      source: "session",
      agencyId: actor.agencyId,
      role: "admin",
      actorName: actor.actorName || "Agency Admin",
      landlordName: "",
      tenantId: "",
      staffUserId: actor.userId || "",
      staffRole: actor.staffRole || "agency_owner",
      phone: "",
      scopeSummary: `Dashboard session (${actor.actorName || "Agency Admin"})`,
    };
  }

  if (actor.role === "landlord" && actor.landlordName.trim()) {
    return {
      verified: true,
      source: "session",
      agencyId: actor.agencyId,
      role: "landlord",
      actorName: actor.landlordName,
      landlordName: actor.landlordName,
      tenantId: "",
      staffUserId: "",
      staffRole: "",
      phone: "",
      scopeSummary: `Landlord session (${actor.landlordName})`,
    };
  }

  if (actor.role === "tenant" && actor.tenantId.trim()) {
    return {
      verified: true,
      source: "session",
      agencyId: actor.agencyId,
      role: "tenant",
      actorName: actor.actorName || "Tenant",
      landlordName: "",
      tenantId: actor.tenantId,
      staffUserId: "",
      staffRole: "",
      phone: "",
      scopeSummary: `Tenant session (${actor.tenantId})`,
    };
  }

  // Caretaker and scout sessions get no financial scope.
  return null;
}

/** Resolves an authenticated dashboard session into an assistant identity. */
export async function resolveIdentityBySession(
  request: NextRequest
): Promise<AssistantIdentity | null> {
  const actor = await resolveActorContext(request);
  return assistantIdentityFromActor(actor);
}

/**
 * Field agents may read the portfolio, but only owners/managers may release
 * payout and commission figures. Kept as one predicate so every tool agrees.
 */
export function canSeeAgencyPortfolio(identity: AssistantIdentity): boolean {
  if (!identity.verified) return false;
  if (identity.role !== "admin") return false;
  if (!identity.staffRole) return true; // legacy shared-code owner login
  return identity.staffRole === "agency_owner" || identity.staffRole === "office_manager";
}

/**
 * `(agency_id, tenant_id)` scoping guard for tenant reads.
 *
 * Every tenant-facing tool passes through this before it renders a figure. It
 * is deliberately redundant with the scoped workspace payload: if a payload
 * ever came back from the wrong workspace, or a tenant id resolved outside the
 * caller's agency, the answer is "no" rather than somebody else's ledger.
 */
export function tenantScopeMatches(input: {
  identityAgencyId: string;
  payloadAgencyId: string;
  identityTenantId: string;
  tenantId: string;
}): boolean {
  const agency = (input.identityAgencyId ?? "").trim();
  const payloadAgency = (input.payloadAgencyId ?? "").trim();
  const tenant = (input.tenantId ?? "").trim();
  const identityTenant = (input.identityTenantId ?? "").trim();
  if (!agency || !payloadAgency || agency !== payloadAgency) return false;
  if (!tenant || !identityTenant || tenant !== identityTenant) return false;
  return true;
}

/** Normalised phone helper re-exported so tools never reach into format.ts. */
export { toWhatsAppPhone };
