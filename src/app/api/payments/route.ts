import { NextRequest } from "next/server";
import { db } from "@/db";
import { payments, plots, tenants, waterReminders } from "@/db/schema";
import { loadWaterPaid, netWater } from "@/lib/water-balance";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { getCurrentPeriod, getTodayISO, normalizeMpesaCode } from "@/lib/format";
import { hashRawMessage } from "@/lib/mpesa";
import { dispatchWhatsAppReceipt } from "@/lib/whatsapp-receipt";
import { writeAuditLog } from "@/lib/audit";
import {
  assertPlotScope,
  assertSameAgency,
  isPlotAccessibleByActor,
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";
import { stampApprovedPayment } from "@/lib/receipt-signing";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { isFieldAgent } from "@/lib/staff";
import { paymentModeForRail, type ReceivingMode } from "@/lib/payment-rails";
import { stageApproval, stagedResponse } from "@/lib/approvals";
import { encodeTransactionMeta } from "@/lib/mpesa-parse";
import { sanitizeMultilineText } from "@/lib/sanitize";
import { formatKES } from "@/lib/format";

export const dynamic = "force-dynamic";

const createPaymentSchema = z.object({
  tenantId: z.string().trim().min(1, "Tenant is required"),
  amount: z.coerce.number().positive("Payment amount must be greater than 0"),
  /** Mode of payment (how the money arrived) — see src/lib/payment-rails.ts. */
  paymentMode: z
    .enum(["mpesa_send_money", "mpesa_paybill", "mpesa_till", "bank_transfer", "cash", "mpesa_stk_push"])
    .optional(),
  /** Mode of receiving (which rail the agency/landlord received on). */
  receivingMode: z.enum(["paybill", "till", "bank", "cash"]).or(z.literal("")).optional(),
  chargeType: z.enum(["rent", "deposit", "water", "power", "penalty", "mixed", "other"]).optional(),
  /**
   * Charge split. Only `rentAmount` is commissionable; water/power/penalty are
   * pass-through utility money.
   */
  rentAmount: z.coerce.number().min(0).optional(),
  waterAmount: z.coerce.number().min(0).optional(),
  powerAmount: z.coerce.number().min(0).optional(),
  penaltyAmount: z.coerce.number().min(0).optional(),
  depositAmount: z.coerce.number().min(0).optional(),
  mpesaCode: z.string().trim().max(40).optional().default(""),
  /** Full pasted M-Pesa confirmation SMS (stored verbatim with the payment). */
  rawMessage: z.string().trim().max(2000).optional().default(""),
  /** 24-hour HH:MM of the M-Pesa transaction, when the SMS carried a time. */
  transactionTime: z.string().trim().max(8).optional().default(""),
  /** Exact transaction instant (ISO, Kenyan time) built from date + time. */
  transactionAt: z.string().trim().max(40).optional().default(""),
  payerName: z.string().trim().max(80).optional().default(""),
  payerPhone: z.string().trim().max(20).optional().default(""),
  paymentMethod: z
    .enum(["M-Pesa", "Bank Transfer", "Cash", "Cheque"])
    .optional()
    .default("M-Pesa"),
  paymentDate: z.string().trim().optional().default(""),
  billingPeriod: z.string().trim().optional().default(""),
  notes: z.string().trim().max(500).optional().default(""),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const rows = await withDatabaseReady(async () => {
      const agencyPlots = await db
        .select()
        .from(plots)
        .where(eq(plots.agencyId, actor.agencyId));
      const allowedPlotIds = agencyPlots
        .filter((p) => isPlotAccessibleByActor(actor, p))
        .map((p) => p.id);

      if (allowedPlotIds.length === 0) return [];

      const list = await db
        .select()
        .from(payments)
        .where(inArray(payments.plotId, allowedPlotIds))
        .orderBy(desc(payments.paymentDate), desc(payments.createdAt));

      if (actor.role === "tenant" && actor.tenantId) {
        return list.filter((p) => p.tenantId === actor.tenantId);
      }
      return list;
    });
    return Response.json({ payments: rows });
  } catch (error) {
    console.error("[GET /api/payments] Error:", error);
    return Response.json({ error: "Failed to list payments" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );

    const denied = requireRoles(
      actor,
      ["admin"],
      "post payments directly to the rent ledger (Caretakers must submit via M-Pesa Paste for Admin approval)"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = createPaymentSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payment payload" },
        { status: 400 }
      );
    }

    const mpesaCode = normalizeMpesaCode(parsed.data.mpesaCode);
    const rawMessageHash = parsed.data.rawMessage
      ? hashRawMessage(parsed.data.rawMessage)
      : "";
    const paymentDate = /^\d{4}-\d{2}-\d{2}$/.test(parsed.data.paymentDate)
      ? parsed.data.paymentDate
      : getTodayISO();
    const billingPeriod = /^\d{4}-\d{2}$/.test(parsed.data.billingPeriod)
      ? parsed.data.billingPeriod
      : paymentDate.slice(0, 7) || getCurrentPeriod();

    /**
     * Resolve the payment/receiving modes and the charge split.
     *
     * `paymentMode` wins when sent; otherwise it is derived from the rail. The
     * split defaults to "the whole amount is rent" so legacy callers keep the
     * exact behaviour they had before multi-rail existed.
     */
    const receivingMode: ReceivingMode | "" = parsed.data.receivingMode ?? "";
    const paymentMode =
      parsed.data.paymentMode ??
      (receivingMode ? paymentModeForRail(receivingMode) : "mpesa_send_money");
    const { chargeType: sentType, amount: sentAmount } = parsed.data;
    const anyPart =
      parsed.data.waterAmount ||
      parsed.data.powerAmount ||
      parsed.data.penaltyAmount ||
      parsed.data.depositAmount;
    // One charge type and no breakdown: the whole amount is that charge.
    const whole = (type: typeof sentType) =>
      !anyPart && !parsed.data.rentAmount && sentType === type ? sentAmount : 0;
    const split = {
      rent:
        parsed.data.rentAmount ??
        (!anyPart && (!sentType || sentType === "rent" || sentType === "mixed") ? sentAmount : 0),
      water: parsed.data.waterAmount || whole("water"),
      power: parsed.data.powerAmount || whole("power"),
      penalty: parsed.data.penaltyAmount || whole("penalty"),
      deposit: parsed.data.depositAmount || whole("deposit"),
    };
    const splitTotal =
      Math.round(
        (split.rent + split.water + split.power + split.penalty + split.deposit) * 100
      ) / 100;
    // "Other" money has no breakdown column of its own: the whole amount is other.
    if (!(parsed.data.chargeType === "other" && splitTotal === 0) && Math.abs(splitTotal - parsed.data.amount) > 1) {
      return Response.json(
        {
          error: `The charge split (${splitTotal.toFixed(2)}) must add up to the payment amount (${parsed.data.amount.toFixed(2)}).`,
          code: "SPLIT_MISMATCH",
        },
        { status: 400 }
      );
    }
    const chargeType =
      parsed.data.chargeType ??
      (split.water > 0 && split.power > 0
        ? "mixed"
        : split.water > 0
          ? "water"
          : split.power > 0
            ? "power"
            : split.penalty > 0
              ? "penalty"
              : split.deposit > 0 && split.rent === 0
                ? "deposit"
                : split.deposit > 0
                  ? "mixed"
                  : "rent");

    const result = await withDatabaseReady(async () => {
      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, parsed.data.tenantId))
        .limit(1);

      if (!tenant) {
        return { error: "Selected tenant does not exist", status: 404 as const };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, tenant.plotId))
        .limit(1);
      if (!plot) {
        return { error: "Plot not found", status: 404 as const };
      }

      const agErr = assertSameAgency(actor, plot.agencyId, "tenant payment");
      if (agErr) return { response: agErr };

      // Per-plot agent restriction: a field agent may only work plots the CEO
      // has left open to them (or explicitly granted).
      const plotScopeErr = assertPlotScope(actor, plot, "record a payment for this plot");
      if (plotScopeErr) return { response: plotScopeErr };

      if (mpesaCode) {
        const [existingCode] = await db
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.agencyId, plot.agencyId),
              eq(payments.mpesaCode, mpesaCode),
              // A voided entry frees its code for a corrected one.
              ne(payments.approvalStage, "voided")
            )
          )
          .limit(1);

        if (existingCode) {
          return {
            error: `Duplicate blocked: M-Pesa transaction code ${mpesaCode} has already been posted to the ledger.`,
            status: 409 as const,
          };
        }
      }

      if (rawMessageHash) {
        const [existingHash] = await db
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.agencyId, plot.agencyId),
              eq(payments.rawMessageHash, rawMessageHash),
              ne(payments.approvalStage, "voided")
            )
          )
          .limit(1);

        if (existingHash) {
          return {
            error:
              "Duplicate blocked: This exact M-Pesa confirmation message has already been posted.",
            status: 409 as const,
          };
        }
      }

      /**
       * Maker-Checker: a field agent never posts to the live ledger. The exact
       * request is parked for the CEO; balances, receipts and WhatsApp dispatch
       * only happen when the CEO approves.
       */
      if (isFieldAgent(actor)) {
        const staged = await stageApproval({
          actor,
          kind: "payment",
          source: "/api/payments",
          payload: { ...parsed.data },
          summary: `${formatKES(Number(parsed.data.amount) || 0)} ${
            parsed.data.paymentMethod
          }${mpesaCode ? ` ${mpesaCode}` : ""} for ${tenant.fullName} — ${plot.name} Unit ${
            tenant.unitNumber
          }, period ${billingPeriod}.`,
          plotId: plot.id,
          tenantId: tenant.id,
        });
        return { staged };
      }

      const id = `pay-${crypto.randomUUID().slice(0, 12)}`;
      const now = new Date();
      const [created] = await db
        .insert(payments)
        .values({
          id,
          agencyId: plot.agencyId,
          plotId: tenant.plotId,
          tenantId: tenant.id,
          amount: parsed.data.amount,
          mpesaCode,
          rawMessageHash,
          paymentMethod: parsed.data.paymentMethod,
          paymentDate,
          billingPeriod,
          notes: sanitizeMultilineText(parsed.data.notes, 1000),
          stageReceiptJson: encodeTransactionMeta({
            rawSms: sanitizeMultilineText(parsed.data.rawMessage, 2000),
            transactionTime: parsed.data.transactionTime,
            transactionAt: parsed.data.transactionAt,
            payerName: parsed.data.payerName,
            payerPhone: parsed.data.payerPhone,
          }),
          paymentMode,
          receivingMode,
          chargeType,
          rentAmount: split.rent,
          waterAmount: split.water,
          powerAmount: split.power,
          penaltyAmount: split.penalty,
          depositAmount: split.deposit,
          whatsappReceiptStatus: "pending",
          // Direct entry by an owner/office manager: they are both maker and
          // checker, so the audit stamp records the same person twice.
          createdByUserId: actor.userId || "",
          createdByName: actor.actorName || "Agency Admin",
          approvedByUserId: actor.userId || "",
          approvedByName: actor.actorName || "Agency Admin",
          approvalStatus: "approved",
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      // Signed receipt: snapshot the agent's signature the moment it is approved.
      await stampApprovedPayment({
        agencyId: plot.agencyId,
        paymentId: created.id,
        approvedByRole: actor.staffRole || actor.role,
      }).catch(() => null);

      // A water payment deducts from the tenant's water balance (the netting
      // in water-balance.ts reads `water_amount` on every payment row, so the
      // deduction is immediate on the next load, and any remainder still owed
      // carries forward as next month's arrears B/F when the next bill is
      // charged). Once the water account is clear, open water reminders are
      // settled so the arrears list cannot go stale.
      let waterBalance: { due: number; credit: number } | null = null;
      let settledWaterReminders = 0;
      if (split.water > 0) {
        const paidWater =
          (await loadWaterPaid(plot.agencyId, [tenant.id])).get(tenant.id) ?? 0;
        const net = netWater(tenant, paidWater);
        waterBalance = { due: net.due, credit: net.credit };
        if (net.due <= 0) {
          const cleared = await db
            .update(waterReminders)
            .set({ status: "settled", settledAt: now, updatedAt: now })
            .where(
              and(
                eq(waterReminders.tenantId, tenant.id),
                eq(waterReminders.status, "sent")
              )
            )
            .returning({ id: waterReminders.id });
          settledWaterReminders = cleared.length;
        }
      }

      await writeAuditLog({
        agencyId: plot.agencyId,
        actor,
        action: split.water > 0 && split.water >= split.rent && split.rent === 0
          ? "water_payment_recorded"
          : "payment_recorded_manually",
        entityType: "payment",
        entityId: created.id,
        summary: `Recorded KES ${Number(parsed.data.amount).toLocaleString()} (${parsed.data.paymentMethod}${mpesaCode ? `, ${mpesaCode}` : ""}) for ${tenant.fullName} — ${plot.name} Unit ${tenant.unitNumber}, period ${billingPeriod}${chargeType !== "rent" ? `, ${chargeType}` : ""}${waterBalance ? `, water balance after: ${waterBalance.due}` : ""}.`,
        after: {
          amount: parsed.data.amount,
          mpesaCode,
          paymentMethod: parsed.data.paymentMethod,
          paymentDate,
          billingPeriod,
          tenantId: tenant.id,
          chargeType,
          rentAmount: split.rent,
          waterAmount: split.water,
          depositAmount: split.deposit,
          waterBalanceAfter: waterBalance?.due ?? null,
          waterCreditAfter: waterBalance?.credit ?? null,
          settledWaterReminders,
        },
      });

      const whatsappDelivery = await dispatchWhatsAppReceipt({
        paymentId: created.id,
        mode: "auto",
        actorRole: "admin",
        actorName: "Payment Ledger",
      }).catch(() => null);

      const [finalPayment] = await db
        .select()
        .from(payments)
        .where(eq(payments.id, created.id))
        .limit(1);

      return {
        payment: finalPayment ?? created,
        whatsappDelivery,
        waterBalance,
        settledWaterReminders,
        status: 201 as const,
      };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    if ("staged" in result && result.staged) {
      return stagedResponse(result.staged);
    }

    return Response.json(
      {
        payment: result.payment,
        whatsappDelivery: result.whatsappDelivery,
        waterBalance: result.waterBalance,
        settledWaterReminders: result.settledWaterReminders,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("[POST /api/payments] Error:", error);
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to record payment",
      },
      { status: 500 }
    );
  }
}
