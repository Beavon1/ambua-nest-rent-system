import { releaseUnit } from "@/lib/move-out";
import { revokeTenantLinks } from "@/lib/portal-link-delivery";
import { isLiveUnitStatus } from "@/lib/unit-key";
import { lockPlotUnits } from "@/lib/unit-registry";
import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  moveOutSettlements,
  plots,
  systemNotifications,
  tenants,
  vacateNotices,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { getTodayISO } from "@/lib/format";
import {
  assertPlotScope,
  assertSameAgency,
  requireRoles,
  resolveActorContext,
  assertTenantScope,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const updateNoticeSchema = z.object({
  action: z
    .enum(["dispatch", "sign_online", "upload_signed", "complete", "cancel", "edit"])
    .optional()
    .default("edit"),
  caretakerName: z.string().trim().max(160).optional(),
  noticeBody: z.string().trim().max(5000).optional(),
  depositNotes: z.string().trim().max(1000).optional(),
  reason: z.string().trim().max(500).optional(),
  vacateDate: z.string().trim().optional(),
  tenantSignatureName: z.string().trim().max(160).optional(),
  tenantSignatureData: z.string().max(4_000_000).optional(),
  signedFileName: z.string().trim().max(260).optional(),
  signedFileUrl: z.string().max(6_000_000).optional(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );
    const denied = requireRoles(
      actor,
      ["admin", "caretaker", "tenant"],
      "update or dispatch vacate notices"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = updateNoticeSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid notice update" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(vacateNotices)
        .where(eq(vacateNotices.id, id))
        .limit(1);

      if (!existing) {
        return { error: "Vacate notice not found", status: 404 as const };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, existing.plotId))
        .limit(1);
      if (!plot) {
        return { error: "Plot not found", status: 404 as const };
      }

      const scopeErr = assertPlotScope(
        actor,
        plot,
        "update this vacate notice"
      );
      if (scopeErr) return { response: scopeErr };

      const tenantErr = assertTenantScope(
        actor,
        existing.tenantId,
        "update another tenant's vacate notice"
      );
      if (tenantErr) return { response: tenantErr };

      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, existing.tenantId))
        .limit(1);

      const today = getTodayISO();
      const now = new Date();
      const patch: Record<string, unknown> = { updatedAt: now };

      if (parsed.data.action === "dispatch") {
        patch.status = "dispatched";
        patch.caretakerDispatchedAt = today;
        if (parsed.data.caretakerName)
          patch.caretakerName = parsed.data.caretakerName;
        if (parsed.data.noticeBody) patch.noticeBody = parsed.data.noticeBody;
      } else if (parsed.data.action === "sign_online") {
        patch.status = "signed";
        patch.tenantSignedAt = today;
        patch.tenantSignatureName =
          parsed.data.tenantSignatureName || tenant?.fullName || "Tenant";
        patch.tenantSignatureData = parsed.data.tenantSignatureData || "";
        // Automatically update tenant status to "notice"
        await db
          .update(tenants)
          .set({ status: "notice", updatedAt: now })
          .where(and(eq(tenants.id, existing.tenantId), eq(tenants.status, "active")));
      } else if (parsed.data.action === "upload_signed") {
        patch.status = "signed";
        patch.tenantSignedAt = today;
        patch.tenantSignatureName =
          parsed.data.tenantSignatureName || tenant?.fullName || "Tenant";
        patch.signedFileName =
          parsed.data.signedFileName || "signed-30-day-notice.pdf";
        patch.signedFileUrl = parsed.data.signedFileUrl || "";
        await db
          .update(tenants)
          .set({ status: "notice", updatedAt: now })
          .where(and(eq(tenants.id, existing.tenantId), eq(tenants.status, "active")));
      } else if (parsed.data.action === "complete") {
        patch.status = "completed";
        if (tenant && isLiveUnitStatus(tenant.status)) {
          const [openMoveOut] = await db
            .select({ id: moveOutSettlements.id })
            .from(moveOutSettlements)
            .where(
              and(
                eq(moveOutSettlements.tenantId, tenant.id),
                eq(moveOutSettlements.status, "open")
              )
            )
            .limit(1);
          if (openMoveOut) {
            return {
              error: "This tenant's deposit settlement is still open. Complete the move-out instead.",
              status: 409 as const,
            };
          }
          await db.transaction(async (tx) => {
            await lockPlotUnits(tx, tenant.plotId);
            await releaseUnit(tx, tenant, actor.actorName || "Agency Admin");
          });
          await revokeTenantLinks(plot.agencyId, tenant.id);
        }
      } else if (parsed.data.action === "cancel") {
        patch.status = "cancelled";
      } else {
        if (parsed.data.noticeBody !== undefined)
          patch.noticeBody = parsed.data.noticeBody;
        if (parsed.data.depositNotes !== undefined)
          patch.depositNotes = parsed.data.depositNotes;
        if (parsed.data.reason !== undefined) patch.reason = parsed.data.reason;
        if (parsed.data.vacateDate !== undefined)
          patch.vacateDate = parsed.data.vacateDate;
      }

      const [updated] = await db
        .update(vacateNotices)
        .set(patch)
        .where(eq(vacateNotices.id, id))
        .returning();

      if (
        plot &&
        (parsed.data.action === "sign_online" ||
          parsed.data.action === "upload_signed")
      ) {
        await db.insert(systemNotifications).values([
          {
            id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
            agencyId: plot.agencyId,
            recipientRole: "agent",
            category: "notice",
            title: `Signed 30-Day Notice — ${plot.name} (${tenant?.unitNumber ?? ""})`,
            message: `${tenant?.fullName ?? "Tenant"} signed the 30-Day Vacate Notice (vacate date: ${updated.vacateDate}).`,
            relatedId: updated.id,
          },
          {
            id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
            agencyId: plot.agencyId,
            recipientRole: "caretaker",
            category: "notice",
            title: `Signed 30-Day Notice — ${plot.name} (${tenant?.unitNumber ?? ""})`,
            message: `${tenant?.fullName ?? "Tenant"} signed the 30-Day Vacate Notice. Printable copies ready for handover.`,
            relatedId: updated.id,
          },
        ]);
      }

      return { notice: updated, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ notice: result.notice });
  } catch (error) {
    console.error("[PATCH /api/notices/[id]] Error:", error);
    return Response.json(
      { error: "Failed to update notice" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(actor, ["admin"], "delete vacate notices");
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(vacateNotices)
        .where(eq(vacateNotices.id, id))
        .limit(1);
      if (!existing) return { error: "Notice not found", status: 404 as const };
      const agErr = assertSameAgency(actor, existing.agencyId, "vacate notice");
      if (agErr) return { response: agErr };

      const [row] = await db
        .delete(vacateNotices)
        .where(eq(vacateNotices.id, id))
        .returning();
      return { deleted: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json({ deleted: true, id: result.deleted.id });
  } catch (error) {
    console.error("[DELETE /api/notices/[id]] Error:", error);
    return Response.json({ error: "Failed to delete notice" }, { status: 500 });
  }
}
