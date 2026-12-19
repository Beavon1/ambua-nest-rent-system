import { NextRequest } from "next/server";
import { db } from "@/db";
import { pendingApprovals, plots, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, desc, eq, inArray } from "drizzle-orm";
import {
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import {
  APPROVAL_KIND_LABELS,
  buildPendingApprovalItem,
} from "@/lib/approvals";
import { normalizeStaffRole, staffCan } from "@/lib/staff";
import type { PendingApprovalStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

const STATUSES: PendingApprovalStatus[] = [
  "pending_approval",
  "approved",
  "rejected",
];

/**
 * GET /api/approvals — the Maker-Checker register for this agency.
 *
 * CEO / office manager: the whole queue. Field agent: only their own
 * submissions (so they can see what is still waiting).
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "view the approval queue");
    if (roleErr) return roleErr;

    const statusParam = request.nextUrl.searchParams.get("status") ?? "";
    const status = (STATUSES as string[]).includes(statusParam)
      ? (statusParam as PendingApprovalStatus)
      : "pending_approval";

    const staffRole = normalizeStaffRole(actor.staffRole);
    const isFieldAgent = staffRole === "field_agent";

    const rows = await withDatabaseReady(() =>
      db
        .select()
        .from(pendingApprovals)
        .where(
          and(
            eq(pendingApprovals.agencyId, actor.agencyId),
            eq(pendingApprovals.status, status),
            isFieldAgent
              ? eq(pendingApprovals.submittedByUserId, actor.userId)
              : undefined
          )
        )
        .orderBy(desc(pendingApprovals.createdAt))
        .limit(200)
    );

    const plotIds = Array.from(new Set(rows.map((row) => row.plotId).filter(Boolean)));
    const tenantIds = Array.from(
      new Set(rows.map((row) => row.tenantId).filter(Boolean))
    );
    const plotRows = plotIds.length
      ? await db
          .select({ id: plots.id, name: plots.name })
          .from(plots)
          .where(and(eq(plots.agencyId, actor.agencyId), inArray(plots.id, plotIds)))
      : [];
    const tenantRows = tenantIds.length
      ? await db
          .select({ id: tenants.id, fullName: tenants.fullName })
          .from(tenants)
          .where(and(eq(tenants.agencyId, actor.agencyId), inArray(tenants.id, tenantIds)))
      : [];
    const plotNames = new Map(plotRows.map((row) => [row.id, row.name]));
    const tenantNames = new Map(tenantRows.map((row) => [row.id, row.fullName]));

    const items = rows.map((row) =>
      buildPendingApprovalItem(row as never, {
        plotName: plotNames.get(row.plotId) ?? "",
        tenantName: tenantNames.get(row.tenantId) ?? "",
      })
    );

    const pendingCountRows = await withDatabaseReady(() =>
      db
        .select({ id: pendingApprovals.id })
        .from(pendingApprovals)
        .where(
          and(
            eq(pendingApprovals.agencyId, actor.agencyId),
            eq(pendingApprovals.status, "pending_approval"),
            isFieldAgent
              ? eq(pendingApprovals.submittedByUserId, actor.userId)
              : undefined
          )
        )
    );

    return Response.json(
      {
        approvals: items,
        status,
        kindLabels: APPROVAL_KIND_LABELS,
        pendingCount: pendingCountRows.length,
        canApprove: staffCan(actor, "approve_records"),
        staffRole,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/approvals] Error:", error);
    return Response.json(
      { error: "Failed to load the approval queue" },
      { status: 500 }
    );
  }
}
