import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
import { withViewingBookingDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { agentPushSubscriptions, marketplaceAgents, type MarketplaceAgentRow } from "@/db/schema";
import { requireRoles, resolveActorContext, type ActorContext } from "@/lib/rbac";
import { PRIMARY_AGENT_ID } from "@/lib/marketplace/constants";
import { houseAlertVapidConfig } from "@/lib/marketplace/house-alert-delivery";
import { normalizeHouseAlertPushSubscription, pushEndpointHash } from "@/lib/marketplace/house-alert-security";
import { resolveMarketplaceActor } from "@/lib/marketplace/server";

export const dynamic = "force-dynamic";

/**
 * Scout/agent Web Push subscriptions for instant viewing-booking alerts.
 *
 * GET    → VAPID public key + how many active subscriptions this agent has.
 * POST   → register/refresh this browser's subscription for the agent.
 * DELETE → disable this browser's subscription (or all of the agent's).
 *
 * The platform admin (owner session without a bound staff user) subscribes
 * as the primary agent, which is exactly the fallback recipient used when a
 * listing's scout has no active subscription.
 */
async function resolvePushAgent(request: NextRequest, body?: Record<string, unknown> | null): Promise<{ actor: ActorContext; agent: MarketplaceAgentRow | null; denied: Response | null }> {
  const actor = await resolveActorContext(request, body);
  const denied = requireRoles(actor, ["admin", "scout_only"], "manage viewing alerts");
  if (denied) return { actor, agent: null, denied };
  const resolved = await resolveMarketplaceActor(actor);
  if (resolved.agent) return { actor, agent: resolved.agent, denied: null };
  if (resolved.isPlatformAdmin) {
    const [primary] = await db.select().from(marketplaceAgents).where(eq(marketplaceAgents.id, PRIMARY_AGENT_ID)).limit(1);
    if (primary) return { actor, agent: primary, denied: null };
  }
  return {
    actor,
    agent: null,
    denied: Response.json({ error: "No scout/agent profile is linked to this session.", code: "AGENT_NOT_FOUND" }, { status: 403, headers: { "Cache-Control": "no-store" } }),
  };
}

export async function GET(request: NextRequest) {
  return withViewingBookingDatabaseReady(async () => {
    const { agent, denied } = await resolvePushAgent(request);
    if (denied) return denied;
    const vapid = houseAlertVapidConfig();
    const rows = await db
      .select({ endpointHash: agentPushSubscriptions.endpointHash })
      .from(agentPushSubscriptions)
      .where(and(eq(agentPushSubscriptions.agentId, agent!.id), isNull(agentPushSubscriptions.disabledAt)));
    return Response.json(
      { configured: vapid.configured, vapidPublicKey: vapid.publicKey, subscriptions: rows.length },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

const postSchema = z.object({
  subscription: z.unknown(),
});

export async function POST(request: NextRequest) {
  return withViewingBookingDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const { agent, denied } = await resolvePushAgent(request, body && typeof body === "object" ? (body as Record<string, unknown>) : null);
    if (denied) return denied;
    const parsed = postSchema.safeParse(body);
    const subscription = parsed.success ? normalizeHouseAlertPushSubscription(parsed.data.subscription) : null;
    if (!subscription) {
      return Response.json({ error: "Invalid push subscription.", code: "PUSH_SUBSCRIPTION_INVALID" }, { status: 400 });
    }
    const endpointHash = pushEndpointHash(subscription.endpoint);
    const now = new Date();
    // One endpoint belongs to one agent; subscribing on a shared browser
    // explicitly transfers it (same rule as tenant house alerts).
    await db
      .insert(agentPushSubscriptions)
      .values({
        endpointHash,
        agentId: agent!.id,
        endpoint: subscription.endpoint,
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
        disabledAt: null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: agentPushSubscriptions.endpointHash,
        set: {
          agentId: agent!.id,
          endpoint: subscription.endpoint,
          p256dh: subscription.keys.p256dh,
          auth: subscription.keys.auth,
          disabledAt: null,
          updatedAt: now,
        },
      });
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  });
}

const deleteSchema = z.object({
  endpoint: z.string().trim().max(2048).optional(),
  all: z.boolean().optional().default(false),
});

export async function DELETE(request: NextRequest) {
  return withViewingBookingDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const { agent, denied } = await resolvePushAgent(request, body && typeof body === "object" ? (body as Record<string, unknown>) : null);
    if (denied) return denied;
    const parsed = deleteSchema.safeParse(body ?? {});
    const now = new Date();
    if (parsed.success && parsed.data.endpoint) {
      await db
        .update(agentPushSubscriptions)
        .set({ disabledAt: now, updatedAt: now })
        .where(and(
          eq(agentPushSubscriptions.endpointHash, pushEndpointHash(parsed.data.endpoint)),
          eq(agentPushSubscriptions.agentId, agent!.id)
        ));
    } else {
      await db
        .update(agentPushSubscriptions)
        .set({ disabledAt: now, updatedAt: now })
        .where(and(eq(agentPushSubscriptions.agentId, agent!.id), isNull(agentPushSubscriptions.disabledAt)));
    }
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  });
}
