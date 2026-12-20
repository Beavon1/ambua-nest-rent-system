import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { plots, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import { createDocument, listDocuments } from "@/lib/esign";

export const dynamic = "force-dynamic";

/**
 * E-signing documents (tenancy + property management agreements).
 *
 * `agency_id` and the actor always come from the session. Field agents may read
 * the register (they hand documents to tenants) but only the owner/office can
 * draft, issue, void or re-issue — those actions change what a tenant signs.
 */
const createSchema = z.object({
  action: z.literal("create").default("create"),
  docType: z.enum(["tenancy", "management"]),
  plotId: z.string().trim().min(1).max(80),
  tenantId: z.string().trim().max(80).optional().default(""),
  agreementId: z.string().trim().max(80).optional().default(""),
  notes: z.string().trim().max(20_000).optional().default(""),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "view agreements");
    if (roleErr) return roleErr;

    const status = request.nextUrl.searchParams.get("status") ?? "";
    const docType = request.nextUrl.searchParams.get("docType") ?? "";

    const [documents, plotRows] = await withDatabaseReady(() =>
      Promise.all([
        listDocuments({ agencyId: actor.agencyId, status, docType }),
        db
          .select({
            id: plots.id,
            name: plots.name,
            landlordName: plots.landlordName,
            collectionMode: plots.collectionMode,
            commissionRate: plots.commissionRate,
          })
          .from(plots)
          .where(eq(plots.agencyId, actor.agencyId)),
      ])
    );

    const tenantRows = await withDatabaseReady(() =>
      db
        .select({
          id: tenants.id,
          fullName: tenants.fullName,
          unitNumber: tenants.unitNumber,
          plotId: tenants.plotId,
          status: tenants.status,
        })
        .from(tenants)
        .where(and(eq(tenants.agencyId, actor.agencyId), eq(tenants.status, "active")))
    );

    return Response.json(
      {
        documents,
        plots: plotRows,
        tenants: tenantRows,
        canDraft: actor.role === "admin" && staffCan(actor, "approve_records"),
        canRead: true,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/esign] Error:", error);
    return Response.json({ error: "Failed to load agreements" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(actor, ["admin"], "draft an agreement");
    if (roleErr) return roleErr;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    if (!staffCan(actor, "approve_records")) {
      return forbiddenResponse(
        "Only the agency owner or office manager can draft agreements."
      );
    }

    const parsed = createSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid request",
          code: "INVALID_INPUT",
        },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(() =>
      createDocument({
        agencyId: actor.agencyId,
        docType: parsed.data.docType,
        plotId: parsed.data.plotId,
        tenantId: parsed.data.tenantId,
        agreementId: parsed.data.agreementId,
        notes: parsed.data.notes,
        createdByName: actor.actorName || "Agency office",
      })
    );

    if (!result.ok) {
      return Response.json(
        { error: result.error, code: result.code },
        { status: result.status ?? 400 }
      );
    }

    return Response.json(
      {
        ok: true,
        document: {
          id: result.document.id,
          reference: result.document.reference,
          docType: result.document.docType,
          status: result.document.status,
          documentHash: result.document.documentHash,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("[POST /api/esign] Error:", error);
    return Response.json({ error: "Failed to draft the agreement" }, { status: 500 });
  }
}
