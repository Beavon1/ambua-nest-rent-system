/**
 * Automatic rent reminders and lockout protection.
 *
 *   pre_due  → `preDueDays` before the due date   (rent_due_reminder)
 *   overdue  → `overdueDays` after the due date   (rent_arrears_notice)
 *   lockout  → `lockoutDays` after the due date   (+penalty on the ledger)
 *
 * The due date is each plot's own rent due day, or the agency default.
 *
 * Every step runs at most once per tenant and month: the unique row in
 * `rent_ladder_events` is claimed before anything is sent or charged. A step is
 * only taken within a few days of its date, so switching the ladder on late in
 * the month never sends old reminders or charges old penalties.
 */
import crypto from "crypto";
import { and, eq, inArray, lt } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  plots,
  reminderSchedules,
  rentLadderEvents,
  systemNotifications,
  tenantMessages,
  tenants,
} from "@/db/schema";
import { writeAuditLog } from "./audit";
import { formatKES, formatPeriodLabel, formatShortDate } from "./format";
import { payToLabel } from "./pay-to";
import { addDays, dayOfMonth, resolvePlotTerms, type PlotTerms } from "./plot-terms";
import { normalizeKenyanPhone } from "./phone";
import { eatDateISO } from "./time-eat";
import type { TenantLedgerItem } from "./types";
import { getWorkspacePayload } from "./workspace-server";
import { sendWindowedWhatsApp } from "./whatsapp-delivery";
import { RENT_ARREARS_COPY, RENT_DUE_COPY, fillTemplate } from "./whatsapp-template-copy";

export type LadderStep = "pre_due" | "overdue" | "lockout";
type Schedule = typeof reminderSchedules.$inferSelect;

/** Days after its date during which a missed step is still taken. */
const CATCH_UP_DAYS = 3;
const RETRY_FAILED_AFTER_MS = 20 * 60 * 60 * 1000;

function shiftMonth(period: string, delta: number): string {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + delta, 1)).toISOString().slice(0, 7);
}

export type LadderRules = Pick<
  Schedule,
  | "preDueEnabled"
  | "preDueDays"
  | "overdueEnabled"
  | "overdueDays"
  | "autoLockoutEnabled"
  | "lockoutDays"
>;

/** Steps to take on `today` for one due day, across the neighbouring months. Pure. */
export function dueSteps(
  rules: LadderRules,
  terms: Pick<PlotTerms, "rentDueDay" | "rentGraceDays">,
  today: string
): Array<{ period: string; step: LadderStep; dueDate: string }> {
  const steps: Array<{ period: string; step: LadderStep; dueDate: string }> = [];
  for (const delta of [-1, 0, 1]) {
    const period = shiftMonth(today.slice(0, 7), delta);
    const dueDate = dayOfMonth(period, terms.rentDueDay);
    const within = (from: string, to: string) => today >= from && today <= to;
    if (rules.preDueEnabled && within(addDays(dueDate, -rules.preDueDays), dueDate)) {
      steps.push({ period, step: "pre_due", dueDate });
    }
    // Rent is not in arrears during the grace days, so neither step falls in them.
    const firstLateDay = terms.rentGraceDays + 1;
    const overdueOn = addDays(dueDate, Math.max(rules.overdueDays, firstLateDay));
    if (rules.overdueEnabled && within(overdueOn, addDays(overdueOn, CATCH_UP_DAYS))) {
      steps.push({ period, step: "overdue", dueDate });
    }
    const lockoutOn = addDays(dueDate, Math.max(rules.lockoutDays, firstLateDay));
    if (rules.autoLockoutEnabled && within(lockoutOn, addDays(lockoutOn, CATCH_UP_DAYS))) {
      steps.push({ period, step: "lockout", dueDate });
    }
  }
  return steps;
}

/** Takes the one slot for this tenant, month and step; null when already taken. */
async function claimStep(
  agencyId: string,
  tenantId: string,
  billingPeriod: string,
  step: LadderStep
): Promise<string | null> {
  const id = `rle-${crypto.randomUUID().slice(0, 12)}`;
  const [created] = await db
    .insert(rentLadderEvents)
    .values({ id, agencyId, tenantId, billingPeriod, step })
    .onConflictDoNothing()
    .returning({ id: rentLadderEvents.id });
  if (created) return created.id;
  // A message WhatsApp refused may be tried again the next day.
  const [retried] = await db
    .update(rentLadderEvents)
    .set({ status: "sending", detail: "", createdAt: new Date() })
    .where(
      and(
        eq(rentLadderEvents.agencyId, agencyId),
        eq(rentLadderEvents.tenantId, tenantId),
        eq(rentLadderEvents.billingPeriod, billingPeriod),
        eq(rentLadderEvents.step, step),
        eq(rentLadderEvents.status, "failed"),
        lt(rentLadderEvents.createdAt, new Date(Date.now() - RETRY_FAILED_AFTER_MS))
      )
    )
    .returning({ id: rentLadderEvents.id });
  return retried?.id ?? null;
}

const finishStep = (id: string, status: "sent" | "failed" | "applied", detail = "") =>
  db
    .update(rentLadderEvents)
    .set({ status, detail: detail.slice(0, 400) })
    .where(eq(rentLadderEvents.id, id));

export interface LadderSummary {
  sent: number;
  failed: number;
  lockouts: number;
  skippedPlan: number;
  /** First delivery error, shown to the admin who pressed "Run now". */
  error: string;
}

async function sendReminder(input: {
  agencyId: string;
  tenant: TenantLedgerItem;
  step: "pre_due" | "overdue";
  period: string;
  dueDate: string;
  payTo: string;
}): Promise<{ ok: boolean; error: string }> {
  const { tenant, step } = input;
  const phone = normalizeKenyanPhone(tenant.phone);
  if (!phone) return { ok: false, error: "No valid phone number on the tenant record." };
  const amount = formatKES(tenant.payable.total);
  const month = formatPeriodLabel(input.period);
  const due = formatShortDate(input.dueDate);
  const parameters =
    step === "pre_due"
      ? [tenant.fullName, month, tenant.plotName, tenant.unitNumber, amount, due, input.payTo, tenant.unitNumber]
      : [tenant.fullName, tenant.plotName, tenant.unitNumber, month, due, amount, input.payTo, tenant.unitNumber];
  const copy = step === "pre_due" ? RENT_DUE_COPY : RENT_ARREARS_COPY;
  const body = fillTemplate(copy, parameters);
  const result = await sendWindowedWhatsApp({
    agencyId: input.agencyId,
    to: phone,
    body,
    template: {
      name: process.env[copy.env]?.trim() || copy.name,
      language: "en",
      parameters,
    },
    relatedType: "reminder",
    relatedId: `${tenant.id}:${input.period}:${step}`,
  });
  if (result.status !== "sent") {
    return { ok: false, error: result.error || "WhatsApp is not connected for this agency." };
  }
  await db.insert(tenantMessages).values({
    id: `msg-lad-${crypto.randomUUID().slice(0, 10)}`,
    plotId: tenant.plotId,
    tenantId: tenant.id,
    messageType: "reminder",
    channel: "whatsapp",
    billingPeriod: input.period,
    subject: step === "pre_due" ? `Rent due ${due}` : `Overdue rent, ${month}`,
    body,
    recipientPhone: tenant.phone,
  });
  return { ok: true, error: "" };
}

async function applyLockout(
  agencyId: string,
  tenant: TenantLedgerItem,
  period: string,
  penalty: number
): Promise<boolean> {
  // Re-checked in the update itself: a plan or manual lockout may be newer.
  const [row] = await db
    .update(tenants)
    .set({ lockoutActive: true, lockoutPenaltyDue: penalty, updatedAt: new Date() })
    .where(
      and(
        eq(tenants.id, tenant.id),
        inArray(tenants.status, ["active", "notice"]),
        eq(tenants.lockoutActive, false),
        eq(tenants.paymentPlanActive, false)
      )
    )
    .returning({ id: tenants.id });
  if (!row) return false;
  const summary = `Automatic lockout penalty of ${formatKES(penalty)} on ${tenant.plotName} Unit ${tenant.unitNumber} (${tenant.fullName}) for unpaid ${formatPeriodLabel(period)} rent.`;
  await writeAuditLog({
    agencyId,
    actorRole: "system",
    actorName: "Reminder ladder",
    action: "unit_lockout_applied",
    entityType: "tenant",
    entityId: tenant.id,
    summary,
    metadata: { period, penalty, automatic: true },
  });
  await db.insert(systemNotifications).values({
    id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
    agencyId,
    recipientRole: "agent",
    category: "reminder",
    title: "Automatic lockout penalty applied",
    message: summary,
    relatedId: tenant.id,
  });
  return true;
}

export async function runAgencyLadder(agencyId: string, now = new Date()): Promise<LadderSummary> {
  const summary: LadderSummary = { sent: 0, failed: 0, lockouts: 0, skippedPlan: 0, error: "" };
  const [schedule] = await db
    .select()
    .from(reminderSchedules)
    .where(eq(reminderSchedules.agencyId, agencyId))
    .limit(1);
  if (!schedule?.ladderEnabled) return summary;
  const today = eatDateISO(now);
  const [agency] = await db.select().from(agencies).where(eq(agencies.id, agencyId)).limit(1);
  const plotRows = await db.select().from(plots).where(eq(plots.agencyId, agencyId));
  const plotById = new Map(plotRows.map((plot) => [plot.id, plot]));
  // Plots with the same due day and grace share their steps.
  const groups = new Map<string, { terms: PlotTerms; plotIds: Set<string> }>();
  for (const plot of plotRows) {
    const terms = resolvePlotTerms(plot, agency);
    const key = `${terms.rentDueDay}/${terms.rentGraceDays}`;
    const group = groups.get(key) ?? { terms, plotIds: new Set<string>() };
    group.plotIds.add(plot.id);
    groups.set(key, group);
  }
  for (const { terms, plotIds } of groups.values()) {
    for (const { period, step, dueDate } of dueSteps(schedule, terms, today)) {
      const workspace = await getWorkspacePayload(period, agencyId);
      const reviewing = new Set(
        workspace.mpesaSubmissions.filter((item) => item.status === "pending_approval").map((item) => item.tenantId)
      );
      for (const tenant of workspace.tenants) {
        if (!plotIds.has(tenant.plotId)) continue;
        if (tenant.status !== "active" && tenant.status !== "notice") continue;
        if (tenant.moveInDate && tenant.moveInDate.slice(0, 10) > dueDate) continue;
        if (step === "lockout") {
          if (tenant.balanceForPeriod <= 0 || tenant.lockoutActive || reviewing.has(tenant.id)) continue;
          if (tenant.paymentPlanActive) {
            summary.skippedPlan += 1;
            continue;
          }
          const claim = await claimStep(agencyId, tenant.id, period, step);
          if (!claim) continue;
          const applied = await applyLockout(agencyId, tenant, period, schedule.lockoutPenalty);
          await finishStep(claim, "applied", applied ? "" : "Not needed any more.");
          if (applied) summary.lockouts += 1;
          continue;
        }
        if (tenant.payable.total <= 0 || (step === "overdue" && reviewing.has(tenant.id))) continue;
        const payTo = payToLabel(agency, plotById.get(tenant.plotId));
        if (!payTo) {
          summary.error ||=
            tenant.collectionMode === "direct_to_landlord"
              ? `Add the landlord's Till, Paybill or bank account on ${tenant.plotName} before sending reminders.`
              : "Add a Till or Paybill number in Settings before sending reminders.";
          continue;
        }
        const claim = await claimStep(agencyId, tenant.id, period, step);
        if (!claim) continue;
        const outcome = await sendReminder({
          agencyId,
          tenant,
          step,
          period,
          dueDate,
          payTo,
        }).catch((error) => ({
          ok: false,
          error: error instanceof Error ? error.message : "WhatsApp send failed.",
        }));
        await finishStep(claim, outcome.ok ? "sent" : "failed", outcome.error);
        if (outcome.ok) summary.sent += 1;
        else {
          summary.failed += 1;
          summary.error ||= outcome.error;
        }
      }
    }
  }
  await db
    .update(reminderSchedules)
    .set({ ladderLastRunDate: today })
    .where(eq(reminderSchedules.id, schedule.id));
  return summary;
}

let running = false;

/** Runs every agency's ladder. Nothing is sent before 08:00 or after 19:00 EAT. */
export async function runAllLadders(now = new Date()): Promise<{ agencies: number; ran: boolean }> {
  const hour = new Date(now.getTime() + 3 * 60 * 60 * 1000).getUTCHours();
  if (running || hour < 8 || hour >= 19) return { agencies: 0, ran: false };
  running = true;
  try {
    const rows = await db
      .select({ agencyId: reminderSchedules.agencyId })
      .from(reminderSchedules)
      .where(eq(reminderSchedules.ladderEnabled, true));
    for (const { agencyId } of rows) {
      await runAgencyLadder(agencyId, now).catch((error) =>
        console.error(`[rent-ladder] ${agencyId}:`, error)
      );
    }
    return { agencies: rows.length, ran: true };
  } finally {
    running = false;
  }
}
