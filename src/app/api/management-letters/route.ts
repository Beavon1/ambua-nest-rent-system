import { NextRequest } from "next/server";
import { db } from "@/db";
import { agencies, managementLetters, plots } from "@/db/schema";
import { DEFAULT_AGENCY_ID, withDatabaseReady } from "@/db/bootstrap";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { buildManagementRequestLetter } from "@/lib/management-letter";
import { commissionLabel, resolvePlotTerms } from "@/lib/plot-terms";
import { logAuditEntry } from "@/lib/whatsapp-receipt";
import {
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const createLetterSchema = z.object({
  agencyId: z.string().trim().optional(),
  plotId: z.string().trim().optional().default(""),
  landlordName: z.string().trim().min(1, "Landlord name is required").max(160),
  landlordPhone: z.string().trim().max(60).optional().default(""),
  landlordEmail: z.string().trim().max(140).optional().default(""),
  propertyName: z.string().trim().min(1, "Property/Plot name is required").max(160),
  propertyLocation: z.string().trim().max(200).optional().default(""),
  unitCount: z.coerce.number().int().min(0).max(5000).optional().default(0),
  commissionRate: z.coerce.number().min(0).max(100).optional(),
  customTerms: z.string().trim().max(3000).optional().default(""),
  letterSubject: z.string().trim().max(260).optional().default(""),
  letterBody: z.string().trim().max(12000).optional().default(""),
  status: z.enum(["draft", "sent", "accepted"]).optional().default("draft"),
  sentChannel: z.string().trim().max(40).optional().default(""),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(actor, ["admin"], "view management letters");
    if (denied) return denied;

    const rows = await withDatabaseReady(async () => {
      if (actor.role !== "admin") return [];
      return db
        .select()
        .from(managementLetters)
        .where(eq(managementLetters.agencyId, actor.agencyId))
        .orderBy(desc(managementLetters.updatedAt));
    });
    return Response.json({ letters: rows });
  } catch (error) {
    console.error("[GET /api/management-letters] Error:", error);
    return Response.json(
      { error: "Failed to load management request letters" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );
    const denied = requireRoles(
      actor,
      ["admin"],
      "create Property Management Request Letters"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = createLetterSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid letter payload" },
        { status: 400 }
      );
    }

    const created = await withDatabaseReady(async () => {
      const agencyId = actor.agencyId || DEFAULT_AGENCY_ID;
      const [ag] = await db
        .select()
        .from(agencies)
        .where(eq(agencies.id, agencyId))
        .limit(1);
      const agencyRow = ag ?? null;

      const [plot] = parsed.data.plotId
        ? await db
            .select()
            .from(plots)
            .where(and(eq(plots.id, parsed.data.plotId), eq(plots.agencyId, agencyId)))
            .limit(1)
        : [];
      const terms = resolvePlotTerms(plot, agencyRow);
      // 0 stands for "no percentage": a flat-fee plot, or none sent.
      if (parsed.data.commissionRate) {
        terms.commissionType = "percent";
        terms.commissionRate = parsed.data.commissionRate;
        terms.commissionFlat = 0;
      }

      const generated = buildManagementRequestLetter({
        agencyName: agencyRow?.name || "",
        agencyDisplayName: agencyRow?.displayName || agencyRow?.name || "",
        agencyPhone: agencyRow?.phone || "",
        agencySecondaryPhone: agencyRow?.secondaryPhone || "",
        agencyEmail: agencyRow?.email || "",
        agencyAddress: agencyRow?.address || "",
        paybillNumber: agencyRow?.paybillNumber || "",
        landlordName: parsed.data.landlordName,
        landlordPhone: parsed.data.landlordPhone,
        landlordEmail: parsed.data.landlordEmail,
        propertyName: parsed.data.propertyName,
        propertyLocation: parsed.data.propertyLocation,
        unitCount: parsed.data.unitCount,
        terms,
        customTerms: parsed.data.customTerms,
      });

      const now = new Date();
      const id = `mgl-${crypto.randomUUID().slice(0, 12)}`;
      const [row] = await db
        .insert(managementLetters)
        .values({
          id,
          agencyId: agencyId!,
          plotId: parsed.data.plotId,
          landlordName: parsed.data.landlordName,
          landlordPhone: parsed.data.landlordPhone,
          landlordEmail: parsed.data.landlordEmail,
          propertyName: parsed.data.propertyName,
          propertyLocation: parsed.data.propertyLocation,
          unitCount: parsed.data.unitCount,
          commissionRate: terms.commissionRate,
          customTerms: parsed.data.customTerms,
          letterSubject: parsed.data.letterSubject || generated.subject,
          letterBody: parsed.data.letterBody || generated.body,
          status: parsed.data.status,
          sentChannel: parsed.data.sentChannel,
          sentAt: parsed.data.status === "sent" ? now.toISOString() : "",
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await logAuditEntry({
        agencyId: agencyId!,
        actorRole: "admin",
        actorName: agencyRow?.agentSignatureName || "Managing Agent",
        action: "management_letter_created",
        entityType: "management_letter",
        entityId: row.id,
        summary: `Drafted Property Management Request Letter for ${row.landlordName} — ${row.propertyName} (${row.unitCount} units, ${commissionLabel(terms)} commission).`,
      });

      return row;
    });

    return Response.json({ letter: created }, { status: 201 });
  } catch (error) {
    console.error("[POST /api/management-letters] Error:", error);
    return Response.json(
      { error: "Failed to save management request letter" },
      { status: 500 }
    );
  }
}
