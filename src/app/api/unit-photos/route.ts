import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { fieldPhotoSchema, saveFieldPhotos } from "@/lib/field-photos";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { loadUnitInScope } from "@/lib/unit-route-guard";

export const dynamic = "force-dynamic";

/** Move-in and move-out photos from the field screen. */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied =
      requireRoles(actor, ["admin", "caretaker"], "add unit photos") ??
      (await requireWriteAccess(actor));
    if (denied) return denied;
    const parsed = fieldPhotoSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0].message }, { status: 400 });
    }
    const scope = await loadUnitInScope(actor, parsed.data.tenantId, "add photos for this unit");
    if ("response" in scope) return scope.response!;
    const actorRole = actor.role === "caretaker" ? "caretaker" : "admin";
    return saveFieldPhotos({
      data: parsed.data,
      tenant: scope.unit,
      plot: scope.plot,
      actor,
      actorRole,
      actorName: actor.actorName || (actorRole === "caretaker" ? "Caretaker" : "Agency Admin"),
    });
  });
}
