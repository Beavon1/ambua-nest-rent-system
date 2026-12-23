import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { plotExpenses, plots } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { formatKES } from "@/lib/format";
import {
  SETTLED_MONTH_ERROR,
  createPlotExpense,
  expenseInputSchema,
  listPlotExpenses,
  payoutIsSettled,
} from "@/lib/plot-expenses";
import {
  assertPlotScope,
  forbiddenResponse,
  getAccessiblePlotIds,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

/** Plot expenses in the caller's scope. Landlords only see approved ones. */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied =
      requireActorScope(actor) ??
      requireRoles(actor, ["admin", "landlord", "caretaker"], "view plot expenses");
    if (denied) return denied;
    const query = request.nextUrl.searchParams;
    const wanted = query.get("plotId")?.trim() ?? "";
    const allowed = await getAccessiblePlotIds(actor);
    const expenses = await listPlotExpenses({
      agencyId: actor.agencyId,
      plotIds: wanted ? allowed.filter((id) => id === wanted) : allowed,
      billingPeriod: query.get("period") || undefined,
      status: actor.role === "landlord" ? "approved" : query.get("status") || undefined,
    });
    return Response.json(
      { expenses, canApprove: staffCan(actor, "approve_records") },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied =
      requireRoles(actor, ["admin", "caretaker"], "record plot expenses") ??
      (await requireWriteAccess(actor));
    if (denied) return denied;
    const parsed = expenseInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Check the expense." },
        { status: 400 }
      );
    }
    const [plot] = await db
      .select()
      .from(plots)
      .where(and(eq(plots.id, parsed.data.plotId), eq(plots.agencyId, actor.agencyId)))
      .limit(1);
    if (!plot) return Response.json({ error: "Plot not found" }, { status: 404 });
    const scopeDenied = assertPlotScope(actor, plot, "record expenses");
    if (scopeDenied) return scopeDenied;

    const result = await createPlotExpense({
      agencyId: actor.agencyId,
      data: parsed.data,
      submittedByName: actor.actorName,
      submittedByRole: actor.role,
      approve: staffCan(actor, "approve_records"),
    });
    if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "expense.recorded",
      entityType: "plot_expense",
      entityId: result.expense.id,
      summary: `${formatKES(result.expense.amount)} ${result.expense.category} expense on ${plot.name} (${result.expense.status}): ${result.expense.description}`,
    });
    return Response.json({ expense: result.expense }, { status: 201 });
  });
}

const reviewSchema = z.object({
  id: z.string().trim().min(1).max(80),
  decision: z.enum(["approve", "reject"]),
  billingPeriod: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
  note: z.string().trim().max(300).optional().default(""),
});

export async function PATCH(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied =
      requireRoles(actor, ["admin"], "review plot expenses") ?? (await requireWriteAccess(actor));
    if (denied) return denied;
    if (!staffCan(actor, "approve_records")) {
      return forbiddenResponse("Forbidden: only the agency owner (CEO) can approve expenses.");
    }
    const parsed = reviewSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: "Check the review details." }, { status: 400 });

    const scope = and(
      eq(plotExpenses.id, parsed.data.id),
      eq(plotExpenses.agencyId, actor.agencyId)
    );
    const [expense] = await db.select().from(plotExpenses).where(scope).limit(1);
    if (!expense) return Response.json({ error: "Expense not found" }, { status: 404 });
    const period = parsed.data.billingPeriod ?? expense.billingPeriod;
    const status = parsed.data.decision === "approve" ? "approved" : "rejected";
    // An approved payout keeps the figures it was approved with.
    if (
      (await payoutIsSettled(actor.agencyId, expense.plotId, period)) ||
      (expense.status === "approved" &&
        (await payoutIsSettled(actor.agencyId, expense.plotId, expense.billingPeriod)))
    ) {
      return Response.json({ error: SETTLED_MONTH_ERROR, code: "PAYOUT_SETTLED" }, { status: 409 });
    }
    await db
      .update(plotExpenses)
      .set({
        status,
        billingPeriod: period,
        reviewedByName: actor.actorName,
        reviewedAt: new Date().toISOString(),
        reviewNote: parsed.data.note,
        updatedAt: new Date(),
      })
      .where(scope);
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: `expense.${status}`,
      entityType: "plot_expense",
      entityId: expense.id,
      summary: `${formatKES(expense.amount)} expense "${expense.description}" ${status}`,
      before: { status: expense.status, billingPeriod: expense.billingPeriod },
      after: { status, billingPeriod: period },
    });
    return Response.json({ ok: true, status });
  });
}
