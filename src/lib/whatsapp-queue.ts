/**
 * Per-agency WhatsApp outbound queue.
 *
 * Every receipt, reminder, notice and chat reply gets a row in
 * `whatsapp_outbound_queue` *before* the HTTP call, scoped to the sending
 * `agency_id`:
 *
 *   queued → sending → sent | failed | suppressed | cancelled
 *
 * The row also snapshots which credential source was used (`agency` / `platform`)
 * and the approved-template status at send time, so an operator can see exactly
 * why a message did or did not go out. `whatsapp_messages` remains the delivery
 * log that Meta's status callbacks advance.
 */
import crypto from "crypto";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { whatsappOutboundQueue, whatsappTemplates } from "@/db/schema";
import { writeAuditLog } from "./audit";
import type { WhatsAppRelatedType } from "./whatsapp-log";

export type QueueKind = "receipt" | "reminder" | "notice" | "chat" | "other";
export type QueueStatus =
  | "queued"
  | "sending"
  | "sent"
  | "failed"
  | "suppressed"
  | "cancelled";
export type TemplateStatus =
  | "not_applicable"
  | "unknown"
  | "pending"
  | "approved"
  | "rejected"
  | "paused";

export function queueKindFromRelated(
  relatedType: WhatsAppRelatedType | undefined
): QueueKind {
  switch (relatedType) {
    case "payment":
      return "receipt";
    case "reminder":
      return "reminder";
    case "notice":
      return "notice";
    case "chat":
      return "chat";
    default:
      return "other";
  }
}

export function isTemplateStatus(value: string): value is TemplateStatus {
  return (
    value === "not_applicable" ||
    value === "unknown" ||
    value === "pending" ||
    value === "approved" ||
    value === "rejected" ||
    value === "paused"
  );
}

/**
 * Looks up the approved-template status for this agency.
 *
 * A free-form text message is `not_applicable`; a named template that has never
 * been synced is `unknown` (sending still works — Meta rejects unknown templates
 * with a clear error that lands in `last_error`).
 */
export async function resolveTemplateStatus(
  agencyId: string,
  templateName: string
): Promise<TemplateStatus> {
  const name = (templateName ?? "").trim();
  if (!name) return "not_applicable";
  const [row] = await db
    .select({ status: whatsappTemplates.status })
    .from(whatsappTemplates)
    .where(and(eq(whatsappTemplates.agencyId, agencyId), eq(whatsappTemplates.name, name)))
    .limit(1);
  const status = (row?.status ?? "").trim();
  return isTemplateStatus(status) ? status : "unknown";
}

export interface EnqueueInput {
  agencyId: string;
  kind: QueueKind;
  recipientPhone: string;
  bodyPreview: string;
  templateName?: string;
  relatedType?: WhatsAppRelatedType;
  relatedId?: string;
  credentialSource?: "agency" | "platform" | "none";
  createdByName?: string;
}

/** Inserts the queue row. Never throws — a queue failure must not block a send. */
export async function enqueueOutbound(
  input: EnqueueInput
): Promise<{ id: string; templateStatus: TemplateStatus }> {
  const templateStatus = await resolveTemplateStatus(
    input.agencyId,
    input.templateName ?? ""
  ).catch(() => "unknown" as TemplateStatus);

  try {
    const [row] = await db
      .insert(whatsappOutboundQueue)
      .values({
        id: `waq-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: input.agencyId,
        kind: input.kind,
        recipientPhone: input.recipientPhone.slice(0, 40),
        bodyPreview: (input.bodyPreview ?? "").slice(0, 400),
        templateName: (input.templateName ?? "").slice(0, 120),
        templateStatus,
        status: "queued",
        credentialSource: input.credentialSource ?? "none",
        relatedType: input.relatedType ?? "",
        relatedId: (input.relatedId ?? "").slice(0, 120),
        createdByName: (input.createdByName ?? "").slice(0, 160),
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning({ id: whatsappOutboundQueue.id });
    return { id: row?.id ?? "", templateStatus };
  } catch (error) {
    console.error("[whatsapp-queue] enqueue failed:", error);
    return { id: "", templateStatus };
  }
}

/** Advances a queue row to its terminal state after the send attempt. */
export async function settleOutbound(input: {
  id: string;
  agencyId: string;
  /** `queued` is allowed for "still deferred" (wa.me / quiet hours). */
  status: Exclude<QueueStatus, "sending">;
  waMessageId?: string;
  error?: string;
  credentialSource?: "agency" | "platform" | "none";
}): Promise<void> {
  if (!input.id) return;
  await db
    .update(whatsappOutboundQueue)
    .set({
      status: input.status,
      waMessageId: (input.waMessageId ?? "").slice(0, 120),
      lastError: (input.error ?? "").slice(0, 400),
      credentialSource: input.credentialSource ?? undefined,
      attempts: sql`${whatsappOutboundQueue.attempts} + 1`,
      processedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(whatsappOutboundQueue.id, input.id),
        eq(whatsappOutboundQueue.agencyId, input.agencyId)
      )
    )
    .catch(() => undefined);
}

export interface QueueItemView {
  id: string;
  kind: QueueKind;
  recipientPhone: string;
  bodyPreview: string;
  templateName: string;
  templateStatus: TemplateStatus;
  status: QueueStatus;
  credentialSource: string;
  attempts: number;
  lastError: string;
  createdAt: string;
  processedAt: string;
}

/** Agency-scoped queue listing (newest first, capped). */
export async function listQueue(input: {
  agencyId: string;
  status?: string;
  limit?: number;
}): Promise<QueueItemView[]> {
  const limit = Math.min(Math.max(input.limit ?? 40, 1), 200);
  const status = (input.status ?? "").trim();
  const conditions = [eq(whatsappOutboundQueue.agencyId, input.agencyId)];
  if (status) conditions.push(eq(whatsappOutboundQueue.status, status));

  const rows = await db
    .select()
    .from(whatsappOutboundQueue)
    .where(and(...conditions))
    .orderBy(desc(whatsappOutboundQueue.createdAt))
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    kind: (row.kind as QueueKind) ?? "other",
    recipientPhone: row.recipientPhone,
    bodyPreview: row.bodyPreview,
    templateName: row.templateName,
    templateStatus: (isTemplateStatus(row.templateStatus)
      ? row.templateStatus
      : "unknown") as TemplateStatus,
    status: (row.status as QueueStatus) ?? "queued",
    credentialSource: row.credentialSource,
    attempts: Number(row.attempts) || 0,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    processedAt: row.processedAt ? row.processedAt.toISOString() : "",
  }));
}

export interface QueueSummary {
  queued: number;
  failed: number;
  sent: number;
  suppressed: number;
  templatesApproved: number;
  templatesPending: number;
}

export async function queueSummary(agencyId: string): Promise<QueueSummary> {
  const rows = await db
    .select({ status: whatsappOutboundQueue.status, count: sql<number>`COUNT(*)::int` })
    .from(whatsappOutboundQueue)
    .where(eq(whatsappOutboundQueue.agencyId, agencyId))
    .groupBy(whatsappOutboundQueue.status);

  const templates = await db
    .select({ status: whatsappTemplates.status, count: sql<number>`COUNT(*)::int` })
    .from(whatsappTemplates)
    .where(eq(whatsappTemplates.agencyId, agencyId))
    .groupBy(whatsappTemplates.status);

  const byStatus = new Map(rows.map((row) => [row.status, Number(row.count) || 0]));
  const byTemplate = new Map(templates.map((row) => [row.status, Number(row.count) || 0]));

  return {
    queued: byStatus.get("queued") ?? 0,
    failed: byStatus.get("failed") ?? 0,
    sent: byStatus.get("sent") ?? 0,
    suppressed: byStatus.get("suppressed") ?? 0,
    templatesApproved: byTemplate.get("approved") ?? 0,
    templatesPending: byTemplate.get("pending") ?? 0,
  };
}

/** Marks a row as cancelled (operator intervention). */
export async function cancelQueued(
  agencyId: string,
  id: string,
  actorName: string
): Promise<boolean> {
  const rows = await db
    .update(whatsappOutboundQueue)
    .set({ status: "cancelled", updatedAt: new Date(), processedAt: new Date() })
    .where(
      and(
        eq(whatsappOutboundQueue.id, id),
        eq(whatsappOutboundQueue.agencyId, agencyId),
        inArray(whatsappOutboundQueue.status, ["queued", "failed", "sending"])
      )
    )
    .returning({ id: whatsappOutboundQueue.id });

  if (rows.length) {
    await writeAuditLog({
      agencyId,
      actorRole: "admin",
      actorName,
      action: "whatsapp.queue_cancelled",
      entityType: "whatsapp_queue",
      entityId: id,
      summary: `${actorName} cancelled a queued WhatsApp message.`,
    });
  }
  return rows.length > 0;
}

/**
 * Re-queues failed messages so the retry runner picks them up again.
 * Returns the ids it touched (agency-scoped, capped).
 */
export async function requeueFailed(
  agencyId: string,
  actorName: string,
  limit = 25
): Promise<string[]> {
  const rows = await db
    .select({ id: whatsappOutboundQueue.id })
    .from(whatsappOutboundQueue)
    .where(
      and(
        eq(whatsappOutboundQueue.agencyId, agencyId),
        eq(whatsappOutboundQueue.status, "failed")
      )
    )
    .orderBy(desc(whatsappOutboundQueue.createdAt))
    .limit(Math.min(Math.max(limit, 1), 50));

  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  await db
    .update(whatsappOutboundQueue)
    .set({ status: "queued", lastError: "", updatedAt: new Date(), processedAt: null })
    .where(
      and(
        eq(whatsappOutboundQueue.agencyId, agencyId),
        inArray(whatsappOutboundQueue.id, ids)
      )
    );

  await writeAuditLog({
    agencyId,
    actorRole: "admin",
    actorName,
    action: "whatsapp.queue_requeued",
    entityType: "whatsapp_queue",
    entityId: ids[0],
    summary: `${actorName} re-queued ${ids.length} failed WhatsApp message(s).`,
    after: { ids },
  });
  return ids;
}

/** Housekeeping: drop nothing, but surface rows stuck in `sending`. */
export async function reapStuckSending(agencyId: string, olderThanMs = 10 * 60 * 1000) {
  const cutoff = new Date(Date.now() - olderThanMs);
  const rows = await db
    .update(whatsappOutboundQueue)
    .set({
      status: "failed",
      lastError: "The send attempt did not complete (worker restarted).",
      updatedAt: new Date(),
      processedAt: new Date(),
    })
    .where(
      and(
        eq(whatsappOutboundQueue.agencyId, agencyId),
        eq(whatsappOutboundQueue.status, "sending"),
        lt(whatsappOutboundQueue.updatedAt, cutoff)
      )
    )
    .returning({ id: whatsappOutboundQueue.id });
  return rows.length;
}
