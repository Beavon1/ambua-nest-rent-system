import { NextRequest } from "next/server";
import { getWorkspacePayload } from "@/lib/workspace-server";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext } from "@/lib/rbac";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const rawPeriod = request.nextUrl.searchParams.get("period") ?? undefined;
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const payload = await getWorkspacePayload(rawPeriod, actor.agencyId, {
      role: actor.role,
      landlordName: actor.landlordName,
      caretakerName: actor.caretakerName,
      tenantId: actor.tenantId,
    });
    return Response.json(payload);
  } catch (error) {
    console.error("[GET /api/workspace] Error:", error);
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to load workspace",
      },
      { status: 500 }
    );
  }
}
