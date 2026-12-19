import { NextRequest } from "next/server";
import { getWorkspacePayload } from "@/lib/workspace-server";
import { withDatabaseReady } from "@/db/bootstrap";
import { requireActorScope, resolveActorContext } from "@/lib/rbac";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const rawPeriod = request.nextUrl.searchParams.get("period") ?? undefined;
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const payload = await getWorkspacePayload(rawPeriod, actor.agencyId, {
      role: actor.role,
      landlordName: actor.landlordName,
      caretakerName: actor.caretakerName,
      tenantId: actor.tenantId,
      actorName: actor.actorName,
      staffUserId: actor.userId,
      staffRole: actor.staffRole,
    });
    return Response.json(payload);
  } catch (error) {
    console.error("[GET /api/workspace] Error:", error);
    return Response.json(
      { error: "Unable to load workspace. Please try again." },
      { status: 500 }
    );
  }
}
