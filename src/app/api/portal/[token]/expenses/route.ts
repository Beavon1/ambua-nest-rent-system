import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { plotExpenses } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { imageDataUrlResponse } from "@/lib/data-url";
import { formatKES } from "@/lib/format";
import { createPlotExpense, expenseInputSchema, listPlotExpenses } from "@/lib/plot-expenses";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string }> };
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * A caretaker sees the expenses on their plots; a landlord only the approved
 * ones. `?receipt=<id>` returns that expense's receipt photo.
 */
export async function GET(request: Request, { params }: Params) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;
    const { link, role, plotIds } = resolved.value;
    if (role === "tenant") {
      return Response.json({ error: "Not available on this link." }, { status: 403, headers: NO_STORE });
    }
    const query = new URL(request.url).searchParams;
    const receiptId = query.get("receipt")?.trim();
    if (receiptId) {
      const [row] = await db
        .select()
        .from(plotExpenses)
        .where(and(eq(plotExpenses.id, receiptId), eq(plotExpenses.agencyId, link.agencyId)))
        .limit(1);
      if (
        !row ||
        !plotIds.includes(row.plotId) ||
        (role === "landlord" && row.status !== "approved")
      ) {
        return Response.json({ error: "Receipt not found" }, { status: 404, headers: NO_STORE });
      }
      return imageDataUrlResponse(row.receiptImage);
    }
    const expenses = await listPlotExpenses({
      agencyId: link.agencyId,
      plotIds,
      billingPeriod: query.get("period") || undefined,
      status: role === "landlord" ? "approved" : undefined,
    });
    return Response.json({ expenses }, { headers: NO_STORE });
  });
}

/** A caretaker submits a repair cost; it waits for the agency's approval. */
export async function POST(request: Request, { params }: Params) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;
    const { link, role, plotIds } = resolved.value;
    if (role !== "caretaker") {
      return Response.json(
        { error: "Only caretaker links can submit expenses." },
        { status: 403, headers: NO_STORE }
      );
    }
    const parsed = expenseInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Check the expense." },
        { status: 400, headers: NO_STORE }
      );
    }
    if (!plotIds.includes(parsed.data.plotId)) {
      return Response.json({ error: "Plot not found" }, { status: 404, headers: NO_STORE });
    }
    const submittedByName = link.recipientName || "Caretaker";
    const result = await createPlotExpense({
      agencyId: link.agencyId,
      data: parsed.data,
      submittedByName,
      submittedByRole: "caretaker",
      approve: false,
    });
    if (!result.ok) {
      return Response.json({ error: result.error }, { status: result.status, headers: NO_STORE });
    }
    await writeAuditLog({
      agencyId: link.agencyId,
      actorRole: role,
      actorName: submittedByName,
      actorPortal: role,
      actorScope: `portal_link:${link.id}`,
      action: "expense.submitted",
      entityType: "plot_expense",
      entityId: result.expense.id,
      summary: `${submittedByName} submitted a ${formatKES(result.expense.amount)} ${result.expense.category} expense: ${result.expense.description}`,
    });
    return Response.json({ expense: result.expense }, { status: 201, headers: NO_STORE });
  });
}
