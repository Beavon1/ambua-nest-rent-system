import { NextRequest } from "next/server";
import { db } from "@/db";
import { plots, tenants, waterReminders } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import crypto from "crypto";
import { z } from "zod";
import {
  assertPlotScope,
  isPlotAccessibleByActor,
  requireRoles,
  requireActorScope,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { writeAuditLog } from "@/lib/audit";
import { withNetWater } from "@/lib/water-balance";
import { getCurrentPeriod } from "@/lib/format";
import {
  buildWaterReminderMessage,
  buildWaterTemplateParameters,
  paybillForReminder,
  type WaterPaybillDetails,
  defaultWaterDueDate,
  matchesPlotFilter,
  selectWaterReminderCandidates,
  waterTemplateName,
  waterTotalDue,
  WATER_REMINDER_TYPES,
  WATER_REMINDER_LABELS,
} from "@/lib/water-billing";
import { sendWindowedWhatsApp } from "@/lib/whatsapp-delivery";
import { logQueuedWhatsAppMessage } from "@/lib/whatsapp-send";
import { loadAgencyLetterhead } from "@/lib/evictions-server";

export const dynamic = "force-dynamic";

const postSchema = z.object({
  mode: z.enum(["single", "bulk"]).optional().default("single"),
  reminderType: z
    .enum(WATER_REMINDER_TYPES as [string, ...string[]])
    .optional()
    .default("new_bill"),
  tenantId: z.string().trim().max(120).optional().default(""),
  plotId: z.string().trim().max(120).optional().default(""),
  /** Loose filter such as "Chinese" for BENOM CHINESE. */
  propertyName: z.string().trim().max(120).optional().default(""),
  billingMonth: z.string().trim().max(20).optional().default(""),
  dueDate: z.string().trim().max(20).optional().default(""),
  currentBillAmount: z.coerce.number().min(0).max(10000000).optional(),
  arrearsAmount: z.coerce.number().min(0).max(10000000).optional(),
  deliveryChannel: z.enum(["whatsapp", "copied"]).optional().default("whatsapp"),
  /** false = build + log the message without calling Meta. */
  sendWhatsApp: z.boolean().optional(),
});

/** GET /api/water-reminders — reminder history for the actor's scope. */
export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const scopeErr = requireActorScope(actor);
    if (scopeErr) return scopeErr;

    const params = request.nextUrl.searchParams;
    const tenantFilter = (params.get("tenantId") ?? "").trim();
    const plotFilter = (params.get("plotId") ?? "").trim();
    const limit = Math.min(
      200,
      Math.max(1, Number(params.get("limit") ?? 50) || 50)
    );

    const payload = await withDatabaseReady(async () => {
      const agencyPlots = await db
        .select()
        .from(plots)
        .where(eq(plots.agencyId, actor.agencyId));
      const accessible = agencyPlots.filter((plot) =>
        isPlotAccessibleByActor(actor, plot)
      );
      const plotMap = new Map(accessible.map((plot) => [plot.id, plot]));
      if (plotMap.size === 0) return { reminders: [], counts: { sent: 0, settled: 0 } };

      const rows = await db
        .select()
        .from(waterReminders)
        .where(
          and(
            eq(waterReminders.agencyId, actor.agencyId),
            inArray(waterReminders.plotId, Array.from(plotMap.keys())),
            // Meter snapshots filed from portal links are submissions, not
            // reminders — they surface in the caretaker submissions view.
            ne(waterReminders.status, "meter_snapshot")
          )
        )
        .orderBy(desc(waterReminders.createdAt))
        .limit(limit);

      let scoped = rows;
      if (actor.role === "tenant") {
        scoped = scoped.filter(
          (row) => Boolean(actor.tenantId) && row.tenantId === actor.tenantId
        );
      }
      if (tenantFilter && actor.role !== "tenant") {
        scoped = scoped.filter((row) => row.tenantId === tenantFilter);
      }
      if (plotFilter) {
        scoped = scoped.filter((row) => row.plotId === plotFilter);
      }

      const tenantIds = Array.from(new Set(scoped.map((row) => row.tenantId)));
      const tenantRows = tenantIds.length
        ? await db
            .select({
              id: tenants.id,
              fullName: tenants.fullName,
              unitNumber: tenants.unitNumber,
              phone: tenants.phone,
            })
            .from(tenants)
            .where(inArray(tenants.id, tenantIds))
        : [];
      const tenantMap = new Map(tenantRows.map((tenant) => [tenant.id, tenant]));

      return {
        reminders: scoped.map((row) => ({
          ...row,
          tenantName: tenantMap.get(row.tenantId)?.fullName ?? "Unknown tenant",
          tenantPhone: tenantMap.get(row.tenantId)?.phone ?? "",
          unitNumber: row.unitNumber || tenantMap.get(row.tenantId)?.unitNumber || "",
          plotName: plotMap.get(row.plotId)?.name ?? "Unknown plot",
          reminderTypeLabel:
            WATER_REMINDER_LABELS[
              (row.reminderType as keyof typeof WATER_REMINDER_LABELS) ?? "new_bill"
            ] ?? row.reminderType,
        })),
        counts: {
          sent: scoped.filter((row) => row.status === "sent").length,
          settled: scoped.filter((row) => row.status === "settled").length,
        },
      };
    });

    return Response.json(payload);
  } catch (error) {
    console.error("[GET /api/water-reminders] Error:", error);
    return Response.json(
      { error: "Failed to load water reminders" },
      { status: 500 }
    );
  }
}

interface ReminderResult {
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  plotId: string;
  plotName: string;
  reminderId: string;
  channel: "whatsapp" | "copied";
  delivery: "sent" | "queued" | "failed";
  fallbackReason: string;
  waLinkTo: string;
  error: string;
  message: string;
  totalWaterDue: number;
  /** Paybill the tenant was told to pay into, and where it came from. */
  paybill: WaterPaybillDetails;
}

/** POST /api/water-reminders — send one reminder, or a whole property in bulk. */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body as Record<string, unknown>)
    );

    const denied = requireRoles(
      actor,
      ["admin", "landlord", "caretaker"],
      "send water bill reminders"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = postSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid reminder payload" },
        { status: 400 }
      );
    }
    const input = parsed.data;

    if (input.mode === "single" && !input.tenantId) {
      return Response.json(
        { error: "tenantId is required for a single reminder." },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const agencyPlots = await db
        .select()
        .from(plots)
        .where(eq(plots.agencyId, actor.agencyId));
      const accessible = agencyPlots.filter((plot) =>
        isPlotAccessibleByActor(actor, plot)
      );
      if (accessible.length === 0) {
        return { error: "No plots are assigned to this session.", status: 403 as const };
      }
      const accessibleIds = new Set(accessible.map((plot) => plot.id));
      const plotMap = new Map(accessible.map((plot) => [plot.id, plot]));

      const letterhead = await loadAgencyLetterhead(actor.agencyId);

      // ---- pick the tenants -------------------------------------------------
      const tenantRows = await db
        .select()
        .from(tenants)
        .where(
          and(
            eq(tenants.agencyId, actor.agencyId),
            inArray(tenants.plotId, Array.from(accessibleIds))
          )
        );

      let targets = tenantRows.filter(
        (tenant) =>
          tenant.plotId && accessibleIds.has(tenant.plotId) && tenant.status !== "vacated"
      );

      if (input.mode === "single") {
        targets = targets.filter((tenant) => tenant.id === input.tenantId);
        if (targets.length === 0) {
          return {
            error: "Selected tenant not found in your scope",
            status: 404 as const,
          };
        }
        const scopeErr = assertPlotScope(
          actor,
          plotMap.get(targets[0].plotId)!,
          "send water reminders for this plot"
        );
        if (scopeErr) return { response: scopeErr };
      } else {
        if (input.plotId || input.propertyName) {
          targets = targets.filter((tenant) => {
            const plot = plotMap.get(tenant.plotId);
            if (!plot) return false;
            return matchesPlotFilter(plot, {
              plotId: input.plotId,
              propertyName: input.propertyName,
            });
          });
          if (targets.length === 0) {
            const chosen = input.plotId ? plotMap.get(input.plotId) : undefined;
            if (input.plotId && !chosen) {
              return {
                error: "That property is outside your assigned scope.",
                status: 403 as const,
              };
            }
            return {
              error: "No tenants match that property filter.",
              status: 404 as const,
            };
          }
        }
        targets = selectWaterReminderCandidates(
          (await withNetWater(actor.agencyId, targets)).map((tenant) => ({
            ...tenant,
            currentWaterBill: Number(tenant.currentWaterBill) || 0,
            waterArrears: Number(tenant.waterArrears) || 0,
            fullName: tenant.fullName,
            unitNumber: tenant.unitNumber,
            plotName: plotMap.get(tenant.plotId)?.name ?? "",
          }))
        );

        if (targets.length === 0) {
          return {
            error:
              "Every tenant in that property has a zero water balance — nothing to remind them about.",
            status: 409 as const,
          };
        }
      }

      targets = await withNetWater(actor.agencyId, targets);

      // ---- send -------------------------------------------------------------
      const reminderType = input.reminderType as "new_bill" | "unsettled_arrears";
      const channel = input.deliveryChannel;
      const callMeta = input.sendWhatsApp ?? channel === "whatsapp";
      const results: ReminderResult[] = [];

      for (const tenant of targets) {
        const plot = plotMap.get(tenant.plotId);
        if (!plot) continue;

        const singleTarget = input.mode === "single";
        const currentBill = Math.max(
          0,
          singleTarget && input.currentBillAmount !== undefined
            ? input.currentBillAmount
            : Number(tenant.currentWaterBill) || 0
        );
        const arrears = Math.max(
          0,
          singleTarget && input.arrearsAmount !== undefined
            ? input.arrearsAmount
            : Number(tenant.waterArrears) || 0
        );
        const billingMonth =
          input.billingMonth ||
          tenant.waterBillingMonth ||
          getCurrentPeriod();
        const dueDate = input.dueDate || defaultWaterDueDate(billingMonth);

        // One payload feeds the message text, the template variables and the
        // response, so the paybill a tenant is told about is always the one the
        // UI showed before sending.
        const reminderPayload = {
          reminderType,
          tenantName: tenant.fullName,
          unitNumber: tenant.unitNumber,
          plotName: plot.name,
          billingMonth,
          currentBill,
          arrears,
          dueDate,
          paybillBusinessNo: plot.waterPaybillBusinessNo,
          paybillAccountNo: plot.waterPaybillAccountNo,
          tenantAccountNo: tenant.waterAccountNo,
          paybillNumber: letterhead.paybillNumber,
          agencyName: letterhead.agencyName,
          agencyPhone: letterhead.agentPhone,
        };
        const paybill = paybillForReminder(reminderPayload);
        const message = buildWaterReminderMessage(reminderPayload);

        let delivery: "sent" | "queued" | "failed" = "queued";
        let waMessageId = "";
        let error = "";
        let fallbackReason = "";
        let waLinkTo = "";

        if (channel === "copied") {
          // Kept in the delivery log too: it is still an outbound contact.
          await logQueuedWhatsAppMessage({
            agencyId: actor.agencyId,
            to: tenant.phone,
            body: message,
            relatedType: "reminder",
            relatedId: tenant.id,
            templateName: "water_bill_copied",
          });
          delivery = "queued";
        } else if (!callMeta) {
          const logId = await logQueuedWhatsAppMessage({
            agencyId: actor.agencyId,
            to: tenant.phone,
            body: message,
            relatedType: "reminder",
            relatedId: tenant.id,
          });
          delivery = logId ? "queued" : "failed";
        } else {
          const windowed = await sendWindowedWhatsApp({
            agencyId: actor.agencyId,
            to: tenant.phone,
            body: message,
            template: {
              name: waterTemplateName(),
              language: "en",
              parameters: buildWaterTemplateParameters(reminderPayload),
            },
            relatedType: "reminder",
            relatedId: tenant.id,
          });
          delivery =
            windowed.status === "sent"
              ? "sent"
              : windowed.status === "queued"
              ? "queued"
              : "failed";
          waMessageId = windowed.waMessageId;
          error = windowed.error;
          fallbackReason = windowed.fallbackReason;
          waLinkTo = windowed.waLinkTo;
        }

        const reminderId = `wtr-${crypto.randomUUID().slice(0, 12)}`;
        await db.insert(waterReminders).values({
          id: reminderId,
          agencyId: actor.agencyId,
          tenantId: tenant.id,
          plotId: tenant.plotId,
          unitNumber: tenant.unitNumber,
          reminderType,
          billingMonth,
          currentBillAmount: currentBill,
          arrearsAmount: arrears,
          totalWaterDue: waterTotalDue(currentBill, arrears),
          deliveryChannel: channel,
          whatsappMessageId: waMessageId,
          messageBody: message,
          status: "sent",
          sentAt: new Date(),
          createdBy: actor.actorName || actor.role,
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        results.push({
          tenantId: tenant.id,
          tenantName: tenant.fullName,
          unitNumber: tenant.unitNumber,
          plotId: tenant.plotId,
          plotName: plot.name,
          reminderId,
          channel,
          delivery,
          fallbackReason,
          waLinkTo: waLinkTo || "",
          error,
          message,
          totalWaterDue: waterTotalDue(currentBill, arrears),
          paybill,
        });
      }

      const summary = {
        total: results.length,
        sent: results.filter((row) => row.delivery === "sent").length,
        queued: results.filter((row) => row.delivery === "queued").length,
        failed: results.filter((row) => row.delivery === "failed").length,
      };

      const totalDue = results.reduce((sum, row) => sum + row.totalWaterDue, 0);

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action:
          input.mode === "bulk"
            ? "water_reminders_bulk_sent"
            : "water_reminder_sent",
        entityType: "water_reminder",
        entityId:
          input.mode === "bulk" ? (input.plotId || input.propertyName || "all") : results[0]?.reminderId ?? "",
        summary:
          input.mode === "bulk"
            ? `Sent ${summary.total} water ${reminderType === "unsettled_arrears" ? "arrears" : "bill"} reminder(s) for ${input.plotId ? plotMap.get(input.plotId)?.name ?? input.plotId : input.propertyName || "all accessible plots"} — ${summary.sent} delivered, ${summary.queued} queued, ${summary.failed} failed`
            : `Sent water ${reminderType === "unsettled_arrears" ? "arrears" : "bill"} reminder to ${results[0]?.tenantName ?? "tenant"} (Unit ${results[0]?.unitNumber ?? "—"}) via ${channel}`,
        after: {
          reminderType,
          channel,
          billingMonth: input.billingMonth || undefined,
          totalDue,
          summary,
          paybill: results[0]?.paybill,
        },
        metadata: {
          mode: input.mode,
          plotId: input.plotId || undefined,
          propertyName: input.propertyName || undefined,
          tenantIds: results.map((row) => row.tenantId),
          delivery: results.map((row) => ({
            tenantId: row.tenantId,
            delivery: row.delivery,
            fallbackReason: row.fallbackReason || undefined,
          })),
        },
      });

      return {
        ok: summary.failed === 0,
        mode: input.mode,
        reminderType,
        channel,
        summary,
        results,
      };
    });

    if ("response" in result) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json(result, { status: 201 });
  } catch (error) {
    console.error("[POST /api/water-reminders] Error:", error);
    return Response.json(
      { error: "Failed to send water reminders" },
      { status: 500 }
    );
  }
}
