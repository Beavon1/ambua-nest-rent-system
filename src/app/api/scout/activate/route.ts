import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import { writeAuditLog } from "@/lib/audit";
import {
  consumeScoutActivation,
  isWellFormedScoutActivationToken,
  SCOUT_ACTIVATION_INVALID_MESSAGE,
  SCOUT_DESK_PHONE,
} from "@/lib/marketplace/scout-activation";

export const dynamic = "force-dynamic";

const schema = z.object({ token: z.string().trim().min(1).max(200) });

/**
 * POST /api/scout/activate — public, single-use. Consumes a one-time activation
 * link (24h) and records phone confirmation. It never signs the scout in; the
 * scout signs in with their password afterwards.
 *
 * Deliberately POST-only: link previews and mail scanners prefetch GET URLs,
 * which would otherwise burn the single-use token.
 */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const limit = checkRateLimit({ key: "scout-activate", limit: 20, windowMs: 10 * 60 * 1000, identity: ip });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success || !isWellFormedScoutActivationToken(parsed.data.token)) {
      return Response.json(
        { error: SCOUT_ACTIVATION_INVALID_MESSAGE, code: "ACTIVATION_LINK_INVALID", deskPhone: SCOUT_DESK_PHONE },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const activated = await consumeScoutActivation(parsed.data.token);
    if (!activated) {
      return Response.json(
        { error: SCOUT_ACTIVATION_INVALID_MESSAGE, code: "ACTIVATION_LINK_INVALID", deskPhone: SCOUT_DESK_PHONE },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    await writeAuditLog({
      agencyId: activated.agencyId,
      actorRole: "scout_only",
      actorName: "Scout",
      actorPortal: "scout",
      actorScope: `scout:${activated.agentId}`,
      action: "scout.activation.consumed",
      entityType: "marketplace_agent",
      entityId: activated.agentId,
      summary: "Scout phone confirmed via one-time activation link (link consumed)",
      after: { phoneVerified: true },
      ip,
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      { ok: true, redirect: "/scout/login?activated=1" },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
