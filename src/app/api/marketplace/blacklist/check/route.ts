import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { clientCheckForPhone } from "@/lib/marketplace/trust-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/marketplace/blacklist/check?phone=07XXXXXXXX — booking/dispatch
 * banner. Returns only the level and a short sentence (clear | warning |
 * blocked). Reasons, notes and reporter identities are never returned to
 * scouts, so the endpoint cannot be used to read the blacklist.
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin", "scout_only"], "check a client");
    if (denied) return denied;
    const limit = checkRateLimit({
      key: "client-check",
      limit: 60,
      windowMs: 60 * 1000,
      identity: `${actor.userId || actor.agencyId}:${clientIpFromRequest(request)}`,
    });
    if (!limit.ok) {
      return Response.json({ error: "Too many checks. Slow down.", code: "RATE_LIMITED" }, { status: 429, headers: { "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)) } });
    }
    const phone = (request.nextUrl.searchParams.get("phone") ?? "").trim();
    if (!phone) return Response.json({ error: "Provide a phone number.", code: "VALIDATION" }, { status: 422 });
    const result = await clientCheckForPhone(phone);
    if (result.phoneHash === null) {
      return Response.json({ error: "Enter a valid Kenyan phone number (07XX XXX XXX).", code: "PHONE_INVALID" }, { status: 422 });
    }
    return Response.json({ level: result.level, blocking: result.blocking, message: result.message }, { headers: { "Cache-Control": "no-store" } });
  });
}
