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
import { and, eq } from "drizzle-orm";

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
 * Inserts a message row, or returns the existing one when `waMessageId` was
 * already seen (idempotent). Never throws for a duplicate.
 */
export async function recordWhatsAppMessage(
  input: RecordWhatsAppMessageInput
): Promise<{ id: string; duplicate: boolean }> {
  const waMessageId = (input.waMessageId ?? "").slice(0, 160);
  const agencyId = input.agencyId;

  if (waMessageId) {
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

  const id = `wam-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date();

  try {
    await db.insert(whatsappMessages).values({
      id,
      agencyId,
      direction: input.direction,
      waMessageId,
      relatedType: input.relatedType ?? "",
      relatedId: (input.relatedId ?? "").slice(0, 120),
      recipientPhone: (input.recipientPhone ?? "").slice(0, 40),
      templateName: (input.templateName ?? "").slice(0, 80),
      bodyPreview: (input.bodyPreview ?? "").slice(0, 400),
      status: input.status ?? (input.direction === "inbound" ? "delivered" : "queued"),
      error: (input.error ?? "").slice(0, 400),
      provider: input.provider ?? "cloud",
      attempts: input.attempts ?? 1,
      createdAt: now,
      updatedAt: now,
    });
    return { id, duplicate: false };
  } catch (error) {
    // Unique-index race: another request inserted the same wa_message_id.
    if ((error as { code?: string }).code === "23505") {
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
    throw error;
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
