/**
 * Marketplace authorization policy (pure, fail-closed).
 *
 *  - Only a `verified` agent may publish a listing live. Unverified agents can
 *    still draft; their submissions stay `pending` until Beavon approves them.
 *  - An agent may edit / mark-taken ONLY their own listings.
 *  - The platform owner (Ambua Nest Realty admin console) moderates everything.
 */
import type { UnitType, VerificationStatus } from "./constants";
import { isUnitType } from "./constants";

export interface AgentLike {
  id: string;
  verificationStatus: VerificationStatus | string;
}

export interface ListingOwnerLike {
  agentId: string;
}

export interface MarketplaceActor {
  /** The actor's own `marketplace_agents.id` ("" when they have no profile). */
  agentId: string;
  /** TRUE only for the platform owner's admin session. */
  isPlatformAdmin: boolean;
}

export type PublishDecision =
  | { allowed: true; moderationStatus: "live" }
  | { allowed: false; moderationStatus: "pending"; reason: string };

/** Decides whether a new/updated listing goes live immediately or waits in the queue. */
export function decidePublish(agent: AgentLike | null | undefined): PublishDecision {
  if (!agent) {
    return {
      allowed: false,
      moderationStatus: "pending",
      reason: "Register an agent profile before publishing listings.",
    };
  }
  if (agent.verificationStatus === "verified") {
    return { allowed: true, moderationStatus: "live" };
  }
  if (agent.verificationStatus === "suspended") {
    return {
      allowed: false,
      moderationStatus: "pending",
      reason: "This agent profile is suspended. Contact Ambua Nest Realty to restore access.",
    };
  }
  return {
    allowed: false,
    moderationStatus: "pending",
    reason: "Your agent profile is awaiting verification. The listing is saved as pending and goes live once Ambua Nest Realty approves you.",
  };
}

/**
 * Publish decision after the server-side anti-scam gate. A clean audit never
 * overrides verification: pending/flagged/suspended profiles remain held (or
 * blocked for suspension). Hard audit blocks always win over trusted bypass.
 */
export function decideAuditedPublish(
  agent: AgentLike | null | undefined,
  auditStatus: "clean" | "flagged_review" | "blocked" | string,
  auditReason = ""
): PublishDecision {
  if (!agent) {
    return { allowed: false, moderationStatus: "pending", reason: "Register a scout profile before publishing listings." };
  }
  if (agent.verificationStatus === "suspended" || auditStatus === "blocked") {
    return {
      allowed: false,
      moderationStatus: "pending",
      reason: auditStatus === "blocked" ? auditReason || "This listing was blocked by the Anti-Scam Audit Gate." : "This agent profile is suspended. Contact Ambua Nest Realty to restore access.",
    };
  }
  if (agent.verificationStatus !== "verified") {
    return {
      allowed: false,
      moderationStatus: "pending",
      reason: agent.verificationStatus === "flagged"
        ? "This scout profile is flagged for review. The listing is held in AdminQueue."
        : "Your scout profile is awaiting verification. The listing is saved as pending.",
    };
  }
  if (auditStatus === "flagged_review") {
    return {
      allowed: false,
      moderationStatus: "pending",
      reason: auditReason || "The Anti-Scam Audit Gate held this listing for AdminQueue review.",
    };
  }
  return { allowed: true, moderationStatus: "live" };
}

/** Owner-or-admin check for edit / mark-taken / archive. */
export function canManageListing(actor: MarketplaceActor, listing: ListingOwnerLike): boolean {
  if (actor.isPlatformAdmin) return true;
  if (!actor.agentId) return false;
  return actor.agentId === listing.agentId;
}

/** Moderation (approve / reject / verify / suspend) is admin-only. */
export function canModerate(actor: MarketplaceActor): boolean {
  return actor.isPlatformAdmin;
}

/**
 * Rejects single-room listings explicitly, with a helpful message, before the
 * CHECK constraint ever sees them.
 */
export function validateUnitType(raw: unknown): { ok: true; unitType: UnitType } | { ok: false; error: string } {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (/single|singleroom|single_room|single-room|room\b/.test(value) && !isUnitType(value)) {
    return {
      ok: false,
      error: "Single-room listings are not accepted on this marketplace. Allowed: bedsitter, 1br, 2br, 3br_plus, commercial_shop.",
    };
  }
  if (!isUnitType(value)) {
    return { ok: false, error: "unit_type must be one of bedsitter, 1br, 2br, 3br_plus, commercial_shop." };
  }
  return { ok: true, unitType: value };
}
