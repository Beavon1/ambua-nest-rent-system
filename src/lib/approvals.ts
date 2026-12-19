import crypto from "crypto";
import { db } from "@/db";
import { pendingApprovals } from "@/db/schema";
import { and, desc, eq } from "drizzle-orm";
import type {
  PendingApprovalItem,
  PendingApprovalKind,
  PendingApprovalStatus,
} from "./types";
import type { ActorContext } from "./rbac";

/**
 * Maker-Checker staging (field agent → CEO).
 *
 * A `field_agent` never writes to the live ledger. Their submission is parked in
 * `pending_approvals` as `pending_approval` together with the exact request body
 * that would have been sent. When the CEO approves, that body is replayed
 * through the normal route (so balances, receipts, WhatsApp dispatch, audit
 * logs and trial guards all behave exactly as a direct write), and the created
 * record is stamped `Created by [agent]` / `Approved by [CEO]`.
 *
 * Nothing here mutates tenants, payments, plots or notices — this module only
 * owns the staging register.
 */

export const PENDING_APPROVAL_KINDS: PendingApprovalKind[] = [
  "tenant",
  "payment",
  "plot",
  "adjustment",
  "eviction",
];

// Keeps the literal list above in sync with the shared union type.
const _kindCheck: Record<PendingApprovalKind, true> = {
  tenant: true,
  payment: true,
  plot: true,
  adjustment: true,
  eviction: true,
};
void _kindCheck;

export const APPROVAL_KIND_LABELS: Record<PendingApprovalKind, string> = {
  tenant: "New tenant",
  payment: "Payment / M-Pesa paste",
  plot: "New plot",
  adjustment: "Rent or deposit adjustment",
  eviction: "Eviction / vacate notice",
};

export function isPendingApprovalKind(value: unknown): value is PendingApprovalKind {
  return (
    typeof value === "string" &&
    (PENDING_APPROVAL_KINDS as string[]).includes(value)
  );
}

export interface StageApprovalInput {
  actor: ActorContext;
  kind: PendingApprovalKind;
  /** The exact request body the agent submitted. */
  payload: Record<string, unknown>;
  /** One-line human summary for the CEO queue. */
  summary: string;
  targetId?: string;
  plotId?: string;
  tenantId?: string;
  /** Route that captured the submission (defaults per kind). */
  source?: string;
}

const DEFAULT_SOURCE: Record<PendingApprovalKind, string> = {
  tenant: "/api/tenants",
  payment: "/api/payments",
  plot: "/api/plots",
  adjustment: "/api/tenants",
  eviction: "/api/notices",
};

/**
 * Park a field agent's submission. Returns the staged row's id so the route can
 * tell the agent where their draft went.
 */
export async function stageApproval(input: StageApprovalInput): Promise<{
  id: string;
  summary: string;
  kind: PendingApprovalKind;
  status: PendingApprovalStatus;
  createdAt: string;
}> {
  const id = `apr-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date();
  const [row] = await db
    .insert(pendingApprovals)
    .values({
      id,
      agencyId: input.actor.agencyId,
      kind: input.kind,
      status: "pending_approval",
      summary: input.summary.slice(0, 500),
      payload: JSON.stringify(input.payload ?? {}),
      source: (input.source ?? DEFAULT_SOURCE[input.kind] ?? "").slice(0, 120),
      targetId: (input.targetId ?? "").slice(0, 120),
      plotId: (input.plotId ?? "").slice(0, 120),
      tenantId: (input.tenantId ?? "").slice(0, 120),
      submittedByUserId: (input.actor.userId ?? "").slice(0, 120),
      submittedByName: (input.actor.actorName ?? "").slice(0, 160),
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return {
    id: row.id,
    summary: row.summary,
    kind: row.kind as PendingApprovalKind,
    status: row.status as PendingApprovalStatus,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Standard `202` response for a staged write. */
export function stagedResponse(staged: Awaited<ReturnType<typeof stageApproval>>) {
  return Response.json(
    {
      ok: true,
      staged: true,
      code: "PENDING_APPROVAL",
      message:
        "Submitted for CEO approval. Nothing is posted to the live ledger until the agency owner approves it.",
      pendingApproval: staged,
    },
    { status: 202, headers: { "Cache-Control": "no-store" } }
  );
}

export interface PendingApprovalRow {
  id: string;
  agencyId: string;
  kind: string;
  status: string;
  summary: string;
  payload: string;
  source: string;
  targetId: string;
  plotId: string;
  tenantId: string;
  submittedByUserId: string;
  submittedByName: string;
  reviewedByUserId: string;
  reviewedByName: string;
  reviewedAt: string;
  reviewNote: string;
  appliedEntityId: string;
  createdAt: Date;
}

function safeParsePayload(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function buildPendingApprovalItem(
  row: PendingApprovalRow,
  names?: { plotName?: string; tenantName?: string }
): PendingApprovalItem {
  const kind = (isPendingApprovalKind(row.kind) ? row.kind : "payment") as PendingApprovalKind;
  const status = (
    row.status === "approved" || row.status === "rejected" || row.status === "pending_approval"
      ? row.status
      : "pending_approval"
  ) as PendingApprovalStatus;

  const maker = row.submittedByName || "field agent";
  const checker = row.reviewedByName || "agency owner";
  const makerCheckerLine =
    status === "pending_approval"
      ? `Created by ${maker} · awaiting ${checker}`
      : status === "approved"
      ? `Created by ${maker} · approved by ${checker}`
      : `Created by ${maker} · rejected by ${checker}`;

  return {
    id: row.id,
    kind,
    kindLabel: APPROVAL_KIND_LABELS[kind],
    status,
    summary: row.summary,
    payload: safeParsePayload(row.payload),
    targetId: row.targetId,
    plotId: row.plotId,
    plotName: names?.plotName ?? "",
    tenantId: row.tenantId,
    tenantName: names?.tenantName ?? "",
    submittedByUserId: row.submittedByUserId,
    submittedByName: row.submittedByName,
    reviewedByUserId: row.reviewedByUserId,
    reviewedByName: row.reviewedByName,
    reviewedAt: row.reviewedAt,
    reviewNote: row.reviewNote,
    appliedEntityId: row.appliedEntityId,
    createdAt: row.createdAt.toISOString(),
    makerCheckerLine,
  };
}

/** Queue for one agency, newest first. */
export async function listPendingApprovals(
  agencyId: string,
  options?: { status?: PendingApprovalStatus; limit?: number }
): Promise<PendingApprovalRow[]> {
  const status = options?.status ?? "pending_approval";
  const rows = await db
    .select()
    .from(pendingApprovals)
    .where(and(eq(pendingApprovals.agencyId, agencyId), eq(pendingApprovals.status, status)))
    .orderBy(desc(pendingApprovals.createdAt))
    .limit(Math.min(Math.max(options?.limit ?? 100, 1), 200));
  return rows as unknown as PendingApprovalRow[];
}

/**
 * Atomically claims a staged row for review. Returns null when another reviewer
 * already handled it (`pending_approval` is the only claimable status), which is
 * what makes double approvals impossible.
 */
export async function claimApproval(params: {
  id: string;
  agencyId: string;
  reviewer: { userId: string; name: string };
  decision: "approve" | "reject";
  note: string;
}): Promise<PendingApprovalRow | null> {
  const now = new Date();
  const [claimed] = await db
    .update(pendingApprovals)
    .set({
      status: params.decision === "approve" ? "reviewing" : "rejected",
      reviewedByUserId: params.reviewer.userId,
      reviewedByName: params.reviewer.name,
      reviewedAt: now.toISOString(),
      reviewNote: params.note.slice(0, 1000),
      updatedAt: now,
    })
    .where(
      and(
        eq(pendingApprovals.id, params.id),
        eq(pendingApprovals.agencyId, params.agencyId),
        eq(pendingApprovals.status, "pending_approval")
      )
    )
    .returning();

  return (claimed as unknown as PendingApprovalRow) ?? null;
}

/** Records the outcome of an approved replay (or rolls the claim back). */
export async function finishApproval(params: {
  id: string;
  agencyId: string;
  status: "approved" | "pending_approval";
  appliedEntityId?: string;
  note?: string;
}): Promise<void> {
  await db
    .update(pendingApprovals)
    .set({
      status: params.status,
      appliedEntityId: (params.appliedEntityId ?? "").slice(0, 120),
      ...(params.note ? { reviewNote: params.note.slice(0, 1000) } : {}),
      updatedAt: new Date(),
    })
    .where(
      and(eq(pendingApprovals.id, params.id), eq(pendingApprovals.agencyId, params.agencyId))
    );
}

/** Count of rows still awaiting the CEO — drives the dashboard badge. */
export async function countPendingApprovals(agencyId: string): Promise<number> {
  const rows = await db
    .select({ id: pendingApprovals.id })
    .from(pendingApprovals)
    .where(
      and(
        eq(pendingApprovals.agencyId, agencyId),
        eq(pendingApprovals.status, "pending_approval")
      )
    );
  return rows.length;
}
