import { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { payments, pendingApprovals, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq } from "drizzle-orm";
import { writeAuditLog } from "@/lib/audit";
import {
  claimApproval,
  finishApproval,
  isPendingApprovalKind,
} from "@/lib/approvals";
import {
  forbiddenResponse,
  notFoundResponse,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { normalizeStaffRole, staffCan } from "@/lib/staff";
import type { PendingApprovalKind } from "@/lib/types";

// The replay re-uses the real write routes so an approved submission behaves
// exactly like a direct office write: balances, receipts, WhatsApp dispatch,
// notifications, trial guards and audit logs are identical.
import { POST as createTenant } from "../../tenants/route";
import { PATCH as updateTenant } from "../../tenants/[id]/route";
import { POST as createPayment } from "../../payments/route";
import { POST as createPlot } from "../../plots/route";
import { POST as createNotice } from "../../notices/route";
import { POST as pasteMpesa } from "../../mpesa/route";
import { stampApprovedPayment } from "@/lib/receipt-signing";

export const dynamic = "force-dynamic";

const decisionSchema = z.object({
  action: z.enum(["approve", "reject"]),
  note: z.string().trim().max(1000).optional().default(""),
});

interface ReplayTarget {
  method: "POST" | "PATCH";
  path: (row: { id: string; targetId: string }) => string;
  /**
   * Dynamic-segment routes (`/api/tenants/[id]`) read the id from `params`, so
   * the replay must supply a context just like the Next.js router would.
   */
  handler: (
    request: NextRequest,
    context: { params: Promise<{ id: string }> }
  ) => Promise<Response>;
  /** Extracts the created record id from the route's JSON response. */
  entityId: (json: Record<string, unknown>) => string;
}

const REPLAY_BY_KIND: Record<PendingApprovalKind, ReplayTarget> = {
  tenant: {
    method: "POST",
    path: () => "/api/tenants",
    handler: createTenant as unknown as ReplayTarget["handler"],
    entityId: (json) => {
      const tenant = json.tenant as { id?: string } | undefined;
      return tenant?.id ?? "";
    },
  },
  payment: {
    method: "POST",
    path: () => "/api/payments",
    handler: createPayment as unknown as ReplayTarget["handler"],
    entityId: (json) => {
      const payment = json.payment as { id?: string } | undefined;
      return payment?.id ?? "";
    },
  },
  plot: {
    method: "POST",
    path: () => "/api/plots",
    handler: createPlot as unknown as ReplayTarget["handler"],
    entityId: (json) => {
      const plot = json.plot as { id?: string } | undefined;
      return plot?.id ?? "";
    },
  },
  adjustment: {
    method: "PATCH",
    path: (row) => `/api/tenants/${encodeURIComponent(row.targetId)}`,
    handler: updateTenant as unknown as ReplayTarget["handler"],
    entityId: (json) => {
      const tenant = json.tenant as { id?: string } | undefined;
      return tenant?.id ?? "";
    },
  },
  eviction: {
    method: "POST",
    path: () => "/api/notices",
    handler: createNotice as unknown as ReplayTarget["handler"],
    entityId: (json) => {
      const notice = json.notice as { id?: string } | undefined;
      return notice?.id ?? "";
    },
  },
};

/**
 * Picks the replay for a staged row. A field agent's M-Pesa paste is replayed
 * through `/api/mpesa` (so the reconciliation engine, dedupe and WhatsApp
 * receipt all run); everything else replays through the route that captured it.
 */
function resolveReplay(kind: PendingApprovalKind, source: string): ReplayTarget {
  const clean = (source || "").trim();
  if (kind === "payment" && clean === "/api/mpesa") {
    return {
      method: "POST",
      path: () => "/api/mpesa",
      handler: pasteMpesa as unknown as ReplayTarget["handler"],
      entityId: (json) => {
        const payment = json.payment as { id?: string } | undefined;
        const submission = json.submission as { id?: string } | undefined;
        return payment?.id ?? submission?.id ?? "";
      },
    };
  }
  if (kind === "adjustment") {
    return REPLAY_BY_KIND.adjustment;
  }
  return REPLAY_BY_KIND[kind];
}

/**
 * POST /api/approvals/[id] — the CEO approves (commits to the live ledger) or
 * rejects (with a note) a field agent's submission.
 *
 * Maker ≠ Checker: the submitter can never approve their own submission, and
 * only `agency_owner` holds the `approve_records` capability.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const actor = await withDatabaseReady(() => resolveActorContext(request, body));
    const roleErr = requireRoles(actor, ["admin"], "review the approval queue");
    if (roleErr) return roleErr;

    if (!staffCan(actor, "approve_records")) {
      return forbiddenResponse(
        `Forbidden: only the agency owner (CEO) can approve or reject submissions. Your role is ${normalizeStaffRole(
          actor.staffRole
        )}.`
      );
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = decisionSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid decision" },
        { status: 400 }
      );
    }

    const [row] = await withDatabaseReady(() =>
      db
        .select()
        .from(pendingApprovals)
        .where(
          and(
            eq(pendingApprovals.id, id),
            eq(pendingApprovals.agencyId, actor.agencyId)
          )
        )
        .limit(1)
    );

    if (!row) return notFoundResponse("Submission not found in this agency.");
    if (row.status !== "pending_approval") {
      return Response.json(
        {
          error: `This submission was already ${row.status.replace("_", " ")}.`,
          code: "ALREADY_REVIEWED",
          status: row.status,
        },
        { status: 409 }
      );
    }
    if (row.submittedByUserId && row.submittedByUserId === actor.userId) {
      return Response.json(
        {
          error:
            "Maker-Checker: you cannot approve your own submission. Ask another agency owner to review it.",
          code: "MAKER_CHECKER_VIOLATION",
        },
        { status: 403 }
      );
    }

    const kind = isPendingApprovalKind(row.kind) ? row.kind : "payment";

    // ---- Reject: nothing is written, the note is kept on the register. -----
    if (parsed.data.action === "reject") {
      const claimed = await withDatabaseReady(() =>
        claimApproval({
          id: row.id,
          agencyId: actor.agencyId,
          reviewer: { userId: actor.userId, name: actor.actorName || "Agency owner" },
          decision: "reject",
          note: parsed.data.note || "Rejected by the agency owner.",
        })
      );

      if (!claimed) {
        return Response.json(
          { error: "This submission was just reviewed by someone else.", code: "ALREADY_REVIEWED" },
          { status: 409 }
        );
      }

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "approval.rejected",
        entityType: "pending_approval",
        entityId: row.id,
        summary: `${actor.actorName || "Agency owner"} rejected a ${kind} submission from ${row.submittedByName || "a field agent"}: ${parsed.data.note || "no reason given"}.`,
        before: { status: "pending_approval" },
        after: { status: "rejected", note: parsed.data.note },
      });

      return Response.json(
        {
          ok: true,
          status: "rejected",
          message: "Submission rejected. Nothing was posted to the ledger.",
          reviewNote: parsed.data.note,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    // ---- Approve: claim the row, then replay the original submission. -----
    const claimed = await withDatabaseReady(() =>
      claimApproval({
        id: row.id,
        agencyId: actor.agencyId,
        reviewer: { userId: actor.userId, name: actor.actorName || "Agency owner" },
        decision: "approve",
        note: parsed.data.note,
      })
    );

    if (!claimed) {
      return Response.json(
        { error: "This submission was just reviewed by someone else.", code: "ALREADY_REVIEWED" },
        { status: 409 }
      );
    }

    const replay = resolveReplay(kind, row.source);
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(row.payload || "{}");
    } catch {
      payload = {};
    }

    const target = new URL(replay.path({ id: row.id, targetId: row.targetId }), request.url);
    const replayRequest = new NextRequest(target, {
      method: replay.method,
      headers: {
        "content-type": "application/json",
        cookie: request.headers.get("cookie") ?? "",
        "user-agent": request.headers.get("user-agent") ?? "",
        "x-forwarded-for": request.headers.get("x-forwarded-for") ?? "",
      },
      body: JSON.stringify(payload),
    });

    let replayResponse: Response;
    try {
      replayResponse = await replay.handler(replayRequest, {
        params: Promise.resolve({ id: row.targetId || row.id }),
      });
    } catch (error) {
      console.error("[POST /api/approvals/[id]] replay failed:", error);
      await finishApproval({
        id: row.id,
        agencyId: actor.agencyId,
        status: "pending_approval",
        note: "Approval replay failed — the submission is still pending.",
      });
      return Response.json(
        {
          error:
            "The approved record could not be committed. The submission is still pending — try again.",
          code: "REPLAY_FAILED",
        },
        { status: 500 }
      );
    }

    const replayJson = (await replayResponse.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;

    if (!replayResponse.ok) {
      // Roll the claim back so the CEO can fix the data and retry.
      await finishApproval({
        id: row.id,
        agencyId: actor.agencyId,
        status: "pending_approval",
        note:
          typeof replayJson.error === "string"
            ? `Commit failed: ${replayJson.error}`
            : "Commit failed — still pending.",
      });
      return Response.json(
        {
          error:
            typeof replayJson.error === "string"
              ? `Could not commit the record: ${replayJson.error}`
              : "Could not commit the record. The submission is still pending.",
          code: "COMMIT_FAILED",
          details: replayJson,
        },
        { status: 422 }
      );
    }

    const entityId = replay.entityId(replayJson);
    const approverName = actor.actorName || "Agency owner";

    // ---- Maker-Checker stamps on the ledger record ------------------------
    let stampedRecord: Record<string, unknown> | null = null;
    if (entityId && kind === "adjustment") {
      // A rent/deposit change is made against an existing tenant record: keep
      // whoever originally created it and stamp only the checker — unless the
      // record has no creator yet, in which case the submitter becomes it.
      const [existing] = await withDatabaseReady(() =>
        db
          .select({
            createdByUserId: tenants.createdByUserId,
            createdByName: tenants.createdByName,
          })
          .from(tenants)
          .where(and(eq(tenants.id, entityId), eq(tenants.agencyId, actor.agencyId)))
          .limit(1)
      );
      const base = {
        approvedByUserId: actor.userId,
        approvedByName: approverName,
        approvalStatus: "approved" as const,
        updatedAt: new Date(),
      };
      const stamp = existing?.createdByName
        ? base
        : {
            ...base,
            createdByUserId: row.submittedByUserId,
            createdByName: row.submittedByName,
          };
      await withDatabaseReady(async () => {
        const [stamped] = await db
          .update(tenants)
          .set(stamp)
          .where(and(eq(tenants.id, entityId), eq(tenants.agencyId, actor.agencyId)))
          .returning();
        stampedRecord = (stamped as Record<string, unknown>) ?? null;
      });
    }
    if (entityId && (kind === "payment" || kind === "tenant")) {
      const stamp = {
        createdByUserId: row.submittedByUserId,
        createdByName: row.submittedByName,
        approvedByUserId: actor.userId,
        approvedByName: approverName,
        approvalStatus: "approved",
        updatedAt: new Date(),
      };
      await withDatabaseReady(async () => {
        if (kind === "payment") {
          const [stamped] = await db
            .update(payments)
            .set(stamp)
            .where(
              and(eq(payments.id, entityId), eq(payments.agencyId, actor.agencyId))
            )
            .returning();
          stampedRecord = (stamped as Record<string, unknown>) ?? null;
          // Maker-Checker approval is the moment the receipt becomes signed.
          await stampApprovedPayment({
            agencyId: actor.agencyId,
            paymentId: entityId,
            approvedByRole: actor.staffRole || actor.role,
          }).catch(() => null);
        } else {
          const [stamped] = await db
            .update(tenants)
            .set(stamp)
            .where(
              and(eq(tenants.id, entityId), eq(tenants.agencyId, actor.agencyId))
            )
            .returning();
          stampedRecord = (stamped as Record<string, unknown>) ?? null;
        }
      });
    }

    await withDatabaseReady(() =>
      finishApproval({
        id: row.id,
        agencyId: actor.agencyId,
        status: "approved",
        appliedEntityId: entityId,
      })
    );

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "approval.approved",
      entityType: kind === "payment" ? "payment" : kind,
      entityId: entityId || row.id,
      summary: `${approverName} approved ${row.submittedByName || "a field agent"}'s ${kind} submission${
        parsed.data.note ? ` — ${parsed.data.note}` : ""
      }. Committed to the live ledger${entityId ? ` as ${entityId}` : ""}.`,
      before: { status: "pending_approval", submittedBy: row.submittedByName },
      after: {
        status: "approved",
        approvedBy: approverName,
        entityId,
        makerChecker: `Created by ${row.submittedByName || "field agent"} · Approved by ${approverName}`,
      },
    });

    return Response.json(
      {
        ok: true,
        status: "approved",
        appliedEntityId: entityId,
        message: `Approved. Record committed by ${approverName} on behalf of ${row.submittedByName || "the field agent"}.`,
        makerCheckerLine: `Created by ${row.submittedByName || "field agent"} · Approved by ${approverName}`,
        record: replayJson,
        /** The ledger row after the Created/Approved stamps were written. */
        stamped: stampedRecord,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[POST /api/approvals/[id]] Error:", error);
    return Response.json(
      { error: "Failed to review the submission" },
      { status: 500 }
    );
  }
}
