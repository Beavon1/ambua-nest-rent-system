import { NextRequest } from "next/server";
import { db } from "@/db";
import { managementLetters } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { logAuditEntry } from "@/lib/whatsapp-receipt";
import {
  assertSameAgency,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const updateLetterSchema = z.object({
  landlordName: z.string().trim().min(1).max(160).optional(),
  landlordPhone: z.string().trim().max(60).optional(),
  landlordEmail: z.string().trim().max(140).optional(),
  propertyName: z.string().trim().min(1).max(160).optional(),
  propertyLocation: z.string().trim().max(200).optional(),
  unitCount: z.coerce.number().int().min(0).max(5000).optional(),
  commissionRate: z.coerce.number().min(0).max(100).optional(),
  customTerms: z.string().trim().max(3000).optional(),
  letterSubject: z.string().trim().max(260).optional(),
  letterBody: z.string().trim().max(12000).optional(),
  status: z.enum(["draft", "sent", "accepted"]).optional(),
  sentChannel: z.string().trim().max(40).optional(),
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
      ["admin"],
      "update Property Management Request Letters"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = updateLetterSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid letter update" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(managementLetters)
        .where(eq(managementLetters.id, id))
        .limit(1);
      if (!existing) return { error: "Letter not found", status: 404 as const };
      const agErr = assertSameAgency(actor, existing.agencyId, "letter");
      if (agErr) return { response: agErr };

      const now = new Date();
      const patch: Record<string, unknown> = {
        ...parsed.data,
        updatedAt: now,
      };
      if (parsed.data.status === "sent") {
        patch.sentAt = now.toISOString();
      }
      const [row] = await db
        .update(managementLetters)
        .set(patch)
        .where(eq(managementLetters.id, id))
        .returning();

      if (row && parsed.data.status === "sent") {
        await logAuditEntry({
          agencyId: row.agencyId,
          actorRole: "admin",
          actorName: "Managing Agent",
          action: "management_letter_sent",
          entityType: "management_letter",
          entityId: row.id,
          summary: `Shared Property Management Request Letter to ${row.landlordName} (${row.propertyName}) via ${parsed.data.sentChannel || "direct"}.`,
        });
      }

      return { letter: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json({ letter: result.letter });
  } catch (error) {
    console.error("[PATCH /api/management-letters/[id]] Error:", error);
    return Response.json(
      { error: "Failed to update letter" },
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
    const denied = requireRoles(
      actor,
      ["admin"],
      "delete Property Management Request Letters"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(managementLetters)
        .where(eq(managementLetters.id, id))
        .limit(1);
      if (!existing) return { error: "Letter not found", status: 404 as const };
      const agErr = assertSameAgency(actor, existing.agencyId, "letter");
      if (agErr) return { response: agErr };

      const [row] = await db
        .delete(managementLetters)
        .where(eq(managementLetters.id, id))
        .returning();
      return { deleted: row, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json({ deleted: true, id: result.deleted.id });
  } catch (error) {
    console.error("[DELETE /api/management-letters/[id]] Error:", error);
    return Response.json(
      { error: "Failed to delete letter" },
      { status: 500 }
    );
  }
}
