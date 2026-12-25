/**
 * Audit trail writer.
 *
 * Every privileged or money-moving action goes through `writeAuditLog()` so the
 * trail records WHO acted (role + portal + scope), WHAT changed (concise
 * before/after), and WHEN. Writes never throw: an audit failure must not break
 * the operation it is describing, but it is always logged to stderr.
 */
import crypto from "crypto";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import type { ActorContext } from "./rbac";
import { sha256 } from "./session";

const MAX_TEXT = 400;
const MAX_JSON = 4000;

export interface AuditActorFields {
  agencyId: string;
  actorRole: string;
  actorName: string;
  actorPortal: string;
  actorScope: string;
}

/** Derives the audit identity fields from a resolved session actor. */
export function auditFieldsFromActor(
  actor: ActorContext | null | undefined,
  fallbackAgencyId = ""
): AuditActorFields {
  if (!actor || !actor.authenticated) {
    return {
      agencyId: fallbackAgencyId,
      actorRole: "system",
      actorName: "System",
      actorPortal: "system",
      actorScope: "",
    };
  }

  const parts: string[] = [];
  if (actor.role === "landlord" && actor.landlordName) {
    parts.push(`landlord:${actor.landlordName}`);
  } else if (actor.role === "caretaker" && actor.caretakerName) {
    parts.push(`caretaker:${actor.caretakerName}`);
  } else if (actor.role === "tenant" && actor.tenantId) {
    parts.push(`tenant:${actor.tenantId}`);
  } else if (actor.role === "scout_only") {
    parts.push(`scout:${actor.marketplaceAgentId || actor.userId}`);
  }

  return {
    agencyId: actor.agencyId || fallbackAgencyId,
    actorRole: actor.role,
    actorName: actor.actorName || actor.role,
    actorPortal: actor.role,
    actorScope: parts.join(",").slice(0, 200),
  };
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** JSON-safe snapshot, clipped so a large record can't bloat the trail. */
function snapshot(value: unknown): string {
  if (value === undefined || value === null) return "";
  try {
    const json = JSON.stringify(value, (_key, val) => {
      // Dates and numbers pass through; undefined becomes null.
      if (typeof val === "bigint") return val.toString();
      return val === undefined ? null : val;
    });
    if (!json || json === "null" || json === "{}") return "";
    return clip(json, MAX_JSON);
  } catch {
    return "";
  }
}

export interface AuditLogInput {
  agencyId: string;
  actor?: ActorContext | null;
  actorRole?: string;
  actorName?: string;
  actorPortal?: string;
  actorScope?: string;
  action: string;
  entityType: string;
  entityId?: string;
  summary: string;
  /** Concise "what it looked like before" — only changed fields, not full rows. */
  before?: unknown;
  /** Concise "what it looks like now" — only changed fields. */
  after?: unknown;
  metadata?: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
}

export async function writeAuditLog(input: AuditLogInput): Promise<void> {
  try {
    const derived = input.actor
      ? auditFieldsFromActor(input.actor, input.agencyId)
      : null;

    const mergedMetadata = input.metadata ?? {};

    await db.insert(auditLogs).values({
      id: `aud-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId || derived?.agencyId || "",
      actorRole: input.actorRole || derived?.actorRole || "system",
      actorName: clip(input.actorName || derived?.actorName || "System", 160),
      actorPortal:
        input.actorPortal || derived?.actorPortal || input.actorRole || "system",
      actorScope: clip(input.actorScope ?? derived?.actorScope ?? "", 200),
      action: clip(input.action, 80),
      entityType: clip(input.entityType, 40),
      entityId: clip(input.entityId ?? "", 120),
      summary: clip(input.summary, MAX_TEXT),
      metadataJson: snapshot(mergedMetadata),
      beforeJson: snapshot(input.before),
      afterJson: snapshot(input.after),
      ipHash: input.ip ? sha256(input.ip) : "",
      userAgent: clip(input.userAgent ?? "", 300),
      createdAt: new Date(),
    });
  } catch (error) {
    console.error(
      "[audit] Failed to write audit log entry:",
      error instanceof Error ? error.message : error
    );
  }
}

/** Convenience: audit a scope change as `before`/`after` of the changed keys. */
export function diffFields<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>,
  keys: Array<keyof T>
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const beforeDiff: Record<string, unknown> = {};
  const afterDiff: Record<string, unknown> = {};
  for (const key of keys) {
    if (!(key in after)) continue;
    const prev = before[key];
    const next = after[key];
    const prevJson = JSON.stringify(prev ?? null);
    const nextJson = JSON.stringify(next ?? null);
    if (prevJson === nextJson) continue;
    beforeDiff[String(key)] = prev;
    afterDiff[String(key)] = next;
  }
  return { before: beforeDiff, after: afterDiff };
}
