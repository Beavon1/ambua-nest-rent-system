import { NextRequest } from "next/server";
import { db } from "@/db";
import { agencies, reminderRuns, reminderSchedules } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";

import { requireLedgerAdmin } from "@/lib/payment-route-guard";
import { writeAuditLog } from "@/lib/audit";
import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const updateScheduleSchema = z.object({
  agencyId: z.string().trim().optional(),
  enabled: z.boolean().optional(),
  sendLastDay: z.boolean().optional(),
  sendDay5: z.boolean().optional(),
  sendDay10: z.boolean().optional(),
  stopWhenPaid: z.boolean().optional(),
  defaultChannel: z.enum(["whatsapp", "sms", "log"]).optional(),
  templateLastDay: z.string().trim().min(10).max(2000).optional(),
  templateDay5: z.string().trim().min(10).max(2000).optional(),
  templateDay10: z.string().trim().min(10).max(2000).optional(),
  ladderEnabled: z.boolean().optional(),
  rentDueDay: z.number().int().min(1).max(31).optional(),
  preDueEnabled: z.boolean().optional(),
  preDueDays: z.number().int().min(1).max(14).optional(),
  overdueEnabled: z.boolean().optional(),
  overdueDays: z.number().int().min(1).max(25).optional(),
  autoLockoutEnabled: z.boolean().optional(),
  lockoutDays: z.number().int().min(1).max(25).optional(),
  lockoutPenalty: z.number().min(0).max(100_000).optional(),
});

const LADDER_FIELDS = new Set([
  "ladderEnabled",
  "rentDueDay",
  "preDueEnabled",
  "preDueDays",
  "overdueEnabled",
  "overdueDays",
  "autoLockoutEnabled",
  "lockoutDays",
  "lockoutPenalty",
]);

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(
      actor,
      ["admin"],
      "view the agency reminder schedule"
    );
    if (denied) return denied;

    const data = await withDatabaseReady(async () => {
      void agencies;
      const targetAgencyId = actor.agencyId;

      const [schedule] = await db
        .select()
        .from(reminderSchedules)
        .where(eq(reminderSchedules.agencyId, targetAgencyId))
        .limit(1);

      const runs = await db
        .select()
        .from(reminderRuns)
        .where(eq(reminderRuns.agencyId, targetAgencyId))
        .orderBy(desc(reminderRuns.createdAt))
        .limit(30);

      return { schedule: schedule ?? null, runs };
    });

    return Response.json(data);
  } catch (error) {
    console.error("[GET /api/reminders] Error:", error);
    return Response.json(
      { error: "Failed to load reminder schedule" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );
    const denied = requireRoles(
      actor,
      ["admin"],
      "configure automated rent reminder schedules"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = updateScheduleSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid schedule settings" },
        { status: 400 }
      );
    }

    if (Object.keys(parsed.data).some((key) => LADDER_FIELDS.has(key))) {
      const ladderDenied = await requireLedgerAdmin(actor, "change the reminder ladder");
      if (ladderDenied) return ladderDenied;
    }

    const { agencyId: _ignored, ...patch } = parsed.data;
    void _ignored;

    const updated = await withDatabaseReady(async () => {
      const targetAgencyId = actor.agencyId;

      const [existing] = await db
        .select()
        .from(reminderSchedules)
        .where(eq(reminderSchedules.agencyId, targetAgencyId))
        .limit(1);

      if (!existing) {
        const [inserted] = await db
          .insert(reminderSchedules)
          .values({
            id: `rem-sched-${targetAgencyId}`,
            agencyId: targetAgencyId,
            ...patch,
            updatedAt: new Date(),
          })
          .returning();
        return inserted;
      }

      const [row] = await db
        .update(reminderSchedules)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(reminderSchedules.id, existing.id))
        .returning();
      return row;
    });

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "reminder_schedule.updated",
      entityType: "reminder_schedule",
      entityId: updated.id,
      summary: `Changed reminder settings: ${Object.keys(patch).join(", ")}.`,
      after: patch,
    });
    return Response.json({ schedule: updated });
  } catch (error) {
    console.error("[PATCH /api/reminders] Error:", error);
    return Response.json(
      { error: "Failed to update reminder schedule" },
      { status: 500 }
    );
  }
}
