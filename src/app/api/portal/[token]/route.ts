import { withDatabaseReady } from "@/db/bootstrap";
import {
  buildPortalPayload,
  resolvePortalLink,
  touchPortalLink,
} from "@/lib/portal-link-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/portal/[token] — the caretaker/landlord portal payload.
 *
 * The token *is* the credential: it is unguessable (32 random bytes), scoped to
 * fixed plots and revocable. No session cookie is involved, so the same URL can
 * be opened from any phone. Reads are never blocked by a trial state — a lapsed
 * workspace's caretaker must still be able to work the plot.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLink(token);
    if (!resolved.ok) {
      return Response.json(
        { error: resolved.error, code: resolved.code },
        { status: resolved.status, headers: { "Cache-Control": "no-store" } }
      );
    }

    const payload = await buildPortalPayload(resolved.value);
    await touchPortalLink(resolved.value.link.id);

    return Response.json(payload, {
      headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    });
  });
}
