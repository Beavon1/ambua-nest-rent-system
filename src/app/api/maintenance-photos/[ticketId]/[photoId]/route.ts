import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { withVendorDispatchDatabaseReady } from "@/db/bootstrap";
import { maintenanceRequests } from "@/db/schema";
import { checkRateLimit } from "@/lib/rate-limit";
import { verifyRepairPhotoSignature } from "@/lib/repair-photo-links";
import { decodeMeta, hasValidImageHeader } from "@/lib/submission-meta";

export const dynamic = "force-dynamic";

const idSchema = z.string().trim().min(1).max(120);

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * GET /api/maintenance-photos/[ticketId]/[photoId]?exp=&sig=
 *
 * Serves ONE repair photo to a holder of a signed capability link (landlord
 * WhatsApp, agent push, service-provider WhatsApp). The signature is checked
 * before the ticket is even read, so an unsigned or tampered URL cannot be used
 * to probe for ticket or photo existence.
 *
 * The equivalent session-scoped route (the portal token endpoint) stays
 * unchanged and remains the way the portals render photos.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ ticketId: string; photoId: string }> }
) {
  return withVendorDispatchDatabaseReady(async () => {
    const { ticketId, photoId } = await params;
    const cleanTicket = idSchema.safeParse(ticketId);
    const cleanPhoto = idSchema.safeParse(photoId);
    if (!cleanTicket.success || !cleanPhoto.success) {
      return Response.json({ error: "Photo not found.", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }

    const limited = checkRateLimit({
      key: "maintenance-photo",
      identity: `${request.headers.get("x-forwarded-for") ?? ""}:${cleanTicket.data}`,
      limit: 120,
      windowMs: 60_000,
    });
    if (!limited.ok) {
      return Response.json(
        { error: "Too many requests. Try again shortly.", code: "RATE_LIMITED" },
        { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.ceil(limited.retryAfterMs / 1000)) } }
      );
    }

    const query = new URL(request.url).searchParams;
    const signatureOk = verifyRepairPhotoSignature({
      ticketId: cleanTicket.data,
      photoId: cleanPhoto.data,
      exp: query.get("exp"),
      sig: query.get("sig"),
    });
    if (!signatureOk) {
      return Response.json({ error: "Photo not found.", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }

    const [ticket] = await db
      .select({ description: maintenanceRequests.description })
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.id, cleanTicket.data))
      .limit(1);
    if (!ticket) {
      return Response.json({ error: "Photo not found.", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }

    const { meta } = decodeMeta(ticket.description);
    const photo = (meta?.photos ?? []).find((entry) => entry.id === cleanPhoto.data);
    if (!photo || !hasValidImageHeader(photo.dataUrl)) {
      return Response.json({ error: "Photo not found.", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }

    const match = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(photo.dataUrl);
    if (!match) {
      return Response.json({ error: "Photo not found.", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }
    const bytes = Buffer.from(match[2], "base64");

    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": match[1],
        "Content-Length": String(bytes.length),
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  });
}
