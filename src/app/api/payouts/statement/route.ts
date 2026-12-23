import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { plots } from "@/db/schema";
import { getCurrentPeriod } from "@/lib/format";
import { loadPayoutStatement, payoutStatementPdf, payoutSummaryText } from "@/lib/payout-statement";
import { pdfResponse } from "@/lib/pdf";
import { assertPlotScope, requireRoles, resolveActorContext } from "@/lib/rbac";
import { isFieldAgent } from "@/lib/staff";

export const dynamic = "force-dynamic";

/** GET ?plotId=&period=[&format=pdf] — office staff, or the plot's landlord. */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin", "landlord"], "view payout statements");
    if (denied) return denied;
    if (isFieldAgent(actor)) {
      return Response.json({ error: "Payout statements are for office staff." }, { status: 403 });
    }
    const query = request.nextUrl.searchParams;
    const period = query.get("period") ?? "";
    const [plot] = await db
      .select()
      .from(plots)
      .where(and(eq(plots.id, query.get("plotId") ?? ""), eq(plots.agencyId, actor.agencyId)))
      .limit(1);
    if (!plot) return Response.json({ error: "Plot not found" }, { status: 404 });
    const scopeDenied = assertPlotScope(actor, plot, "view payout statements");
    if (scopeDenied) return scopeDenied;
    const statement = await loadPayoutStatement({
      agencyId: actor.agencyId,
      plotId: plot.id,
      billingPeriod: /^\d{4}-(0[1-9]|1[0-2])$/.test(period) ? period : getCurrentPeriod(),
    });
    if (!statement) return Response.json({ error: "Plot not found" }, { status: 404 });
    if (query.get("format") === "pdf") {
      const { bytes, filename } = await payoutStatementPdf(statement);
      return pdfResponse(bytes, filename);
    }
    return Response.json(
      { statement, summaryText: payoutSummaryText(statement) },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
