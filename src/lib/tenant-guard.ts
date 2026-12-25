/**
 * Multi-tenant isolation + subscription/trial enforcement.
 *
 * Two rules, applied together everywhere:
 *
 *  1. ISOLATION — a request may only touch rows whose `agency_id` is the
 *     session's agency. `requireAgencyScope()` is the guard; every query passes
 *     `actor.agencyId` into a `WHERE agency_id = $1` predicate.
 *
 *  2. SUBSCRIPTION — a workspace on a trial stops being able to *change*
 *     anything once the trial ends. Reads and exports keep working (a customer
 *     must never be locked out of their own data), but every write returns
 *     HTTP 402 with `code: "TRIAL_EXPIRED"` until the platform owner activates
 *     a plan. A suspended workspace is blocked for reads and writes alike.
 *
 * The trial transition is persisted (status becomes `expired`) the first time an
 * expired workspace is seen, so the dashboard, the super-admin table and the
 * audit trail all agree instead of each recomputing "is it over?".
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import type { ActorContext } from "./rbac";
import { parseAgencyDate } from "./agency-auth";

export const PLATFORM_CONTACT_PHONE = "+254 722 712 935";
export const PLATFORM_CONTACT_NAME = "Beavon Atambo — Ambua Nest Realty";

export type SubscriptionState =
  | "trialing"
  | "active"
  | "expired"
  | "suspended";

export interface AgencySubscription {
  agencyId: string;
  agencyName: string;
  slug: string;
  planTier: string;
  subscriptionStatus: SubscriptionState;
  isPlatformOwner: boolean;
  maxUnitsLimit: number;
  trialEndsAt: Date | null;
  subscriptionEndsAt: Date | null;
  whatsappMode: string;
}

export interface SubscriptionEvaluation {
  state: SubscriptionState;
  /** Days left in the trial (0 once expired); null when not trialing. */
  trialDaysRemaining: number | null;
  /** True when writes/sends are permitted. */
  writeAllowed: boolean;
  /** True when reads/exports are permitted (everything except suspended). */
  readAllowed: boolean;
  /** ISO timestamp the workspace stops being usable, when known. */
  expiresAt: string;
  /** Operator-facing explanation, safe to show in the banner/modal. */
  message: string;
}

export const TRIAL_EXPIRED_CODE = "TRIAL_EXPIRED";
export const SUBSCRIPTION_SUSPENDED_CODE = "SUBSCRIPTION_SUSPENDED";

export const TRIAL_EXPIRED_MESSAGE =
  `Your 30-day free trial has ended. Contact Ambua Nest Realty (${PLATFORM_CONTACT_PHONE}) to activate your plan.`;
export const SUSPENDED_MESSAGE =
  `This workspace is suspended. Contact Ambua Nest Realty (${PLATFORM_CONTACT_PHONE}) to restore access.`;

const DAY_MS = 24 * 60 * 60 * 1000;

function normalizeState(raw: string): SubscriptionState {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "trialing" || value === "trial" || value === "trial_started") {
    return "trialing";
  }
  if (value === "expired") return "expired";
  if (value === "suspended") return "suspended";
  return "active";
}

/**
 * Pure subscription decision — used by the API guard, the banner and the tests,
 * so "what the customer sees" and "what the server allows" cannot diverge.
 */
export function evaluateSubscription(
  subscription: Pick<
    AgencySubscription,
    | "subscriptionStatus"
    | "trialEndsAt"
    | "subscriptionEndsAt"
    | "isPlatformOwner"
  >,
  now: Date = new Date()
): SubscriptionEvaluation {
  if (subscription.isPlatformOwner) {
    return {
      state: "active",
      trialDaysRemaining: null,
      writeAllowed: true,
      readAllowed: true,
      expiresAt: "",
      message: "Platform owner workspace — unlimited access.",
    };
  }

  const state = normalizeState(subscription.subscriptionStatus);

  if (state === "suspended") {
    return {
      state,
      trialDaysRemaining: null,
      writeAllowed: false,
      readAllowed: false,
      expiresAt: "",
      message: SUSPENDED_MESSAGE,
    };
  }

  if (state === "trialing") {
    const endsAt = subscription.trialEndsAt;
    if (!endsAt) {
      // A trial with no end date is a data error; treat it as open so the
      // customer is never blocked by our own missing timestamp.
      return {
        state,
        trialDaysRemaining: null,
        writeAllowed: true,
        readAllowed: true,
        expiresAt: "",
        message: "Trial active.",
      };
    }
    const remainingMs = endsAt.getTime() - now.getTime();
    if (remainingMs <= 0) {
      return {
        state: "expired",
        trialDaysRemaining: 0,
        writeAllowed: false,
        readAllowed: true,
        expiresAt: endsAt.toISOString(),
        message: TRIAL_EXPIRED_MESSAGE,
      };
    }
    return {
      state,
      trialDaysRemaining: Math.max(1, Math.ceil(remainingMs / DAY_MS)),
      writeAllowed: true,
      readAllowed: true,
      expiresAt: endsAt.toISOString(),
      message: `${Math.max(1, Math.ceil(remainingMs / DAY_MS))} day(s) left in your free trial.`,
    };
  }

  if (state === "expired") {
    return {
      state,
      trialDaysRemaining: 0,
      writeAllowed: false,
      readAllowed: true,
      expiresAt: subscription.trialEndsAt?.toISOString() ?? "",
      message: TRIAL_EXPIRED_MESSAGE,
    };
  }

  // Active paid plan — honour subscription_ends_at when one is set.
  if (subscription.subscriptionEndsAt) {
    const remainingMs = subscription.subscriptionEndsAt.getTime() - now.getTime();
    if (remainingMs <= 0) {
      return {
        state: "expired",
        trialDaysRemaining: null,
        writeAllowed: false,
        readAllowed: true,
        expiresAt: subscription.subscriptionEndsAt.toISOString(),
        message: `Your plan expired on ${subscription.subscriptionEndsAt.toISOString().slice(0, 10)}. Contact Ambua Nest Realty (${PLATFORM_CONTACT_PHONE}) to renew.`,
      };
    }
  }

  return {
    state: "active",
    trialDaysRemaining: null,
    writeAllowed: true,
    readAllowed: true,
    expiresAt: subscription.subscriptionEndsAt?.toISOString() ?? "",
    message: "Active subscription.",
  };
}

/**
 * Loads the workspace subscription row and persists the trial→expired
 * transition when it has lapsed. Returns null when the agency does not exist
 * (callers fail closed).
 */
export async function loadAgencySubscription(
  agencyId: string,
  now: Date = new Date()
): Promise<{ subscription: AgencySubscription; evaluation: SubscriptionEvaluation } | null> {
  if (!agencyId) return null;

  const [row] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);
  if (!row) return null;

  const subscription: AgencySubscription = {
    agencyId: row.id,
    agencyName: row.name,
    slug: row.slug,
    planTier: row.planTier,
    subscriptionStatus: normalizeState(row.subscriptionStatus),
    isPlatformOwner: Boolean(row.isPlatformOwner),
    maxUnitsLimit: Number(row.maxUnitsLimit) || 100,
    trialEndsAt: parseAgencyDate(row.trialEndsAt),
    subscriptionEndsAt: row.subscriptionEndsAt ?? null,
    whatsappMode: row.whatsappMode,
  };

  const evaluation = evaluateSubscription(subscription, now);

  // Persist the lapse once, so every surface reports the same status.
  if (
    evaluation.state === "expired" &&
    subscription.subscriptionStatus === "trialing"
  ) {
    await db
      .update(agencies)
      .set({
        subscriptionStatus: "expired",
        updatedAt: new Date(),
      })
      .where(eq(agencies.id, agencyId))
      .catch(() => undefined);
    subscription.subscriptionStatus = "expired";
  }

  return { subscription, evaluation };
}

function subscriptionError(
  status: number,
  code: string,
  message: string
): Response {
  return Response.json(
    { error: message, code, message, contact: PLATFORM_CONTACT_PHONE },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * Guard for every mutating handler. Returns 401/403 for identity problems and
 * 402 (Payment Required) when the workspace cannot write any more.
 *
 * Usage:
 *   const denied = requireRoles(actor, [...], "...");
 *   if (denied) return denied;
 *   const sub = await requireWriteAccess(actor);
 *   if (sub) return sub;
 */
export async function requireWriteAccess(
  actor: ActorContext
): Promise<Response | null> {
  if (!actor.authenticated) {
    return Response.json(
      { error: "Authentication required.", code: "UNAUTHENTICATED" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (actor.role === "scout_only") {
    return Response.json(
      { error: "Forbidden: scout_only accounts cannot access landlord, lease, rent-ledger or reconciliation routes.", code: "SCOUT_SCOPE_DENIED" },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (!actor.agencyId) {
    return Response.json(
      { error: "Forbidden: session is not bound to a workspace.", code: "NO_WORKSPACE" },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  const loaded = await loadAgencySubscription(actor.agencyId);
  if (!loaded) {
    return Response.json(
      { error: "Forbidden: workspace not found.", code: "NO_WORKSPACE" },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (loaded.evaluation.writeAllowed) return null;

  if (loaded.evaluation.state === "suspended") {
    return subscriptionError(403, SUBSCRIPTION_SUSPENDED_CODE, SUSPENDED_MESSAGE);
  }
  return subscriptionError(402, TRIAL_EXPIRED_CODE, TRIAL_EXPIRED_MESSAGE);
}

/** Guard for reads when a suspended workspace must be blocked entirely. */
export async function requireReadAccess(
  actor: ActorContext
): Promise<Response | null> {
  if (!actor.authenticated) {
    return Response.json(
      { error: "Authentication required.", code: "UNAUTHENTICATED" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (actor.role === "scout_only") {
    return Response.json(
      { error: "Forbidden: scout_only accounts cannot access landlord, lease, rent-ledger or reconciliation routes.", code: "SCOUT_SCOPE_DENIED" },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }
  const loaded = await loadAgencySubscription(actor.agencyId);
  if (!loaded) return null;
  if (loaded.evaluation.readAllowed) return null;
  return subscriptionError(403, SUBSCRIPTION_SUSPENDED_CODE, SUSPENDED_MESSAGE);
}

/** Platform owner (Ambua Nest Realty) only — `/api/super-admin/**`. */
export async function requirePlatformOwner(
  actor: ActorContext
): Promise<Response | null> {
  if (!actor.authenticated) {
    return Response.json(
      { error: "Authentication required.", code: "UNAUTHENTICATED" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (actor.role !== "admin") {
    return Response.json(
      { error: "Forbidden: platform owner only.", code: "FORBIDDEN" },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  /**
   * Staff logins (`agency_users`) never reach the platform console — not even
   * a field agent whose agency happens to be the platform owner's own account.
   */
  if (actor.userId || (actor.staffRole && actor.staffRole !== "agency_owner")) {
    return Response.json(
      {
        error: "Forbidden: platform owner only.",
        code: "PLATFORM_SCOPE",
      },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  const [row] = await db
    .select({ isPlatformOwner: agencies.isPlatformOwner })
    .from(agencies)
    .where(eq(agencies.id, actor.agencyId))
    .limit(1);

  if (!row?.isPlatformOwner) {
    return Response.json(
      { error: "Forbidden: platform owner only.", code: "FORBIDDEN" },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }
  return null;
}

/** Snapshot for the UI banner (session-scoped, never leaks other workspaces). */
export interface SubscriptionSnapshot {
  agencyId: string;
  agencyName: string;
  planTier: string;
  state: SubscriptionState;
  trialDaysRemaining: number | null;
  writeAllowed: boolean;
  readAllowed: boolean;
  expiresAt: string;
  message: string;
  isPlatformOwner: boolean;
  maxUnitsLimit: number;
  contactPhone: string;
  whatsappMode: string;
}

export function toSnapshot(
  subscription: AgencySubscription,
  evaluation: SubscriptionEvaluation
): SubscriptionSnapshot {
  return {
    agencyId: subscription.agencyId,
    agencyName: subscription.agencyName,
    planTier: subscription.planTier,
    state: evaluation.state,
    trialDaysRemaining: evaluation.trialDaysRemaining,
    writeAllowed: evaluation.writeAllowed,
    readAllowed: evaluation.readAllowed,
    expiresAt: evaluation.expiresAt,
    message: evaluation.message,
    isPlatformOwner: subscription.isPlatformOwner,
    maxUnitsLimit: subscription.maxUnitsLimit,
    contactPhone: PLATFORM_CONTACT_PHONE,
    whatsappMode: subscription.whatsappMode,
  };
}

export async function getSubscriptionSnapshot(
  agencyId: string
): Promise<SubscriptionSnapshot | null> {
  const loaded = await loadAgencySubscription(agencyId);
  if (!loaded) return null;
  return toSnapshot(loaded.subscription, loaded.evaluation);
}
