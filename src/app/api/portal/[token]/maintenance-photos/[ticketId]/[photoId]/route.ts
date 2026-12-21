import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { maintenanceRequests } from "@/db/schema";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import { decodeMeta, hasValidImageHeader } from "@/lib/submission-meta";

export const dynamic = "force-dynamic";

const idSchema = z.string().trim().min(1).max(120);

/**
 * GET /api/portal/[token]/maintenance-photos/[ticketId]/[photoId]
 *
 * Serves ONE compressed maintenance photo to whoever holds a portal token
 * that is actually scoped to the ticket:
 *   • tenant    → only tickets where they are the tenancy (derived from token)
 *   • caretaker → only their own plot's tickets
 *   • landlord  → only tickets on their linked plots
 *
 * Photos are never in a public directory and never embedded in payloads —
 * the token in the path is the credential, re-validated (and rate-limited)
 * on every request. Out-of-scope ids return 404, not 403, so ticket/photo
 * existence is not leaked across scopes.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string; ticketId: string; photoId: string }> }
) {
  return withDatabaseReady(async () => {
    const { token, ticketId, photoId } = await params;
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;

    const ticketIdParsed = idSchema.safeParse(ticketId);
    const photoIdParsed = idSchema.safeParse(photoId);
    if (!ticketIdParsed.success || !photoIdParsed.success) {
      return Response.json(
        { error: "Photo not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { link, role, plotIds, tenantId: boundTenantId } = resolved.value;

    const [ticket] = await db
      .select()
      .from(maintenanceRequests)
      .where(
        and(
          eq(maintenanceRequests.id, ticketIdParsed.data),
          eq(maintenanceRequests.agencyId, link.agencyId)
        )
      )
      .limit(1);
    if (!ticket) {
      return Response.json(
        { error: "Photo not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const inScope =
      role === "tenant"
        ? ticket.tenantId === boundTenantId
        : role === "caretaker"
          ? ticket.plotId === link.plotId
          : plotIds.includes(ticket.plotId);
    if (!inScope) {
      return Response.json(
        { error: "Photo not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { meta } = decodeMeta(ticket.description);
    const photo = (meta?.photos ?? []).find((entry) => entry.id === photoIdParsed.data);
    if (!photo || !hasValidImageHeader(photo.dataUrl)) {
      return Response.json(
        { error: "Photo not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const match = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(photo.dataUrl);
    if (!match) {
      return Response.json(
        { error: "Photo not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    const bytes = Buffer.from(match[2], "base64");

    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": match[1],
        "Content-Length": String(bytes.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  });
}
