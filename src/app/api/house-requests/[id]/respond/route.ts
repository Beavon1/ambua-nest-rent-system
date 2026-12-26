import crypto from "crypto";
import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import { houseRequestResponses, houseRequests } from "@/db/schema";
import { isListingCode, PRIMARY_AGENT_ID } from "@/lib/marketplace/constants";
import { isPlatformOwnerActor, resolveMarketplaceActor } from "@/lib/marketplace/server";
import { resolveActorContext } from "@/lib/rbac";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/house-requests/[id]/respond (verified scouts + admin)
 * Stores scout `pitchNote` and optional `ANR-ELD-` `listingCode` in
 * `house_request_responses`.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id: requestId } = await context.params;
  if (!requestId) {
    return Response.json(
      { error: "Missing request id." },
      { status: 400, headers: NO_STORE }
    );
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "Invalid JSON body." },
      { status: 400, headers: NO_STORE }
    );
  }

  const actor = await resolveActorContext(request, body);
  if (!actor.authenticated) {
    return Response.json(
      { error: "Authentication required.", code: "UNAUTHENTICATED" },
      { status: 401, headers: NO_STORE }
    );
  }

  const isAdmin = await isPlatformOwnerActor(actor);
  const resolved = await resolveMarketplaceActor(actor);
  const agent = resolved.agent;
  const isVerifiedScout =
    agent != null && agent.verificationStatus === "verified";

  if (!isAdmin && !isVerifiedScout) {
    return Response.json(
      {
        error: "Forbidden: only verified scouts and admins can respond to requests.",
        code: "FORBIDDEN",
      },
      { status: 403, headers: NO_STORE }
    );
  }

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

  const pitchNote =
    typeof body.pitchNote === "string" ? body.pitchNote.trim().slice(0, 600) : "";
  if (!pitchNote) {
    return Response.json(
      { error: "Please include a short pitch note." },
      { status: 400, headers: NO_STORE }
    );
  }

  const rawListingCode =
    typeof body.listingCode === "string" ? body.listingCode.trim().toUpperCase() : "";
  if (rawListingCode && !isListingCode(rawListingCode)) {
    return Response.json(
      { error: "Listing code must follow the ANR-ELD-XXX format." },
      { status: 400, headers: NO_STORE }
    );
  }

  const scoutId = agent?.id ?? PRIMARY_AGENT_ID;
  const [created] = await db
    .insert(houseRequestResponses)
    .values({
      id: `rsp_${crypto.randomUUID()}`,
      requestId,
      scoutId,
      pitchNote,
      listingCode: rawListingCode,
    })
    .returning();

  return Response.json({ response: created }, { status: 201, headers: NO_STORE });
}
