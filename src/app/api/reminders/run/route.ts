import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  reminderRuns,
  reminderSchedules,
  systemNotifications,
  tenantMessages,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { eatDateISO } from "@/lib/time-eat";
import crypto from "crypto";
import { getWorkspacePayload } from "@/lib/workspace-server";
import { renderReminderBody, type ReminderSlot } from "@/lib/reminders";
import {
  buildSmsLink,
  buildWhatsAppLink,
  formatPeriodLabel,
  getCurrentPeriod,
} from "@/lib/format";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const runReminderSchema = z.object({
  agencyId: z.string().trim().optional(),
  billingPeriod: z.string().trim().optional(),
  scheduleSlot: z.enum(["last_day", "day_5", "day_10"]).default("day_5"),
  triggerMode: z.enum(["manual", "auto", "preview"]).default("manual"),
  dryRun: z.boolean().optional().default(false),
});

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );
    const denied = requireRoles(
      actor,
      ["admin"],
      "trigger automated rent reminder batches"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = runReminderSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid reminder run" },
        { status: 400 }
      );
    }

    const billingPeriod =
      parsed.data.billingPeriod &&
      /^\d{4}-\d{2}$/.test(parsed.data.billingPeriod)
        ? parsed.data.billingPeriod
        : getCurrentPeriod();

    const slot: ReminderSlot = parsed.data.scheduleSlot;
    const workspace = await getWorkspacePayload(billingPeriod, actor.agencyId);
    const schedule = workspace.reminderSchedule;

    // Only active/notice tenants are evaluated
    const activeTenants = workspace.tenants.filter(
      (t) => t.status === "active" || t.status === "notice"
    );

    // The 5th and 10th reminders ask for rent that is due, so a plot with a later
    // due day is left out until its own date.
    const today = eatDateISO();
    const dueTenants = activeTenants.filter(
      (t) =>
        (schedule.stopWhenPaid ? t.balanceForPeriod > 0 : true) &&
        (slot === "last_day" || t.rentDueDate <= today)
    );
    const paidSkippedTenants = activeTenants.filter(
      (t) => t.balanceForPeriod <= 0
    );

    const slotLabel =
      slot === "last_day"
        ? "Last Day of Month"
        : slot === "day_5"
        ? "5th of Month"
        : "10th of Month";

    const previews = dueTenants.map((tenant) => {
      const text = renderReminderBody(
        schedule,
        slot,
        workspace.agency,
        tenant,
        billingPeriod
      );
      return {
        tenantId: tenant.id,
        plotId: tenant.plotId,
        plotName: tenant.plotName,
        unitNumber: tenant.unitNumber,
        fullName: tenant.fullName,
        phone: tenant.phone,
        balanceForPeriod: tenant.balanceForPeriod,
        body: text,
        whatsappUrl: buildWhatsAppLink(tenant.phone, text),
        smsUrl: buildSmsLink(tenant.phone, text),
      };
    });

    if (parsed.data.dryRun || parsed.data.triggerMode === "preview") {
      return Response.json({
        ok: true,
        dryRun: true,
        billingPeriod,
        scheduleSlot: slot,
        slotLabel,
        tenantsEvaluated: activeTenants.length,
        tenantsDue: dueTenants.length,
        tenantsSkippedPaid: paidSkippedTenants.length,
        previews,
      });
    }

    // Persist actual run log + per-tenant reminder messages
    const runRecord = await withDatabaseReady(async () => {
      const now = new Date();
      for (const item of previews) {
        await db.insert(tenantMessages).values({
          id: `msg-rem-${crypto.randomUUID().slice(0, 10)}`,
          plotId: item.plotId,
          tenantId: item.tenantId,
          messageType: "reminder",
          channel: schedule.defaultChannel || "whatsapp",
          billingPeriod,
          subject: `Automated Rent Reminder (${slotLabel}) — ${formatPeriodLabel(billingPeriod)}`,
          body: item.body,
          recipientPhone: item.phone,
        });
      }

      const summary = `${slotLabel} run for ${formatPeriodLabel(billingPeriod)}: ${previews.length} due tenant reminder${previews.length === 1 ? "" : "s"} dispatched/logged · ${paidSkippedTenants.length} paid tenant${paidSkippedTenants.length === 1 ? "" : "s"} automatically stopped/skipped.`;

      const [run] = await db
        .insert(reminderRuns)
        .values({
          id: `rrun-${crypto.randomUUID().slice(0, 10)}`,
          agencyId: workspace.agency.id,
          billingPeriod,
          scheduleSlot: slot,
          triggerMode: parsed.data.triggerMode,
          tenantsEvaluated: activeTenants.length,
          tenantsDue: previews.length,
          tenantsSkippedPaid: paidSkippedTenants.length,
          messagesLogged: previews.length,
          summary,
        })
        .returning();

      await db
        .update(reminderSchedules)
        .set({
          lastRunAt: now.toISOString(),
          lastRunSlot: slot,
          updatedAt: now,
        })
        .where(eq(reminderSchedules.agencyId, workspace.agency.id));

      await db.insert(systemNotifications).values({
        id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
        agencyId: workspace.agency.id,
        recipientRole: "agent",
        category: "reminder",
        title: `Rent Reminder Batch Completed (${slotLabel})`,
        message: summary,
        relatedId: run.id,
      });

      return run;
    });

    return Response.json({
      ok: true,
      dryRun: false,
      run: runRecord,
      previews,
    });
  } catch (error) {
    console.error("[POST /api/reminders/run] Error:", error);
    return Response.json(
      { error: "Failed to run rent reminders" },
      { status: 500 }
    );
  }
}
