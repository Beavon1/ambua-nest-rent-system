import { NextRequest } from "next/server";
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { plots, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import {
  chargeSummary,
  receiptBreakdown,
  responsibilityLabel,
  setPowerBill,
  setUtilityResponsibility,
  tenantBillSnapshot,
  isUtilityResponsibility,
  type TenantBillSnapshot,
} from "@/lib/utility-billing";
import { getCurrentPeriod } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * Power & water utility billing, per tenant and per plot.
 *
 * Utility money is deliberately kept *outside* the commission base: rent is the
 * only commissionable line, water and power are pass-through. This route is the
 * only place a power bill, a meter/token note or a billing-responsibility flag
 * can be written, so receipts, prompts and payout batches all read one source.
 *
 * Reads: any signed-in staff member of the agency (caretakers read meters).
 * Writes: caretakers and office staff may set a **power bill** (they read the
 * meters); changing *who is responsible* for a utility is an office/owner act
 * (`approve_records`), because it changes what the tenant is billed.
 */
const bodySchema = z.object({
  action: z.enum(["set_power", "set_responsibility"]).default("set_power"),
  tenantId: z.string().trim().max(80).optional().default(""),
  plotId: z.string().trim().max(80).optional().default(""),
  amount: z.number().finite().nonnegative().optional(),
  billingMonth: z.string().trim().max(10).optional().default(""),
  meterNo: z.string().trim().max(60).optional(),
  token: z.string().trim().max(120).optional(),
  kind: z.enum(["water", "power"]).optional(),
  responsibility: z.enum(["tenant", "landlord", "agency"]).optional(),
});

function snapshotPayload(snapshot: TenantBillSnapshot) {
  return {
    ...snapshot,
    water: {
      ...snapshot.water,
      responsibilityLabel: responsibilityLabel(snapshot.water.responsibility),
    },
    power: {
      ...snapshot.power,
      responsibilityLabel: responsibilityLabel(snapshot.power.responsibility),
    },
  };
}

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(
      actor,
      ["admin", "caretaker", "landlord"],
      "view utility bills"
    );
    if (roleErr) return roleErr;

    const tenantId = request.nextUrl.searchParams.get("tenantId") ?? "";
    const plotId = request.nextUrl.searchParams.get("plotId") ?? "";
    const billingPeriod =
      request.nextUrl.searchParams.get("billingPeriod") || getCurrentPeriod();

    return await withDatabaseReady(async () => {
      if (tenantId) {
        const snapshot = await tenantBillSnapshot({
          agencyId: actor.agencyId,
          tenantId,
          billingPeriod,
        });
        if (!snapshot) {
          return Response.json(
            { error: "Tenant not found in this agency.", code: "NOT_FOUND" },
            { status: 404 }
          );
        }
        return Response.json(
          {
            snapshot: snapshotPayload(snapshot),
            canSetBills: actor.role !== "landlord",
            canSetResponsibility:
              actor.role === "admin" && staffCan(actor, "approve_records"),
          },
          { headers: { "Cache-Control": "no-store" } }
        );
      }

      if (!plotId) {
        return Response.json(
          {
            error: "Pass ?tenantId=… for one bill, or ?plotId=… for a plot.",
            code: "INVALID_INPUT",
          },
          { status: 400 }
        );
      }

      // Plot view: every unit with its power/water picture, for the bill editor.
      const rows = await db
        .select({
          id: tenants.id,
          fullName: tenants.fullName,
          unitNumber: tenants.unitNumber,
          currentPowerBill: tenants.currentPowerBill,
          powerArrears: tenants.powerArrears,
          powerBillingMonth: tenants.powerBillingMonth,
          powerMeterNo: tenants.powerMeterNo,
          powerToken: tenants.powerToken,
          currentWaterBill: tenants.currentWaterBill,
          waterArrears: tenants.waterArrears,
        })
        .from(tenants)
        .where(
          and(
            eq(tenants.agencyId, actor.agencyId),
            eq(tenants.plotId, plotId),
            eq(tenants.status, "active")
          )
        )
        .orderBy(asc(tenants.unitNumber));

      const [plot] = await db
        .select({
          id: plots.id,
          name: plots.name,
          waterResponsibility: plots.waterResponsibility,
          powerResponsibility: plots.powerResponsibility,
        })
        .from(plots)
        .where(and(eq(plots.id, plotId), eq(plots.agencyId, actor.agencyId)))
        .limit(1);

      if (!plot) {
        return Response.json(
          { error: "Plot not found in this agency.", code: "NOT_FOUND" },
          { status: 404 }
        );
      }

      const bills = await Promise.all(
        rows.map((row) =>
          tenantBillSnapshot({
            agencyId: actor.agencyId,
            tenantId: row.id,
            billingPeriod,
          })
        )
      );

      return Response.json(
        {
          plot: {
            id: plot.id,
            name: plot.name,
            waterResponsibility: plot.waterResponsibility || "",
            powerResponsibility: plot.powerResponsibility || "",
          },
          units: bills.filter(Boolean).map((snapshot) => snapshotPayload(snapshot!)),
          billingPeriod,
          canSetBills: actor.role !== "landlord",
          canSetResponsibility:
            actor.role === "admin" && staffCan(actor, "approve_records"),
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    });
  } catch (error) {
    console.error("[GET /api/utilities] Error:", error);
    return Response.json({ error: "Failed to load utility bills" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(
      actor,
      ["admin", "caretaker"],
      "edit utility bills"
    );
    if (roleErr) return roleErr;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    // Field agents collect and hand over money; they do not set bills.
    if (actor.staffRole === "field_agent") {
      return forbiddenResponse(
        "Field agents cannot edit utility bills. Ask the caretaker or the office."
      );
    }

    const parsed = bodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid request",
          code: "INVALID_INPUT",
        },
        { status: 400 }
      );
    }
    const input = parsed.data;

    if (input.action === "set_responsibility") {
      // Changing who pays a utility changes what every tenant is billed, so it
      // stays with the office/owner.
      if (actor.role !== "admin" || !staffCan(actor, "approve_records")) {
        return forbiddenResponse(
          "Only the agency owner or office can change who a utility is billed to."
        );
      }
      if (!input.plotId || !input.kind || !input.responsibility) {
        return Response.json(
          {
            error: "plotId, kind (water|power) and responsibility are required.",
            code: "INVALID_INPUT",
          },
          { status: 400 }
        );
      }
      if (!isUtilityResponsibility(input.responsibility)) {
        return Response.json(
          { error: "Unknown responsibility.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }

      const result = await withDatabaseReady(() =>
        setUtilityResponsibility({
          agencyId: actor.agencyId,
          plotId: input.plotId,
          kind: input.kind!,
          responsibility: input.responsibility!,
          actorName: actor.actorName,
        })
      );
      if (!result.ok) {
        return Response.json(
          { error: result.error ?? "Failed to update responsibility", code: "NOT_FOUND" },
          { status: 404 }
        );
      }
      return Response.json({ ok: true, action: "set_responsibility" });
    }

    // set_power
    if (!input.tenantId || input.amount === undefined) {
      return Response.json(
        {
          error: "tenantId and amount are required to set a power bill.",
          code: "INVALID_INPUT",
        },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(() =>
      setPowerBill({
        agencyId: actor.agencyId,
        tenantId: input.tenantId,
        amount: input.amount ?? 0,
        billingMonth: input.billingMonth || undefined,
        meterNo: input.meterNo,
        token: input.token,
        actorName: actor.actorName,
        actorRole: actor.role,
      })
    );

    if (!result.ok || !result.snapshot) {
      return Response.json(
        { error: result.error ?? "Failed to set the power bill", code: "FAILED" },
        { status: 400 }
      );
    }

    return Response.json({
      ok: true,
      action: "set_power",
      snapshot: snapshotPayload(result.snapshot),
      breakdown: chargeSummary(receiptBreakdown({ chargeType: "power", amount: input.amount })),
    });
  } catch (error) {
    console.error("[POST /api/utilities] Error:", error);
    return Response.json({ error: "Failed to save the utility bill" }, { status: 500 });
  }
}
