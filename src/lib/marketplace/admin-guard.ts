import type { NextRequest } from "next/server";
import { resolveActorContext, type ActorContext } from "@/lib/rbac";
import { isPlatformOwnerActor } from "./server";

/** 401/403 unless the request comes from Ambua Nest Realty's platform-owner admin session. */
export async function requireMarketplaceAdmin(
  request: NextRequest,
  body?: Record<string, unknown> | null
): Promise<{ actor: ActorContext; denied: Response | null }> {
  const actor = await resolveActorContext(request, body);
  if (!actor.authenticated) {
    return { actor, denied: Response.json({ error: "Authentication required.", code: "UNAUTHENTICATED" }, { status: 401, headers: { "Cache-Control": "no-store" } }) };
  }
  if (!(await isPlatformOwnerActor(actor))) {
    return { actor, denied: Response.json({ error: "Forbidden: marketplace moderation is reserved for Ambua Nest Realty.", code: "FORBIDDEN" }, { status: 403, headers: { "Cache-Control": "no-store" } }) };
  }
  return { actor, denied: null };
}
