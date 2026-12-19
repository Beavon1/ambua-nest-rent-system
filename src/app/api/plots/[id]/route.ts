import { NextRequest } from "next/server";
import { db } from "@/db";
import { plots } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  assertSameAgency,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { logAuditEntry } from "@/lib/whatsapp-receipt";
import { writeAuditLog } from "@/lib/audit";
import { phoneForStorage } from "@/lib/phone";
import { normalizePaybillValue } from "@/lib/water-billing";

export const dynamic = "force-dynamic";

const updatePlotSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  code: z.string().trim().max(40).optional(),
  location: z.string().trim().max(200).optional(),
  landlordName: z.string().trim().min(1).max(160).optional(),
  landlordPhone: z.string().trim().max(40).optional(),
  caretakerName: z.string().trim().max(160).optional(),
  caretakerPhone: z.string().trim().max(40).optional(),
  commissionRate: z.coerce.number().min(0).max(100).optional(),
  totalUnits: z.coerce.number().int().min(0).max(5000).optional(),
  notes: z.string().trim().max(1000).optional(),
  /** Water Paybill business number for this property ("properties" = plots). */
  waterPaybillBusinessNo: z.string().trim().max(50).optional(),
  /** Default water account number for the property; tenants may override. */
  waterPaybillAccountNo: z.string().trim().max(100).optional(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );

    const denied = requireRoles(
      actor,
      ["admin"],
      "edit plots or commission rates (Landlords and Caretakers have read-only plot access)"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = updatePlotSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid plot update" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, id))
        .limit(1);
      if (!existing) return { status: 404 as const, error: "Plot not found" };

      const agencyErr = assertSameAgency(actor, existing.agencyId, "plot");
      if (agencyErr) return { response: agencyErr };

      const [row] = await db
        .update(plots)
        .set({
          ...parsed.data,
          // Numbers are stored canonically (2547… / 2541…) so M-Pesa matching
          // and wa.me links work regardless of how they were typed.
          ...(parsed.data.landlordPhone !== undefined
            ? { landlordPhone: phoneForStorage(parsed.data.landlordPhone) }
            : {}),
          ...(parsed.data.caretakerPhone !== undefined
            ? { caretakerPhone: phoneForStorage(parsed.data.caretakerPhone) }
            : {}),
          ...(parsed.data.waterPaybillBusinessNo !== undefined
            ? {
                waterPaybillBusinessNo: normalizePaybillValue(
                  parsed.data.waterPaybillBusinessNo,
                  50
                ),
              }
            : {}),
          ...(parsed.data.waterPaybillAccountNo !== undefined
            ? {
                waterPaybillAccountNo: normalizePaybillValue(
                  parsed.data.waterPaybillAccountNo,
                  100
                ),
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(plots.id, id))
        .returning();

      const commissionChanged =
        Number(existing.commissionRate) !== Number(row.commissionRate);
      const caretakerChanged =
        (existing.caretakerName || "") !== (row.caretakerName || "");
      const waterPaybillChanged =
        (existing.waterPaybillBusinessNo || "") !==
          (row.waterPaybillBusinessNo || "") ||
        (existing.waterPaybillAccountNo || "") !==
          (row.waterPaybillAccountNo || "");
      const nameChanged = (existing.name || "") !== (row.name || "");
      const touchedOnlyWaterPaybill =
        waterPaybillChanged && !commissionChanged && !caretakerChanged && !nameChanged;

      await writeAuditLog({
        agencyId: existing.agencyId,
        actor,
        action: commissionChanged
          ? "plot_commission_changed"
          : touchedOnlyWaterPaybill
          ? "plot_water_paybill_updated"
          : "plot_updated",
        entityType: "plot",
        entityId: row.id,
        summary: commissionChanged
          ? `Commission on "${row.name}" changed from ${existing.commissionRate}% to ${row.commissionRate}% (landlord ${row.landlordName}).`
          : touchedOnlyWaterPaybill
          ? `Water Paybill on "${row.name}" set to business ${row.waterPaybillBusinessNo || "—"} / account ${row.waterPaybillAccountNo || "—"}.`
          : `Updated plot "${row.name}" (Landlord: ${row.landlordName}, Caretaker: ${row.caretakerName || "None"}, Commission: ${row.commissionRate}%).`,
        before: {
          commissionRate: existing.commissionRate,
          caretakerName: existing.caretakerName,
          landlordPhone: existing.landlordPhone,
          caretakerPhone: existing.caretakerPhone,
          waterPaybillBusinessNo: existing.waterPaybillBusinessNo,
          waterPaybillAccountNo: existing.waterPaybillAccountNo,
        },
        after: {
          commissionRate: row.commissionRate,
          caretakerName: row.caretakerName,
          landlordPhone: row.landlordPhone,
          caretakerPhone: row.caretakerPhone,
          waterPaybillBusinessNo: row.waterPaybillBusinessNo,
          waterPaybillAccountNo: row.waterPaybillAccountNo,
        },
        metadata: { commissionChanged, caretakerChanged, waterPaybillChanged },
      });

      return { plot: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ plot: result.plot });
  } catch (error) {
    console.error("[PATCH /api/plots/[id]] Error:", error);
    return Response.json({ error: "Failed to update plot" }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const actor = await withDatabaseReady(() => resolveActorContext(request));

    const denied = requireRoles(
      actor,
      ["admin"],
      "delete plots (Landlords and Caretakers cannot delete plots)"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, id))
        .limit(1);
      if (!existing) return { status: 404 as const, error: "Plot not found" };

      const agencyErr = assertSameAgency(actor, existing.agencyId, "plot");
      if (agencyErr) return { response: agencyErr };

      const [row] = await db.delete(plots).where(eq(plots.id, id)).returning();
      return { deleted: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ deleted: true, id: result.deleted.id });
  } catch (error) {
    console.error("[DELETE /api/plots/[id]] Error:", error);
    return Response.json({ error: "Failed to delete plot" }, { status: 500 });
  }
}
