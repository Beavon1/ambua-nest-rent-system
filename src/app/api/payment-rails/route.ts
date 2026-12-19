import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { writeAuditLog } from "@/lib/audit";
import {
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import {
  PAYMENT_MODES,
  RECEIVING_MODES,
  describeRails,
  isReceivingMode,
  loadAgencyRails,
  parseModeList,
  railSupportsStk,
  saveReceivingAccount,
  type PaymentMode,
} from "@/lib/payment-rails";

export const dynamic = "force-dynamic";

/**
 * Modes of payment / modes of receiving for the signed-in agency.
 *
 * Reads need a staff session (`view_whatsapp`-style read access is not needed:
 * rails are operational data, so any office staff member may see them).
 * Writes are CEO-only (`edit_paybill`), because they change where tenants send
 * money — `agency_id` always comes from the session, never from the body.
 */
const saveSchema = z.object({
  action: z.enum(["save_rail", "set_modes", "set_default"]).default("save_rail"),
  id: z.string().trim().max(80).optional().default(""),
  rail: z.enum(["paybill", "till", "bank", "cash"]).optional(),
  label: z.string().trim().max(120).optional().default(""),
  businessNo: z.string().trim().max(40).optional().default(""),
  accountNo: z.string().trim().max(60).optional().default(""),
  accountRefRule: z.string().trim().max(40).optional().default(""),
  bankName: z.string().trim().max(120).optional().default(""),
  bankCode: z.string().trim().max(20).optional().default(""),
  bankAccountName: z.string().trim().max(120).optional().default(""),
  bankAccountNumber: z.string().trim().max(60).optional().default(""),
  isDefault: z.boolean().optional().default(false),
  stkCapable: z.boolean().optional().default(false),
  active: z.boolean().optional().default(true),
  notes: z.string().trim().max(400).optional().default(""),
  /** For `set_modes`. */
  paymentModes: z.array(z.string().trim().max(40)).optional(),
  receivingModeDefault: z.enum(["paybill", "till", "bank", "cash"]).optional(),
  collectionModeDefault: z.enum(["direct_to_landlord", "agency_collected_remit"]).optional(),
  stkEnabled: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "view payment rails");
    if (roleErr) return roleErr;

    const summary = await withDatabaseReady(() => loadAgencyRails(actor.agencyId));

    return Response.json(
      {
        rails: summary.rails,
        paymentModes: summary.paymentModes,
        receivingDefault: summary.receivingDefault,
        collectionModeDefault: summary.collectionModeDefault,
        stkEnabled: summary.stkEnabled,
        stkShortcode: summary.stkShortcode,
        railLines: describeRails(summary.rails),
        canManage: staffCan(actor, "edit_paybill"),
        catalog: { paymentModes: PAYMENT_MODES, receivingModes: RECEIVING_MODES },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/payment-rails] Error:", error);
    return Response.json({ error: "Failed to load payment rails" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(actor, ["admin"], "edit payment rails");
    if (roleErr) return roleErr;
    if (!staffCan(actor, "edit_paybill")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner (CEO) can change where tenants send money."
      );
    }
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = saveSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid rail", code: "INVALID_INPUT" },
        { status: 400 }
      );
    }
    const data = parsed.data;

    if (data.action === "set_modes") {
      const modes: PaymentMode[] = parseModeList(
        (data.paymentModes ?? []).join(",")
      );
      await db
        .update(agencies)
        .set({
          paymentModes: modes.join(","),
          receivingModeDefault: data.receivingModeDefault ?? undefined,
          collectionModeDefault: data.collectionModeDefault ?? undefined,
          stkEnabled: data.stkEnabled ?? undefined,
          updatedAt: new Date(),
        })
        .where(eq(agencies.id, actor.agencyId));

      await writeAuditLog({
        agencyId: actor.agencyId,
        actorRole: "admin",
        actorName: actor.actorName,
        action: "rails.modes_updated",
        entityType: "agency",
        entityId: actor.agencyId,
        summary: `${actor.actorName} updated accepted payment modes and the default receiving rail.`,
        after: {
          paymentModes: modes,
          receivingModeDefault: data.receivingModeDefault ?? "",
          collectionModeDefault: data.collectionModeDefault ?? "",
        },
      });
    } else {
      if (!data.rail || !isReceivingMode(data.rail)) {
        return Response.json(
          { error: "Choose a receiving rail.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      if (
        (data.rail === "paybill" || data.rail === "till") &&
        !data.businessNo.trim()
      ) {
        return Response.json(
          { error: `Enter the ${data.rail === "till" ? "Till" : "Paybill"} number.`, code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      if (data.rail === "bank" && (!data.bankName.trim() || !data.bankAccountNumber.trim())) {
        return Response.json(
          { error: "Enter the bank name and account number.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }

      await withDatabaseReady(() =>
        saveReceivingAccount({
          agencyId: actor.agencyId,
          id: data.id || undefined,
          rail: data.rail!,
          label: data.label,
          businessNo: data.businessNo,
          accountNo: data.accountNo,
          accountRefRule: data.accountRefRule,
          bankName: data.bankName,
          bankCode: data.bankCode,
          bankAccountName: data.bankAccountName,
          bankAccountNumber: data.bankAccountNumber,
          isDefault: data.isDefault,
          stkCapable: data.stkCapable && railSupportsStk(data.rail!),
          active: data.active,
          notes: data.notes,
          actorName: actor.actorName,
        })
      );

      await writeAuditLog({
        agencyId: actor.agencyId,
        actorRole: "admin",
        actorName: actor.actorName,
        action: data.id ? "rails.updated" : "rails.created",
        entityType: "agency_receiving_account",
        entityId: data.id || data.rail,
        summary: `${actor.actorName} ${data.id ? "updated" : "added"} a ${data.rail} receiving rail.`,
        after: {
          rail: data.rail,
          businessNo: data.businessNo,
          isDefault: data.isDefault,
          stkCapable: data.stkCapable,
        },
      });
    }

    const summary = await loadAgencyRails(actor.agencyId);
    return Response.json({
      ok: true,
      rails: summary.rails,
      paymentModes: summary.paymentModes,
      receivingDefault: summary.receivingDefault,
      collectionModeDefault: summary.collectionModeDefault,
      railLines: describeRails(summary.rails),
    });
  } catch (error) {
    console.error("[POST /api/payment-rails] Error:", error);
    return Response.json({ error: "Failed to save the payment rail" }, { status: 500 });
  }
}
