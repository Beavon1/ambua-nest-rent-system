import { NextRequest } from "next/server";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import {
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { buildCsv, csvResponse } from "@/lib/csv";

export const dynamic = "force-dynamic";

/**
 * GET /api/audit-logs — admin audit trail (newest first).
 *
 * Query: entityType, action, actorPortal, q (summary search), limit (≤200),
 * offset, format=csv. Always scoped to the caller's workspace.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(actor, ["admin"], "view the audit trail");
    if (denied) return denied;

    const sp = request.nextUrl.searchParams;
    const entityType = (sp.get("entityType") ?? "").trim();
    const action = (sp.get("action") ?? "").trim();
    const actorPortal = (sp.get("actorPortal") ?? "").trim();
    const q = (sp.get("q") ?? "").trim();
    const format = (sp.get("format") ?? "").toLowerCase();
    const limit = Math.min(Math.max(Number(sp.get("limit") ?? 100) || 100, 1), 200);
    const offset = Math.max(Number(sp.get("offset") ?? 0) || 0, 0);

    const filters: SQL[] = [eq(auditLogs.agencyId, actor.agencyId)];
    if (entityType) filters.push(eq(auditLogs.entityType, entityType));
    if (action) filters.push(eq(auditLogs.action, action));
    if (actorPortal) filters.push(eq(auditLogs.actorPortal, actorPortal));
    if (q) {
      const like = `%${q}%`;
      const search = or(
        ilike(auditLogs.summary, like),
        ilike(auditLogs.actorName, like),
        ilike(auditLogs.entityId, like)
      );
      if (search) filters.push(search);
    }

    const rows = await withDatabaseReady(async () =>
      db
        .select()
        .from(auditLogs)
        .where(and(...filters))
        .orderBy(desc(auditLogs.createdAt))
        .limit(format === "csv" ? 5000 : limit)
        .offset(format === "csv" ? 0 : offset)
    );

    const items = rows.map((row) => ({
      id: row.id,
      agencyId: row.agencyId,
      actorRole: row.actorRole,
      actorName: row.actorName,
      actorPortal: row.actorPortal,
      actorScope: row.actorScope,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      summary: row.summary,
      before: row.beforeJson,
      after: row.afterJson,
      createdAt: row.createdAt.toISOString(),
    }));

    if (format === "csv") {
      const csv = buildCsv(items, [
        { key: "createdAt", label: "Timestamp" },
        { key: "actorPortal", label: "Portal" },
        { key: "actorRole", label: "Role" },
        { key: "actorName", label: "Actor" },
        { key: "actorScope", label: "Scope" },
        { key: "action", label: "Action" },
        { key: "entityType", label: "Entity" },
        { key: "entityId", label: "Target ID" },
        { key: "summary", label: "Summary" },
        { key: "before", label: "Before" },
        { key: "after", label: "After" },
      ]);
      return csvResponse("audit-trail", csv);
    }

    return Response.json(
      { items, limit, offset },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/audit-logs] Error:", error);
    return Response.json({ error: "Failed to load audit logs" }, { status: 500 });
  }
}
