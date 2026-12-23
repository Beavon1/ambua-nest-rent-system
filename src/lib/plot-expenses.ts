/**
 * Plot expenses and caretaker repairs. Anyone who looks after the plot may
 * submit one; only an approved expense is deducted from the landlord payout.
 */
import crypto from "crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { landlordPayoutBatches, plotExpenses, tenants } from "@/db/schema";
import { roundMoney } from "./payment-allocation";
import { sanitizeMultilineText } from "./sanitize";
import { validatePhotos } from "./submission-meta";
import { eatDateISO } from "./time-eat";

export const EXPENSE_CATEGORIES = [
  "repair",
  "plumbing",
  "electrical",
  "cleaning",
  "security",
  "garbage",
  "utilities",
  "other",
] as const;

export const expenseInputSchema = z.object({
  plotId: z.string().trim().min(1, "Choose the plot.").max(80),
  tenantId: z.string().trim().max(80).optional().default(""),
  billingPeriod: z
    .string()
    .trim()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose the payout month."),
  category: z.enum(EXPENSE_CATEGORIES).optional().default("repair"),
  description: z.string().trim().min(3, "Say what the money was spent on.").max(400),
  amount: z.coerce
    .number()
    .positive("Enter the amount spent.")
    .max(5_000_000, "That amount looks too high."),
  receipt: z.unknown().optional(),
});

export interface PlotExpenseView {
  id: string;
  plotId: string;
  unitNumber: string;
  billingPeriod: string;
  expenseDate: string;
  category: string;
  description: string;
  amount: number;
  status: string;
  submittedByName: string;
  submittedByRole: string;
  reviewedByName: string;
  reviewNote: string;
  hasReceipt: boolean;
}

function toView(row: typeof plotExpenses.$inferSelect): PlotExpenseView {
  return {
    id: row.id,
    plotId: row.plotId,
    unitNumber: row.unitNumber,
    billingPeriod: row.billingPeriod,
    expenseDate: row.expenseDate,
    category: row.category,
    description: row.description,
    amount: Number(row.amount) || 0,
    status: row.status,
    submittedByName: row.submittedByName,
    submittedByRole: row.submittedByRole,
    reviewedByName: row.reviewedByName,
    reviewNote: row.reviewNote,
    hasReceipt: row.receiptImage !== "",
  };
}

export async function listPlotExpenses(input: {
  agencyId: string;
  plotIds: string[];
  billingPeriod?: string;
  status?: string;
}): Promise<PlotExpenseView[]> {
  if (input.plotIds.length === 0) return [];
  const rows = await db
    .select()
    .from(plotExpenses)
    .where(
      and(
        eq(plotExpenses.agencyId, input.agencyId),
        inArray(plotExpenses.plotId, input.plotIds),
        input.billingPeriod ? eq(plotExpenses.billingPeriod, input.billingPeriod) : undefined,
        input.status ? eq(plotExpenses.status, input.status) : undefined
      )
    )
    .orderBy(desc(plotExpenses.createdAt))
    .limit(300);
  return rows.map(toView);
}

/** True when the month's payout is approved or paid, so its figures are fixed. */
export async function payoutIsSettled(
  agencyId: string,
  plotId: string,
  billingPeriod: string
): Promise<boolean> {
  const [batch] = await db
    .select({ status: landlordPayoutBatches.status })
    .from(landlordPayoutBatches)
    .where(
      and(
        eq(landlordPayoutBatches.agencyId, agencyId),
        eq(landlordPayoutBatches.plotId, plotId),
        eq(landlordPayoutBatches.billingPeriod, billingPeriod)
      )
    )
    .limit(1);
  return batch?.status === "approved" || batch?.status === "paid";
}

export const SETTLED_MONTH_ERROR =
  "That month's payout is already approved. Use the next payout month for this expense.";

type Result = { ok: true; expense: PlotExpenseView } | { ok: false; status: number; error: string };

/** The caller has already checked that the submitter may act on this plot. */
export async function createPlotExpense(input: {
  agencyId: string;
  data: z.infer<typeof expenseInputSchema>;
  submittedByName: string;
  submittedByRole: string;
  approve: boolean;
}): Promise<Result> {
  const { data } = input;
  const photo = validatePhotos(data.receipt ? [data.receipt] : []);
  if (!photo.ok) return { ok: false, status: 400, error: photo.error };
  if (await payoutIsSettled(input.agencyId, data.plotId, data.billingPeriod)) {
    return { ok: false, status: 409, error: SETTLED_MONTH_ERROR };
  }
  let unitNumber = "";
  if (data.tenantId) {
    const [unit] = await db
      .select({ unitNumber: tenants.unitNumber })
      .from(tenants)
      .where(
        and(
          eq(tenants.id, data.tenantId),
          eq(tenants.plotId, data.plotId),
          eq(tenants.agencyId, input.agencyId)
        )
      )
      .limit(1);
    if (!unit) return { ok: false, status: 404, error: "That unit is not on this plot." };
    unitNumber = unit.unitNumber;
  }
  const now = new Date();
  const [row] = await db
    .insert(plotExpenses)
    .values({
      id: `exp-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      plotId: data.plotId,
      tenantId: data.tenantId,
      unitNumber,
      billingPeriod: data.billingPeriod,
      expenseDate: eatDateISO(now),
      category: data.category,
      description: sanitizeMultilineText(data.description, 400),
      amount: roundMoney(data.amount),
      receiptImage: photo.photos[0]?.dataUrl ?? "",
      status: input.approve ? "approved" : "pending",
      submittedByName: input.submittedByName,
      submittedByRole: input.submittedByRole,
      reviewedByName: input.approve ? input.submittedByName : "",
      reviewedAt: input.approve ? now.toISOString() : "",
    })
    .returning();
  return { ok: true, expense: toView(row) };
}
