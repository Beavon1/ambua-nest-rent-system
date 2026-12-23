import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { loadSettlement, settlementPdf } from "@/lib/move-out";
import { pdfResponse } from "@/lib/pdf";
import { assertPlotScope, requireRoles, resolveActorContext } from "@/lib/rbac";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "download this settlement");
    if (denied) return denied;
    const context = await loadSettlement(actor.agencyId, (await params).id);
    if (!context) return Response.json({ error: "Move-out not found" }, { status: 404 });
    const scopeDenied = assertPlotScope(actor, context.plot, "download this settlement");
    if (scopeDenied) return scopeDenied;
    const { bytes, filename } = await settlementPdf(context);
    return pdfResponse(bytes, filename);
  });
}
