import crypto from "crypto";
import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import { houseRequests, scoutLeadPenalties } from "@/db/schema";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/admin/house-requests/[id]/penalties (admin only)
 * Increment `strikeCount` or set `unlocksSuspendedUntil` for a scout.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id: requestId } = await context.params;
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "Invalid JSON body." },
      { status: 400, headers: NO_STORE }
    );
  }

  const { actor, denied } = await requireMarketplaceAdmin(request, body);
  if (denied) return denied;

  const scoutId =
    typeof body.scoutId === "string" ? body.scoutId.trim() : "";
  if (!scoutId) {
    return Response.json(
      { error: "scoutId is required." },
      { status: 400, headers: NO_STORE }
    );
  }

  // Verify the referenced house request exists if an id was provided.
  if (requestId) {
    const [reqRow] = await db
      .select({ id: houseRequests.id })
      .from(houseRequests)
      .where(eq(houseRequests.id, requestId))
      .limit(1);
    if (!reqRow) {
      return Response.json(
        { error: "House request not found." },
        { status: 404, headers: NO_STORE }
      );
    }
  }

  const incrementStrike = Boolean(body.incrementStrike);
  const reason =
    typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  const now = new Date();
  const suspendDays =
    typeof body.suspendDays === "number"
      ? Math.trunc(body.suspendDays)
      : 0;
  if (suspendDays !== 0 && (suspendDays < 1 || suspendDays > 365)) {
    return Response.json(
      { error: "suspendDays must be between 1 and 365." },
      { status: 400, headers: NO_STORE }
    );
  }
  const suspendedUntilRaw =
    typeof body.unlocksSuspendedUntil === "string"
      ? body.unlocksSuspendedUntil.trim()
      : "";
  let suspendedUntil: Date | null | undefined = undefined;
  if (suspendDays > 0) {
    suspendedUntil = new Date(
      now.getTime() + suspendDays * 24 * 60 * 60 * 1000
    );
  } else if (body.unlocksSuspendedUntil === null) {
    suspendedUntil = null;
  } else if (suspendedUntilRaw) {
    const parsed = new Date(suspendedUntilRaw);
    if (Number.isNaN(parsed.getTime())) {
      return Response.json(
        { error: "unlocksSuspendedUntil must be a valid ISO date string or null." },
        { status: 400, headers: NO_STORE }
      );
    }
    suspendedUntil = parsed;
  }
  const [existing] = await db
    .select()
    .from(scoutLeadPenalties)
    .where(eq(scoutLeadPenalties.scoutId, scoutId))
    .limit(1);

  if (!existing) {
    const [created] = await db
      .insert(scoutLeadPenalties)
      .values({
        id: `pen_${crypto.randomUUID()}`,
        scoutId,
        strikeCount: incrementStrike ? 1 : 0,
        unlocksSuspendedUntil: suspendedUntil ?? null,
        lastReason: reason,
        updatedBy: actor.actorName || actor.userId || "admin",
        updatedAt: now,
      })
      .returning();
    return Response.json({ penalty: created }, { status: 201, headers: NO_STORE });
  }

  const [updated] = await db
    .update(scoutLeadPenalties)
    .set({
      strikeCount: incrementStrike
        ? existing.strikeCount + 1
        : existing.strikeCount,
      ...(suspendedUntil !== undefined
        ? { unlocksSuspendedUntil: suspendedUntil }
        : {}),
      lastReason: reason || existing.lastReason,
      updatedBy: actor.actorName || actor.userId || "admin",
      updatedAt: now,
    })
    .where(eq(scoutLeadPenalties.scoutId, scoutId))
    .returning();

  return Response.json({ penalty: updated }, { headers: NO_STORE });
}
