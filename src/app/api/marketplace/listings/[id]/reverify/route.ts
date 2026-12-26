import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { propertyListings } from "@/db/schema";
import { forbiddenResponse, notFoundResponse, requireRoles, resolveActorContext } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/audit";
import { canManageListing } from "@/lib/marketplace/policy";
import { resolveMarketplaceActor } from "@/lib/marketplace/server";
import { computeFreshness } from "@/lib/marketplace/freshness";
import { isAllowedMutationOrigin, originDeniedResponse } from "@/lib/marketplace/security";

export const dynamic = "force-dynamic";

/**
 * POST /api/marketplace/listings/[id]/reverify — one-click scout
 * "Confirm still available": stamps `last_verified_at` (+ legacy
 * `last_confirmed_at`) so freshness badges reset to "Verified today".
 * Owner-or-platform-admin only, origin-checked and audit-logged.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin", "scout_only"], "re-verify a marketplace listing");
    if (denied) return denied;
    if (!isAllowedMutationOrigin(request)) return originDeniedResponse();

    const { id } = await context.params;
    const [listing] = await db.select().from(propertyListings).where(eq(propertyListings.id, id)).limit(1);
    if (!listing) return notFoundResponse("Listing not found");

    const resolved = await resolveMarketplaceActor(actor);
    if (!canManageListing(resolved, listing)) {
      return forbiddenResponse("Forbidden: you can only re-verify your own listings.");
    }

    const now = new Date();
    const [updated] = await db
      .update(propertyListings)
      .set({ lastVerifiedAt: now, lastConfirmedAt: now, updatedAt: now })
      .where(eq(propertyListings.id, id))
      .returning();

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "marketplace.listing.reverify",
      entityType: "property_listing",
      entityId: id,
      summary: `${listing.listingCode} re-verified (still available)`,
      before: { lastVerifiedAt: listing.lastVerifiedAt?.toISOString() ?? null, lastConfirmedAt: listing.lastConfirmedAt.toISOString() },
      after: { lastVerifiedAt: now.toISOString(), freshness: computeFreshness(now).label },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json({ listing: updated, freshness: computeFreshness(now) });
  });
}
