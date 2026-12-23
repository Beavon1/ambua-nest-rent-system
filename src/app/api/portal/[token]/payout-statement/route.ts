import { withDatabaseReady } from "@/db/bootstrap";
import { getCurrentPeriod } from "@/lib/format";
import { loadPayoutStatement, payoutStatementPdf, payoutSummaryText } from "@/lib/payout-statement";
import { pdfResponse } from "@/lib/pdf";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** Read-only payout statement for a landlord link, limited to its own plots. */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;
    const { link, role, plotIds } = resolved.value;
    if (role !== "landlord") {
      return Response.json(
        { error: "Payout statements are only on landlord links." },
        { status: 403, headers: NO_STORE }
      );
    }
    const query = new URL(request.url).searchParams;
    const plotId = query.get("plotId") ?? "";
    const period = query.get("period") ?? "";
    const statement = plotIds.includes(plotId)
      ? await loadPayoutStatement({
          agencyId: link.agencyId,
          plotId,
          billingPeriod: /^\d{4}-(0[1-9]|1[0-2])$/.test(period) ? period : getCurrentPeriod(),
        })
      : null;
    if (!statement) return Response.json({ error: "Plot not found" }, { status: 404, headers: NO_STORE });
    if (query.get("format") === "pdf") {
      const { bytes, filename } = await payoutStatementPdf(statement);
      return pdfResponse(bytes, filename);
    }
    return Response.json(
      { statement, summaryText: payoutSummaryText(statement) },
      { headers: NO_STORE }
    );
  });
}
