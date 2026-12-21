import { withDatabaseReady } from "@/db/bootstrap";
import {
  buildPortalPayload,
  resolvePortalLinkWithRateLimit,
  touchPortalLink,
} from "@/lib/portal-link-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/portal/[token] — the caretaker/landlord/tenant portal payload.
 *
 * The token *is* the credential: it is unguessable (32 random bytes), scoped to
 * fixed plots (or a single active tenancy), rate-limited against brute force,
 * and revocable.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;

    const payload = await buildPortalPayload(resolved.value);
    await touchPortalLink(resolved.value.link.id);

    return Response.json(payload, {
      headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    });
  });
}
