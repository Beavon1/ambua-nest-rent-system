import { NextRequest } from "next/server";
import { db } from "@/db";
import { plots, tenantMessages, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { logQueuedWhatsAppMessage } from "@/lib/whatsapp-send";
import { writeAuditLog } from "@/lib/audit";
import { phoneForStorage } from "@/lib/phone";
import {
  assertPlotScope,
  isPlotAccessibleByActor,
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const createMessageSchema = z.object({
  tenantId: z.string().trim().min(1, "Tenant is required"),
  messageType: z.enum(["reminder", "thank_you", "custom"]).default("reminder"),
  channel: z.enum(["whatsapp", "sms", "copy", "log"]).default("whatsapp"),
  billingPeriod: z.string().trim().max(20).optional().default(""),
  subject: z.string().trim().max(200).optional().default(""),
  body: z.string().trim().min(1, "Message content cannot be empty").max(4000),
  recipientPhone: z.string().trim().max(60).optional().default(""),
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
        .from(tenantMessages)
        .where(inArray(tenantMessages.plotId, allowedPlotIds))
        .orderBy(desc(tenantMessages.createdAt))
        .limit(200);
      if (actor.role === "tenant" && actor.tenantId) {
        return list.filter((m) => m.tenantId === actor.tenantId);
      }
      return list;
    });
    return Response.json({ messages: rows });
  } catch (error) {
    console.error("[GET /api/messages] Error:", error);
    return Response.json({ error: "Failed to load messages" }, { status: 500 });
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
      ["admin", "caretaker", "landlord"],
      "send or log tenant messages"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = createMessageSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid message payload" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, parsed.data.tenantId))
        .limit(1);

      if (!tenant) {
        return { error: "Tenant not found", status: 404 as const };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, tenant.plotId))
        .limit(1);
      if (!plot) return { error: "Plot not found", status: 404 as const };

      const scopeErr = assertPlotScope(
        actor,
        plot,
        "message tenants in this plot"
      );
      if (scopeErr) return { response: scopeErr };

      const recipientPhone = phoneForStorage(
        parsed.data.recipientPhone || tenant.phone
      );

      const [created] = await db
        .insert(tenantMessages)
        .values({
          id: `msg-${crypto.randomUUID().slice(0, 12)}`,
          agencyId: plot.agencyId,
          plotId: tenant.plotId,
          tenantId: tenant.id,
          messageType: parsed.data.messageType,
          channel: parsed.data.channel,
          billingPeriod: parsed.data.billingPeriod,
          subject: parsed.data.subject,
          body: parsed.data.body,
          recipientPhone,
        })
        .returning();

      // Tie the reminder / notice to the WhatsApp delivery log. Cloud sends are
      // recorded as they happen; wa.me sends start life as `queued` and are
      // advanced when a status callback arrives.
      const relatedType =
        parsed.data.messageType === "reminder"
          ? "reminder"
          : parsed.data.messageType === "thank_you"
          ? "payment"
          : "";
      if (relatedType) {
        await logQueuedWhatsAppMessage({
          agencyId: plot.agencyId,
          to: recipientPhone,
          body: parsed.data.body,
          relatedType,
          relatedId: created.id,
          templateName: parsed.data.messageType,
        }).catch(() => undefined);
      }

      await writeAuditLog({
        agencyId: plot.agencyId,
        actor,
        action: "tenant_message_logged",
        entityType: "tenant_message",
        entityId: created.id,
        summary: `${parsed.data.messageType} ${parsed.data.channel} message for ${tenant.fullName} (${plot.name} Unit ${tenant.unitNumber}).`,
        after: {
          messageType: parsed.data.messageType,
          channel: parsed.data.channel,
          recipientPhone,
          billingPeriod: parsed.data.billingPeriod,
        },
      });

      return { message: created, status: 201 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ message: result.message }, { status: 201 });
  } catch (error) {
    console.error("[POST /api/messages] Error:", error);
    return Response.json({ error: "Failed to log message" }, { status: 500 });
  }
}
