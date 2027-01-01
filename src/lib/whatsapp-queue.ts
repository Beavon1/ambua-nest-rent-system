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
import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { whatsappOutboundQueue, whatsappTemplates } from "@/db/schema";
import { writeAuditLog } from "./audit";
import type { WhatsAppRelatedType } from "./whatsapp-log";
import type { WhatsAppSendKind } from "./whatsapp-channels";
import { resolveWhatsAppConfig, type ResolvedWhatsAppConfig } from "./whatsapp-connection";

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

/**
 * A failed row may be manually re-queued this many times. The initial send is
 * attempt 1, so a row with `attempts === WHATSAPP_QUEUE_MAX_ATTEMPTS` is no
 * longer retryable. Keeping the limit here (rather than only in the UI) also
 * protects API callers and workers running in another process.
 */
export const WHATSAPP_QUEUE_MAX_ATTEMPTS = 5;
export const WHATSAPP_QUEUE_RETRY_BATCH_SIZE = 25;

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

/**
 * Moves a newly-created row out of `queued` before its HTTP request starts.
 * The conditional update is intentional: a retry worker that already claimed
 * the row, or an operator that cancelled it, must not be overwritten here.
 */
export async function markOutboundSending(agencyId: string, id: string): Promise<boolean> {
  if (!id) return false;
  const rows = await db
    .update(whatsappOutboundQueue)
    .set({ status: "sending", updatedAt: new Date(), processedAt: null })
    .where(
      and(
        eq(whatsappOutboundQueue.id, id),
        eq(whatsappOutboundQueue.agencyId, agencyId),
        eq(whatsappOutboundQueue.status, "queued")
      )
    )
    .returning({ id: whatsappOutboundQueue.id })
    .catch(() => []);
  return rows.length > 0;
}

/**
 * Atomically claims one queued row for a retry. Only one processor can win
 * the `queued → sending` transition, which is the idempotency guard against
 * two Retry failed clicks (or two web workers) sending the same row twice.
 */
export async function claimQueuedOutbound(agencyId: string, id: string): Promise<boolean> {
  if (!id) return false;
  const rows = await db
    .update(whatsappOutboundQueue)
    .set({ status: "sending", updatedAt: new Date(), processedAt: null })
    .where(
      and(
        eq(whatsappOutboundQueue.id, id),
        eq(whatsappOutboundQueue.agencyId, agencyId),
        eq(whatsappOutboundQueue.status, "queued"),
        lt(whatsappOutboundQueue.attempts, WHATSAPP_QUEUE_MAX_ATTEMPTS)
      )
    )
    .returning({ id: whatsappOutboundQueue.id })
    .catch(() => []);
  return rows.length > 0;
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
        eq(whatsappOutboundQueue.agencyId, input.agencyId),
        // A late HTTP response must not resurrect a row that was cancelled or
        // recovered by reapStuckSending while the request was in flight.
        inArray(whatsappOutboundQueue.status, ["queued", "sending"])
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
  limit = WHATSAPP_QUEUE_RETRY_BATCH_SIZE
): Promise<string[]> {
  const rows = await db
    .select({ id: whatsappOutboundQueue.id })
    .from(whatsappOutboundQueue)
    .where(
      and(
        eq(whatsappOutboundQueue.agencyId, agencyId),
        eq(whatsappOutboundQueue.status, "failed"),
        lt(whatsappOutboundQueue.attempts, WHATSAPP_QUEUE_MAX_ATTEMPTS)
      )
    )
    .orderBy(desc(whatsappOutboundQueue.createdAt))
    .limit(Math.min(Math.max(limit, 1), 50));

  if (!rows.length) return [];
  const candidateIds = rows.map((row) => row.id);
  // Re-check `failed` during the update. A row processed by another worker in
  // between the select and this statement must not be flipped back to queued.
  const updated = await db
    .update(whatsappOutboundQueue)
    .set({ status: "queued", lastError: "", updatedAt: new Date(), processedAt: null })
    .where(
      and(
        eq(whatsappOutboundQueue.agencyId, agencyId),
        inArray(whatsappOutboundQueue.id, candidateIds),
        eq(whatsappOutboundQueue.status, "failed"),
        lt(whatsappOutboundQueue.attempts, WHATSAPP_QUEUE_MAX_ATTEMPTS)
      )
    )
    .returning({ id: whatsappOutboundQueue.id });
  const ids = updated.map((row) => row.id);
  if (!ids.length) return [];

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
      // A crashed in-flight request consumed an attempt even though it never
      // reached settleOutbound; count it so repeated worker crashes cannot
      // bypass the retry ceiling.
      attempts: sql`${whatsappOutboundQueue.attempts} + 1`,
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

function relatedTypeFromQueue(value: string): WhatsAppRelatedType | undefined {
  if (!value) return undefined;
  const allowed: readonly WhatsAppRelatedType[] = [
    "payment",
    "reminder",
    "notice",
    "chat",
    "remittance",
    "commission",
    "agreement",
    "receipt",
    "portal_link",
  ];
  return allowed.includes(value as WhatsAppRelatedType)
    ? (value as WhatsAppRelatedType)
    : undefined;
}

function sendKindFromQueue(kind: QueueKind): WhatsAppSendKind {
  switch (kind) {
    case "receipt":
      return "receipt";
    case "reminder":
      return "reminder";
    case "notice":
      return "notice";
    default:
      return "chat";
  }
}

export interface ProcessWhatsAppQueueResult {
  /** Rows claimed and passed to the shared sender in this run. */
  processed: number;
  sent: number;
  failed: number;
  /** Rows left queued for a manual wa.me resend or a later retry. */
  queued: number;
  /** Rows another worker claimed or cancelled before this run could use them. */
  skipped: number;
}

/**
 * Processes a bounded batch of queued rows for ONE agency.
 *
 * `requeueFailed()` only changes durable state; this function is the actual
 * retry worker. It claims each row atomically, resolves that row's own agency
 * credentials, and delegates to the same text/template senders as the original
 * request. Passing `queueId` to those senders is important: a retry settles the
 * existing row instead of inserting a second queue row.
 *
 * The queue schema intentionally stores a body preview rather than a second
 * copy of the message. Text retries therefore use that stored preview. Template
 * retries keep the original template name and rendered preview and never invent
 * template parameters; Meta can reject an incomplete legacy template safely and
 * the row remains failed for an operator to correct.
 */
export async function processWhatsAppQueue(
  agencyId: string,
  input: { ids?: string[]; limit?: number } = {}
): Promise<ProcessWhatsAppQueueResult> {
  const result: ProcessWhatsAppQueueResult = {
    processed: 0,
    sent: 0,
    failed: 0,
    queued: 0,
    skipped: 0,
  };
  if (!agencyId) return result;

  // Rows left queued after their last attempt are terminal, not an infinite
  // retry loop. Move them to failed once so the operator can see why they are
  // no longer eligible; requeueFailed() will not select them again.
  await db
    .update(whatsappOutboundQueue)
    .set({
      status: "failed",
      lastError: "WhatsApp retry limit reached; request a new message instead.",
      processedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(whatsappOutboundQueue.agencyId, agencyId),
        eq(whatsappOutboundQueue.status, "queued"),
        gte(whatsappOutboundQueue.attempts, WHATSAPP_QUEUE_MAX_ATTEMPTS)
      )
    )
    .catch(() => undefined);

  const conditions = [
    eq(whatsappOutboundQueue.agencyId, agencyId),
    eq(whatsappOutboundQueue.status, "queued"),
    lt(whatsappOutboundQueue.attempts, WHATSAPP_QUEUE_MAX_ATTEMPTS),
  ];
  if (input.ids?.length) conditions.push(inArray(whatsappOutboundQueue.id, input.ids));

  const rows = await db
    .select()
    .from(whatsappOutboundQueue)
    .where(and(...conditions))
    .orderBy(asc(whatsappOutboundQueue.createdAt))
    .limit(Math.min(Math.max(input.limit ?? WHATSAPP_QUEUE_RETRY_BATCH_SIZE, 1), 50));
  if (!rows.length) return result;

  // Dynamic import avoids a module cycle: whatsapp-send imports the queue
  // helpers above, while this worker consumes those same helpers here.
  const { sendWhatsAppText, sendWhatsAppTemplate } = await import("./whatsapp-send");

  for (const row of rows) {
    const claimed = await claimQueuedOutbound(row.agencyId, row.id);
    if (!claimed) {
      result.skipped += 1;
      continue;
    }

    let config: ResolvedWhatsAppConfig | null = null;
    try {
      // Resolve explicitly for the failure-settlement credential source. The
      // shared sender resolves again and remains authoritative if credentials
      // changed between these reads. Its only environment fallback is the
      // platform owner's own workspace; there is no cross-agency fallback.
      config = await resolveWhatsAppConfig(row.agencyId);
      const relatedType = relatedTypeFromQueue(row.relatedType);
      const relatedId = row.relatedId || undefined;
      const kind = sendKindFromQueue(row.kind as QueueKind);

      if (row.templateName) {
        const sent = await sendWhatsAppTemplate({
          agencyId: row.agencyId,
          to: row.recipientPhone,
          templateName: row.templateName,
          languageCode: "en",
          // Legacy queue rows do not contain a parameter snapshot. Do not send
          // a rendered preview as a fabricated `{{1}}` value.
          bodyParameters: [],
          bodyPreview: row.bodyPreview || `[template:${row.templateName}]`,
          relatedType,
          relatedId,
          queueId: row.id,
          kind,
        });
        result.processed += 1;
        if (sent.status === "sent") result.sent += 1;
        else if (sent.status === "queued") result.queued += 1;
        else result.failed += 1;
      } else {
        const sent = await sendWhatsAppText({
          agencyId: row.agencyId,
          to: row.recipientPhone,
          body: row.bodyPreview,
          relatedType,
          relatedId,
          queueId: row.id,
          kind,
        });
        result.processed += 1;
        if (sent.status === "sent") result.sent += 1;
        else if (sent.status === "queued") result.queued += 1;
        else result.failed += 1;
      }
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "The queued WhatsApp retry could not be completed.";
      await settleOutbound({
        id: row.id,
        agencyId: row.agencyId,
        status: "failed",
        error: message,
        credentialSource: config?.source,
      });
      result.processed += 1;
      result.failed += 1;
    }
  }

  return result;
}
