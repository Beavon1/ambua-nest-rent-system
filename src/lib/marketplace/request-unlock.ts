/**
 * Hybrid phone-unlock rules for the Client Requests Board.
 *
 * Pure functions safe to import from API routes, UI, and tests.
 */

import { canonicalArea } from "@/lib/marketplace/constants";

export const MAX_ACTIVE_CLAIMS_PER_REQUEST = 2;
export const CLAIM_TTL_HOURS = 24;
export const DAILY_UNLOCK_CAP_PER_SCOUT = 15;

export interface MatchListingCandidate {
  scoutId: string;
  status: string;
  area: string;
  unitType: string;
  monthlyRentKes: number;
}

export interface MatchRequestTarget {
  area: string;
  unitType: string;
  budgetMaxKes: number;
}

/**
 * Checks whether a scout's live listing qualifies to unlock a tenant request's
 * phone number immediately without consuming a 24h scouting claim.
 *
 * Requires:
 * - listing belongs to `scoutId`
 * - listing status is `"live"`
 * - matching canonical Eldoret area
 * - matching unitType
 * - `monthlyRentKes <= budgetMaxKes * 1.1` (10% budget tolerance)
 */
export function isMatchingLiveUnit(
  listing: MatchListingCandidate,
  scoutId: string,
  request: MatchRequestTarget
): boolean {
  if (!listing || !scoutId || !request) return false;
  if (listing.scoutId !== scoutId) return false;
  if (listing.status !== "live") return false;
  if (listing.unitType !== request.unitType) return false;

  const listingArea = canonicalArea(listing.area);
  const requestArea = canonicalArea(request.area);
  if (!listingArea || !requestArea || listingArea !== requestArea) return false;

  if (request.budgetMaxKes <= 0) return false;
  return listing.monthlyRentKes <= request.budgetMaxKes * 1.1;
}

/** Computes the expiry timestamp for a new 24-hour scouting claim. */
export function computeClaimExpiry(from: Date = new Date()): Date {
  return new Date(from.getTime() + CLAIM_TTL_HOURS * 60 * 60 * 1000);
}

export interface ClaimEligibilityInput {
  activeClaimsCount: number;
  dailyUnlockCount: number;
  scoutHasActiveClaim?: boolean;
  suspendedUntil?: Date | string | null;
  now?: Date;
}

export interface ClaimEligibilityResult {
  allowed: boolean;
  reason?: string;
}

/** Evaluates whether a scout can place a 24h scouting claim on a request. */
export function canScoutClaimRequest(
  input: ClaimEligibilityInput
): ClaimEligibilityResult {
  const now = input.now ?? new Date();

  if (input.suspendedUntil) {
    const until =
      input.suspendedUntil instanceof Date
        ? input.suspendedUntil
        : new Date(input.suspendedUntil);
    if (!Number.isNaN(until.getTime()) && until.getTime() > now.getTime()) {
      return {
        allowed: false,
        reason: `Your lead unlocks are suspended until ${until.toISOString()}.`,
      };
    }
  }

  if (input.scoutHasActiveClaim) {
    return {
      allowed: true,
    };
  }

  if (input.activeClaimsCount >= MAX_ACTIVE_CLAIMS_PER_REQUEST) {
    return {
      allowed: false,
      reason: `This request already has ${MAX_ACTIVE_CLAIMS_PER_REQUEST}/${MAX_ACTIVE_CLAIMS_PER_REQUEST} active scouting claims.`,
    };
  }

  if (input.dailyUnlockCount >= DAILY_UNLOCK_CAP_PER_SCOUT) {
    return {
      allowed: false,
      reason: `Daily unlock cap of ${DAILY_UNLOCK_CAP_PER_SCOUT} requests reached. Try again tomorrow.`,
    };
  }

  return { allowed: true };
}
