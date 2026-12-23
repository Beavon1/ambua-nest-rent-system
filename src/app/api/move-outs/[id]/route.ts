import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { writeAuditLog } from "@/lib/audit";
import { formatKES } from "@/lib/format";
import {
  MoveOutError,
  cancelMoveOut,
  completeMoveOut,
  loadSettlement,
  settlementLines,
  settlementPhotos,
  signSettlement,
  updateSettlement,
  type SettlementContext,
} from "@/lib/move-out";
import { requireLedgerAdmin } from "@/lib/payment-route-guard";
import { revokeTenantLinks } from "@/lib/portal-link-delivery";
import { assertPlotScope, requireRoles, resolveActorContext } from "@/lib/rbac";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { eatDateISO } from "@/lib/time-eat";

export const dynamic = "force-dynamic";
type Params = { params: Promise<{ id: string }> };

const money = z.number().min(0).max(10_000_000);
const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update"),
    cleaningCharge: money,
    damageCharge: money,
    chargeNotes: z.string().max(2000),
    moveOutDate: z.iso.date(),
  }),
  z.object({
    action: z.literal("sign"),
    party: z.enum(["tenant", "staff"]),
    /** Used for the tenant only; staff sign under their own login name. */
    name: z.string().max(120).default(""),
    signature: z
      .string()
      .max(900_000)
      .regex(/^(data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+)?$/, "Draw the signature again.")
      .default(""),
    expectedNet: z.number(),
  }),
  z.object({
    action: z.literal("complete"),
    refundCode: z.string().trim().toUpperCase().regex(/^([A-Z0-9]{10})?$/, "An M-Pesa code has 10 letters and numbers."),
    refundDate: z.iso.date().optional(),
  }),
  z.object({ action: z.literal("cancel") }),
]);

async function view(context: SettlementContext) {
  const { settlement, plot } = context;
  return {
    settlement: { ...settlement, plotName: plot.name, lines: settlementLines(settlement) },
    photos: await settlementPhotos(settlement.tenantId),
  };
}

export async function GET(request: NextRequest, { params }: Params) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "view this move-out");
    if (denied) return denied;
    const context = await loadSettlement(actor.agencyId, (await params).id);
    if (!context) return Response.json({ error: "Move-out not found" }, { status: 404 });
    const scopeDenied = assertPlotScope(actor, context.plot, "view this move-out");
    if (scopeDenied) return scopeDenied;
    // Payments received since the last visit change what is owed.
    if (context.settlement.status === "open") {
      context.settlement = (await updateSettlement(context, {})).row;
    }
    return Response.json(await view(context), { headers: { "Cache-Control": "no-store" } });
  });
}

export async function PATCH(request: NextRequest, { params }: Params) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = await requireLedgerAdmin(actor, "settle a move-out");
    if (denied) return denied;
    const context = await loadSettlement(actor.agencyId, (await params).id);
    if (!context) return Response.json({ error: "Move-out not found" }, { status: 404 });
    const scopeDenied = assertPlotScope(actor, context.plot, "settle this move-out");
    if (scopeDenied) return scopeDenied;
    const parsed = actionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0].message }, { status: 400 });
    }
    const data = parsed.data;
    const staffName = actor.actorName || "Agency Admin";
    const unit = `${context.settlement.tenantName} (${context.plot.name} Unit ${context.settlement.unitNumber})`;
    const audit = (action: string, summary: string, after?: unknown) =>
      writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action,
        entityType: "move_out",
        entityId: context.settlement.id,
        summary,
        after,
      });
    const changed = () =>
      Response.json(
        {
          error: "The figures changed because the ledger changed. Check the new amounts and sign again.",
          code: "FIGURES_CHANGED",
        },
        { status: 409 }
      );
    try {
      if (data.action === "update") {
        const { row } = await updateSettlement(context, {
          cleaningCharge: data.cleaningCharge,
          damageCharge: data.damageCharge,
          chargeNotes: sanitizeMultilineText(data.chargeNotes, 2000),
          moveOutDate: data.moveOutDate,
        });
        context.settlement = row;
        await audit("move_out.charges_updated", `Move-out charges updated for ${unit}.`, {
          cleaning: row.cleaningCharge,
          damage: row.damageCharge,
          netRefund: row.netRefund,
        });
      } else if (data.action === "sign") {
        const name = data.party === "staff" ? staffName : sanitizePlainLine(data.name, 120);
        if (name.length < 3) {
          return Response.json({ error: "Enter the signer's full name." }, { status: 400 });
        }
        const result = await signSettlement(context, {
          party: data.party,
          name,
          signature: data.signature,
          expectedNet: data.expectedNet,
        });
        if (!result.ok) return changed();
        context.settlement = result.settlement;
        await audit(
          `move_out.${data.party}_signed`,
          `${name} signed the deposit settlement for ${unit}.`,
          { netRefund: result.settlement.netRefund }
        );
      } else if (data.action === "complete") {
        const result = await completeMoveOut(context, {
          refundCode: data.refundCode,
          refundDate: data.refundDate ?? eatDateISO(),
          byName: staffName,
        });
        if (!result.ok) return changed();
        context.settlement = result.settlement;
        await revokeTenantLinks(actor.agencyId, context.tenant.id);
        const net = result.settlement.netRefund;
        await audit(
          "move_out.completed",
          `Move-out completed for ${unit}. ${net >= 0 ? `Refund ${formatKES(net)}` : `Tenant owes ${formatKES(-net)}`}${
            result.settlement.refundMpesaCode ? `, M-Pesa ${result.settlement.refundMpesaCode}` : ""
          }. Unit is vacant.`,
          { netRefund: net, vacantUnitId: result.settlement.vacantUnitId }
        );
      } else {
        await cancelMoveOut(context);
        await audit("move_out.cancelled", `Move-out cancelled for ${unit}.`);
        return Response.json({ ok: true });
      }
      return Response.json(await view(context));
    } catch (error) {
      if (error instanceof MoveOutError) {
        return Response.json({ error: error.message }, { status: error.status });
      }
      throw error;
    }
  });
}
