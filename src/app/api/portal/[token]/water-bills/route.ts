import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { tenants } from "@/db/schema";
import { resolvePortalLink, currentBillingMonth } from "@/lib/portal-link-server";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

const billSchema = z.object({
  tenantId: z.string().trim().min(1, "Choose the unit").max(80),
  billingMonth: z
    .string()
    .trim()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use the YYYY-MM billing month"),
  amount: z
    .number()
    .min(0, "Water bill cannot be negative")
    .max(1_000_000, "Water bill is unrealistically high"),
});

/**
 * POST /api/portal/[token]/water-bills — caretaker captures a monthly water bill.
 *
 * Rules (they mirror the admin water-balance route so the two paths agree):
 *   • bill for the current month  → replaces `current_water_bill`
 *   • bill for an earlier month   → carried into `water_arrears` (never lost)
 *   • bill for a future month     → rejected
 *   • a bill already recorded for that unit+month is replaced, not duplicated
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLink(token);
    if (!resolved.ok) {
      return Response.json(
        { error: resolved.error, code: resolved.code },
        { status: resolved.status, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { link, role, plotIds, permissions, agency } = resolved.value;

    if (!permissions.water_bills) {
      return Response.json(
        { error: "Water bill capture is not enabled on this link.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!agency || link.agencyId !== agency.id) {
      return Response.json(
        { error: "Workspace mismatch.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = billSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Check the water bill details.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const currentMonth = currentBillingMonth();
    if (parsed.data.billingMonth > currentMonth) {
      return Response.json(
        {
          error: `You cannot record a bill for a future month (current month is ${currentMonth}).`,
          code: "FUTURE_MONTH",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(
        and(
          eq(tenants.id, parsed.data.tenantId),
          eq(tenants.agencyId, link.agencyId)
        )
      )
      .limit(1);

    if (!tenant) {
      return Response.json(
        { error: "That unit was not found in this workspace.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!plotIds.includes(tenant.plotId)) {
      return Response.json(
        {
          error: "This link can only record water bills for its own property.",
          code: "FORBIDDEN",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const previousBill = Number(tenant.currentWaterBill) || 0;
    const previousMonth = tenant.waterBillingMonth;
    let newCurrentBill = previousBill;
    let newArrears = Number(tenant.waterArrears) || 0;
    let newMonth = previousMonth;

    if (parsed.data.billingMonth === currentMonth) {
      newCurrentBill = parsed.data.amount;
      newMonth = currentMonth;
    } else {
      // Back-dated bill: carry it forward into arrears, and clear any stale
      // "current" bill from that same month so it is not counted twice.
      const isReplacingSameMonth = previousMonth === parsed.data.billingMonth;
      if (isReplacingSameMonth) {
        newArrears = Math.max(0, newArrears - previousBill) + parsed.data.amount;
        newCurrentBill = 0;
        newMonth = currentMonth;
      } else {
        newArrears += parsed.data.amount;
      }
    }

    const [updated] = await db
      .update(tenants)
      .set({
        currentWaterBill: newCurrentBill,
        waterArrears: newArrears,
        waterBillingMonth: newMonth,
        updatedAt: new Date(),
      })
      .where(and(eq(tenants.id, tenant.id), eq(tenants.agencyId, link.agencyId)))
      .returning();

    await writeAuditLog({
      agencyId: link.agencyId,
      actorRole: role,
      actorName: link.recipientName || role,
      actorPortal: role,
      actorScope: `portal_link:${link.id}`,
      action: "tenant.water_bill_recorded",
      entityType: "tenant",
      entityId: tenant.id,
      summary: `Water bill ${parsed.data.amount} for ${tenant.unitNumber} (${parsed.data.billingMonth}) recorded via ${role} portal link`,
      before: {
        currentWaterBill: previousBill,
        waterArrears: Number(tenant.waterArrears) || 0,
        waterBillingMonth: previousMonth,
      },
      after: {
        currentWaterBill: newCurrentBill,
        waterArrears: newArrears,
        waterBillingMonth: newMonth,
      },
      metadata: {
        source: "portal_link",
        portalLinkId: link.id,
        requestedMonth: parsed.data.billingMonth,
      },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        tenant: {
          id: updated.id,
          unitNumber: updated.unitNumber,
          fullName: updated.fullName,
          currentWaterBill: Number(updated.currentWaterBill) || 0,
          waterArrears: Number(updated.waterArrears) || 0,
          waterBillingMonth: updated.waterBillingMonth,
          totalDue:
            (Number(updated.currentWaterBill) || 0) +
            (Number(updated.waterArrears) || 0),
        },
        message:
          parsed.data.billingMonth === currentMonth
            ? `Water bill for ${updated.unitNumber} saved for ${currentMonth}.`
            : `Back-dated water bill for ${parsed.data.billingMonth} added to arrears.`,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
