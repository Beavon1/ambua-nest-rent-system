/**
 * WhatsApp message delivery log.
 *
 * Every receipt, arrears reminder and vacate notice we send is recorded here
 * with its `wa_message_id`, then advanced by Meta's status callbacks:
 *
 *   queued → sent → delivered → read
 *               ↘ failed
 *
 * `wa_message_id` is unique per workspace, so a retried webhook delivery can
 * never be processed (or answered) twice. Status only moves forward: a late
 * "sent" callback cannot rewrite a message that is already "read".
 */
import crypto from "crypto";
import { db } from "@/db";
import { whatsappMessages } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";

export type WhatsAppDirection = "inbound" | "outbound";
export type WhatsAppStatus =
  | "queued"
  | "sent"
  | "delivered"
  | "read"
  | "failed";
export type WhatsAppRelatedType =
  | "payment"
  | "reminder"
  | "notice"
  | "chat"
  | "remittance"
  | "commission"
  | "agreement"
  | "receipt"
  | "portal_link"
  | "";

const STATUS_RANK: Record<WhatsAppStatus, number> = {
  queued: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

export function isWhatsAppStatus(value: string): value is WhatsAppStatus {
  return Object.prototype.hasOwnProperty.call(STATUS_RANK, value);
}

/** True when `next` should overwrite `current` (forward-only transitions). */
export function shouldAdvanceStatus(
  current: string,
  next: WhatsAppStatus
): boolean {
  if (!isWhatsAppStatus(current)) return true;
  if (current === next) return false;
  // "failed" only ever replaces a not-yet-delivered message.
  if (next === "failed") return STATUS_RANK[current] < STATUS_RANK.delivered;
  // A delivered/read message is never downgraded back to sent/queued.
  if (current === "failed") return next === "delivered" || next === "read";
  return STATUS_RANK[next] > STATUS_RANK[current];
}

/**
 * True when `error` is a Postgres unique-violation (SQLSTATE 23505).
 *
 * Drizzle wraps driver errors in `DrizzleQueryError`, so the code can sit on
 * the error itself or one level down on `cause` — the same pattern
 * `utility-billing.ts` and `evictions-server.ts` use.
 */
export function isUniqueViolation(error: unknown): boolean {
  let candidate = error as { code?: string; cause?: unknown } | null | undefined;
  for (let depth = 0; depth < 4 && candidate; depth += 1) {
    if (candidate.code === "23505") return true;
    candidate = candidate.cause as typeof candidate;
  }
  return false;
}

export interface RecordWhatsAppMessageInput {
  agencyId: string;
  direction: WhatsAppDirection;
  waMessageId?: string;
  relatedType?: WhatsAppRelatedType;
  relatedId?: string;
  recipientPhone?: string;
  templateName?: string;
  bodyPreview?: string;
  status?: WhatsAppStatus;
  error?: string;
  provider?: "cloud" | "manual" | "webhook";
  attempts?: number;
}

/**
 * Inserts a message row, or folds into the existing one when `waMessageId`
 * was already seen: one idempotent upsert against the partial unique index
 * `(agency_id, wa_message_id) WHERE wa_message_id <> ''`.
 *
 * On conflict the write refreshes `status`, `error`, `attempts` and
 * `updated_at` instead of raising 23505, so a retried webhook delivery always
 * resolves cleanly. An empty `waMessageId` carries no dedup key (the index
 * skips empty ids), so the insert is skipped entirely.
 * Never throws for a duplicate.
 */
export async function recordWhatsAppMessage(
  input: RecordWhatsAppMessageInput
): Promise<{ id: string; duplicate: boolean }> {
  const waMessageId = (input.waMessageId ?? "").slice(0, 160);
  const agencyId = input.agencyId;

  // No dedup key: without a message id nothing can collide, and the partial
  // unique index ignores empty ids — skip the insert.
  if (!waMessageId) return { id: "", duplicate: false };

  const id = `wam-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date();
  const status =
    input.status ?? (input.direction === "inbound" ? "delivered" : "queued");
  const error = (input.error ?? "").slice(0, 400);
  const attempts = input.attempts ?? 1;

  try {
    const [row] = await db
      .insert(whatsappMessages)
      .values({
        id,
        agencyId,
        direction: input.direction,
        waMessageId,
        relatedType: input.relatedType ?? "",
        relatedId: (input.relatedId ?? "").slice(0, 120),
        recipientPhone: (input.recipientPhone ?? "").slice(0, 40),
        templateName: (input.templateName ?? "").slice(0, 80),
        bodyPreview: (input.bodyPreview ?? "").slice(0, 400),
        status,
        error,
        provider: input.provider ?? "cloud",
        attempts,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        // The unique index is partial, so repeat its predicate here or
        // Postgres cannot infer the conflict target (error 42P10).
        target: [whatsappMessages.agencyId, whatsappMessages.waMessageId],
        targetWhere: sql`${whatsappMessages.waMessageId} <> ''`,
        set: { status, error, attempts, updatedAt: now },
      })
      .returning({ id: whatsappMessages.id });

    // The conflict-update path keeps the row's original id, so a different id
    // coming back means the row already existed → duplicate.
    return { id: row.id, duplicate: row.id !== id };
  } catch (insertError) {
    // Safety net: a unique violation that still escapes the upsert (e. a
    // concurrent writer on another code path) resolves to the existing row
    // instead of bubbling a 23505 into the webhook response.
    if (isUniqueViolation(insertError)) {
      const [existing] = await db
        .select({ id: whatsappMessages.id })
        .from(whatsappMessages)
        .where(
          and(
            eq(whatsappMessages.agencyId, agencyId),
            eq(whatsappMessages.waMessageId, waMessageId)
          )
        )
        .limit(1);
      if (existing) return { id: existing.id, duplicate: true };
    }
    throw insertError;
  }
}

/**
 * Applies a delivery-status transition from a Meta callback.
 * Returns `{ updated, reason }` — `updated: false` means it was a no-op
 * (unknown message, duplicate callback, or a stale/backwards status).
 */
export async function advanceWhatsAppStatus(input: {
  agencyId: string;
  waMessageId: string;
  status: WhatsAppStatus;
  error?: string;
  recipientPhone?: string;
}): Promise<{ updated: boolean; reason: string }> {
  const waMessageId = (input.waMessageId ?? "").trim();
  if (!waMessageId) return { updated: false, reason: "missing message id" };

  const [existing] = await db
    .select()
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.agencyId, input.agencyId),
        eq(whatsappMessages.waMessageId, waMessageId)
      )
    )
    .limit(1);

  if (!existing) {
    // A status callback for a message we never logged (e.g. sent from the
    // phone directly): record it so the trail stays complete.
    await recordWhatsAppMessage({
      agencyId: input.agencyId,
      direction: "outbound",
      waMessageId,
      recipientPhone: input.recipientPhone ?? "",
      status: input.status,
      error: input.error ?? "",
      provider: "webhook",
    });
    return { updated: true, reason: "recorded unlogged message" };
  }

  if (!shouldAdvanceStatus(existing.status, input.status)) {
    return {
      updated: false,
      reason: `already ${existing.status}; ignoring ${input.status}`,
    };
  }

  await db
    .update(whatsappMessages)
    .set({
      status: input.status,
      error: input.status === "failed" ? (input.error ?? "").slice(0, 400) : "",
      updatedAt: new Date(),
    })
    .where(eq(whatsappMessages.id, existing.id));

  return { updated: true, reason: `${existing.status} → ${input.status}` };
}

/**
 * Which workspace owns this WhatsApp message id? Status callbacks arrive
 * without an agency context, so we look the row up first.
 */
export async function findAgencyForWaMessage(
  waMessageId: string
): Promise<{ agencyId: string; status: string; relatedType: string; relatedId: string } | null> {
  const id = (waMessageId ?? "").trim();
  if (!id) return null;
  const [row] = await db
    .select({
      agencyId: whatsappMessages.agencyId,
      status: whatsappMessages.status,
      relatedType: whatsappMessages.relatedType,
      relatedId: whatsappMessages.relatedId,
    })
    .from(whatsappMessages)
    .where(eq(whatsappMessages.waMessageId, id))
    .limit(1);
  return row ?? null;
}
