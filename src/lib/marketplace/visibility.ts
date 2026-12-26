/**
 * Listing visibility scopes (growth spec §2).
 *
 *  - PUBLIC           — the public `/houses` feed (legacy behaviour, default).
 *  - VERIFIED_SCOUTS  — shared with every authenticated, verified scout;
 *                       never on the public feed, contacts always redacted.
 *  - PRIVATE           — owner + platform admin only.
 */
export const VISIBILITY_SCOPES = ["VERIFIED_SCOUTS", "PUBLIC", "PRIVATE"] as const;
export type VisibilityScope = (typeof VISIBILITY_SCOPES)[number];

export const VISIBILITY_SCOPE_LABELS: Record<VisibilityScope, string> = {
  PUBLIC: "Public feed",
  VERIFIED_SCOUTS: "Visible to all verified scouts",
  PRIVATE: "Private",
};

export function isVisibilityScope(value: unknown): value is VisibilityScope {
  return typeof value === "string" && (VISIBILITY_SCOPES as readonly string[]).includes(value.trim().toUpperCase());
}

/** Normalises a stored/requested scope; anything unknown falls back to PUBLIC. */
export function normalizeVisibilityScope(value: string | null | undefined): VisibilityScope {
  const upper = (value ?? "").trim().toUpperCase();
  return isVisibilityScope(upper) ? upper : "PUBLIC";
}

export interface VisibilityViewer {
  /** The viewer owns the listing. */
  isOwner: boolean;
  /** Platform-owner admin session (Ambua Nest Realty). */
  isPlatformAdmin: boolean;
  /** Authenticated scout whose profile is `verified`. */
  isVerifiedScout: boolean;
}

/**
 * Server-side scope check. Client-side visibility flags are never trusted —
 * list, detail, media and pitch endpoints all re-check through this rule.
 */
export function canViewListingScope(scope: string | null | undefined, viewer: VisibilityViewer): boolean {
  switch (normalizeVisibilityScope(scope)) {
    case "PUBLIC":
      return true;
    case "VERIFIED_SCOUTS":
      return viewer.isOwner || viewer.isPlatformAdmin || viewer.isVerifiedScout;
    case "PRIVATE":
      return viewer.isOwner || viewer.isPlatformAdmin;
  }
}
