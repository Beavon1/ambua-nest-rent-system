import { NextRequest } from "next/server";
import { db } from "@/db";
import { tenants, waterReminders } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  assertPlotScope,
  notFoundResponse,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { writeAuditLog } from "@/lib/audit";
import { withNetWater } from "@/lib/water-balance";
import { loadTenantAndPlot } from "@/lib/evictions-server";
import {
  isWaterEntryMode,
  normalizePaybillValue,
  waterTotalDue,
} from "@/lib/water-billing";

export const dynamic = "force-dynamic";

const money = z.coerce.number().min(0).max(10000000);

const patchSchema = z.object({
  currentWaterBill: money.optional(),
  waterArrears: money.optional(),
  billingMonth: z
    .string()
    .trim()
    .regex(/^(\d{4}-\d{2})?$/, "Billing month must look like 2026-01")
    .optional()
    .default(""),
  settleOpenReminders: z.boolean().optional().default(false),
  note: z.string().trim().max(300).optional().default(""),
  /**
   * Optional unit-level water account (own meter / own water-company account).
   * Send an empty string to clear it and fall back to the plot default.
   */
  waterAccountNo: z.string().trim().max(100).optional(),
  /**
   * Water ENTRY mode that produced this bill ('direct' | 'metered', 0015).
   * Stamped on the tenant as `water_current_mode` so the ledger shows how
   * the open bill was captured; omitted keeps the current stamp.
   */
  billingMode: z.enum(["direct", "metered"]).optional(),
});

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/**
 * PATCH /api/tenants/[id]/water-balance
 *
 * The plot office enters the month's meter reading (current bill) and any
 * carried-forward balance (arrears). Both figures are audited with their before
 * and after values, and once the account is clear every outstanding reminder for
 * that tenant is marked `settled` so the arrears list cannot go stale.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body as Record<string, unknown>)
    );

    const denied = requireRoles(
      actor,
      ["admin", "caretaker"],
      "update a tenant's water bill or arrears"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid water balance" },
        { status: 400 }
      );
    }
    const input = parsed.data;

    if (
      input.currentWaterBill === undefined &&
      input.waterArrears === undefined &&
      input.waterAccountNo === undefined &&
      !input.billingMonth &&
      !input.settleOpenReminders
    ) {
      return Response.json(
        {
          error:
            "Provide currentWaterBill, waterArrears, waterAccountNo, billingMonth or settleOpenReminders.",
        },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const bundle = await loadTenantAndPlot(id, actor.agencyId);
      if (!bundle) return { notFound: true as const };
      const { plot } = bundle;
      const [tenant] = await withNetWater(actor.agencyId, [bundle.tenant]);

      const scopeErr = assertPlotScope(
        actor,
        plot,
        "update the water account for this plot"
      );
      if (scopeErr) return { response: scopeErr };

      const before = {
        currentWaterBill: Number(tenant.currentWaterBill) || 0,
        waterArrears: Number(tenant.waterArrears) || 0,
        waterBillingMonth: tenant.waterBillingMonth,
        waterAccountNo: tenant.waterAccountNo,
      };

      const nextCurrent = round2(
        input.currentWaterBill !== undefined
          ? input.currentWaterBill
          : before.currentWaterBill
      );
      const nextArrears = round2(
        input.waterArrears !== undefined ? input.waterArrears : before.waterArrears
      );
      const nextMonth = input.billingMonth || before.waterBillingMonth;
      const nextAccountNo =
        input.waterAccountNo !== undefined
          ? normalizePaybillValue(input.waterAccountNo, 100)
          : before.waterAccountNo;

      const entryMode = isWaterEntryMode(input.billingMode)
        ? input.billingMode
        : tenant.waterCurrentMode || "";
      const [updated] = await db
        .update(tenants)
        .set({
          currentWaterBill: nextCurrent,
          waterArrears: nextArrears,
          waterBillingMonth: nextMonth,
          waterAccountNo: nextAccountNo,
          waterPaidApplied: tenant.waterPaidApplied,
          ...(entryMode ? { waterCurrentMode: entryMode } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(tenants.id, tenant.id), eq(tenants.agencyId, actor.agencyId)))
        .returning();

      const total = waterTotalDue(nextCurrent, nextArrears);
      const shouldSettle = input.settleOpenReminders || total === 0;
      let settled = 0;
      if (shouldSettle) {
        const cleared = await db
          .update(waterReminders)
          .set({ status: "settled", settledAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(waterReminders.tenantId, tenant.id),
              eq(waterReminders.status, "sent")
            )
          )
          .returning({ id: waterReminders.id });
        settled = cleared.length;
      }

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "tenant_water_balance_updated",
        entityType: "tenant",
        entityId: tenant.id,
        summary: `Water account for ${tenant.fullName} (Unit ${tenant.unitNumber}, ${plot.name}): bill ${before.currentWaterBill} → ${nextCurrent}, arrears ${before.waterArrears} → ${nextArrears}, account ${before.waterAccountNo || "plot default"} → ${nextAccountNo || "plot default"}`.slice(0, 400),
        before,
        after: {
          currentWaterBill: nextCurrent,
          waterArrears: nextArrears,
          waterBillingMonth: nextMonth,
          waterAccountNo: nextAccountNo,
          waterCurrentMode: entryMode || undefined,
          totalWaterDue: total,
        },
        metadata: {
          plotId: plot.id,
          settledReminders: settled,
          note: input.note || undefined,
        },
      });

      return {
        tenant: updated ?? tenant,
        balances: {
          currentWaterBill: nextCurrent,
          waterArrears: nextArrears,
          waterBillingMonth: nextMonth,
          waterAccountNo: nextAccountNo,
          totalWaterDue: total,
        },
        settledReminders: settled,
      };
    });

    if ("notFound" in result) return notFoundResponse("Tenant not found");
    if ("response" in result) return result.response;
    return Response.json(result);
  } catch (error) {
    console.error("[PATCH /api/tenants/[id]/water-balance] Error:", error);
    return Response.json(
      { error: "Failed to update the tenant's water balance" },
      { status: 500 }
    );
  }
}
