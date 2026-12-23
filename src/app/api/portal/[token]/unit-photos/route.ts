import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { plots, tenants } from "@/db/schema";
import { fieldPhotoSchema, saveFieldPhotos } from "@/lib/field-photos";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

/** Move-in and move-out photos from a caretaker link. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const resolved = await resolvePortalLinkWithRateLimit(request, (await params).token);
    if (!resolved.ok) return resolved.response;
    const { link, role, plotIds } = resolved.value;
    if (role !== "caretaker") {
      return Response.json(
        { error: "Only caretaker links can add unit photos." },
        { status: 403, headers: NO_STORE }
      );
    }
    const parsed = fieldPhotoSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0].message },
        { status: 400, headers: NO_STORE }
      );
    }
    const [row] = await db
      .select({ tenant: tenants, plot: plots })
      .from(tenants)
      .innerJoin(plots, eq(plots.id, tenants.plotId))
      .where(and(eq(tenants.id, parsed.data.tenantId), eq(tenants.agencyId, link.agencyId)))
      .limit(1);
    if (!row || !plotIds.includes(row.plot.id)) {
      return Response.json(
        { error: "That unit was not found on your plots." },
        { status: 404, headers: NO_STORE }
      );
    }
    return saveFieldPhotos({
      data: parsed.data,
      ...row,
      actor: null,
      actorRole: "caretaker",
      actorName: link.recipientName || row.plot.caretakerName || "Caretaker",
    });
  });
}
