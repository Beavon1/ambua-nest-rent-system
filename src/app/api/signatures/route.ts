import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { plots } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import { writeAuditLog } from "@/lib/audit";
import {
  getVaultEntry,
  listVaultEntries,
  saveVaultEntry,
  tenantBelongsToAgency,
} from "@/lib/signature-vault";
import { isSignerType, normalizeSignerKey, stampSnapshot } from "@/lib/signature-types";

export const dynamic = "force-dynamic";

/**
 * Signature & stamp vault for the signed-in agency.
 *
 * Reads are staff-only and always `agency_id`-scoped from the session. Writes
 * that change where money/property documents are signed — the agency's own
 * Managing Agent signature and any landlord's signature/stamp — are CEO-only
 * (`edit_paybill`, the same owner-level gate used for payment rails). Landlords
 * save their own signature from the landlord portal instead
 * (`/api/portal/[token]/signature`).
 */
const stampSchema = z.object({
  mode: z.enum(["none", "vector", "image"]).optional().default("none"),
  imageUrl: z.string().max(1_500_000).optional().default(""),
  entityName: z.string().trim().max(60).optional().default(""),
  tagline: z.string().trim().max(80).optional().default(""),
  registration: z.string().trim().max(60).optional().default(""),
  boxText: z.string().trim().max(60).optional().default(""),
  color: z.string().trim().max(9).optional().default("#0F3D2E"),
  rotation: z.number().finite().optional().default(-6),
  opacity: z.number().finite().optional().default(0.9),
});

const bodySchema = z.object({
  signerType: z.enum(["agency", "landlord", "tenant"]),
  signerKey: z.string().trim().max(160).optional().default(""),
  signerName: z.string().trim().max(120),
  signatureTitle: z.string().trim().max(120).optional().default(""),
  signatureUrl: z.string().max(1_200_000).optional().default(""),
  signatureKind: z.enum(["drawn", "uploaded", "typed", ""]).optional().default(""),
  typedSignature: z.string().trim().max(120).optional().default(""),
  stamp: stampSchema.optional(),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "view the signature vault");
    if (roleErr) return roleErr;

    const signerType = request.nextUrl.searchParams.get("signerType") ?? "";
    const signerKey = request.nextUrl.searchParams.get("signerKey") ?? "";

    const payload = await withDatabaseReady(async () => {
      if (isSignerType(signerType)) {
        const entry = await getVaultEntry({
          agencyId: actor.agencyId,
          signerType,
          signerKey,
        });
        return { entry, agency: signerType === "agency" ? entry : null };
      }

      const entries = await listVaultEntries(actor.agencyId);
      const landlordRows = await db
        .select({ landlordName: plots.landlordName })
        .from(plots)
        .where(eq(plots.agencyId, actor.agencyId));
      const landlordNames = Array.from(
        new Set(
          landlordRows
            .map((row) => (row.landlordName || "").trim())
            .filter(Boolean)
        )
      ).sort((a, b) => a.localeCompare(b));

      return {
        agency: entries.find((entry) => entry.signerType === "agency") ?? null,
        landlords: entries.filter((entry) => entry.signerType === "landlord"),
        tenants: entries.filter((entry) => entry.signerType === "tenant"),
        landlordNames,
        /** Defaults the UI pre-fills: the agency's own name, from its branding. */
        defaults: { entityName: "", tagline: "", registration: "", boxText: "" },
        canManage: actor.role === "admin" && staffCan(actor, "edit_paybill"),
      };
    });

    return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[GET /api/signatures] Error:", error);
    return Response.json({ error: "Failed to load the signature vault" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(actor, ["admin"], "save a signature");
    if (roleErr) return roleErr;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    if (!staffCan(actor, "edit_paybill")) {
      return forbiddenResponse(
        "Only the agency owner can save agency or landlord signatures."
      );
    }

    const parsed = bodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid request", code: "INVALID_INPUT" },
        { status: 400 }
      );
    }
    const input = parsed.data;

    if (input.signerType === "tenant") {
      const belongs = await withDatabaseReady(() =>
        tenantBelongsToAgency(actor.agencyId, input.signerKey)
      );
      if (!belongs) {
        return Response.json(
          { error: "Tenant not found in this agency.", code: "TENANT_NOT_FOUND" },
          { status: 404 }
        );
      }
    }

    if (input.signerType === "landlord" && input.signerKey) {
      const key = normalizeSignerKey(input.signerKey);
      const landlordRows = await withDatabaseReady(() =>
        db
          .select({ landlordName: plots.landlordName })
          .from(plots)
          .where(eq(plots.agencyId, actor.agencyId))
      );
      const known = landlordRows.some(
        (row) => normalizeSignerKey(row.landlordName) === key
      );
      if (!known) {
        return Response.json(
          { error: "That landlord has no plot in this agency.", code: "LANDLORD_NOT_FOUND" },
          { status: 404 }
        );
      }
    }

    const result = await withDatabaseReady(() =>
      saveVaultEntry({
        agencyId: actor.agencyId,
        signerType: input.signerType,
        signerKey: input.signerType === "agency" ? "" : input.signerKey || input.signerName,
        signerName: input.signerName,
        signatureTitle: input.signatureTitle,
        signatureUrl: input.signatureUrl,
        signatureKind: input.signatureKind,
        typedSignature: input.typedSignature,
        stamp: input.stamp ? stampSnapshot(input.stamp) : null,
        savedByName: actor.actorName,
      })
    );

    if (!result.ok) {
      return Response.json(
        { error: result.error, code: result.code },
        { status: 400 }
      );
    }

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: `signature.saved_${input.signerType}`,
      entityType: "signature_vault",
      entityId: result.entry.id,
      summary: `Signature${result.entry.stamp.mode !== "none" ? " and stamp" : ""} saved for ${result.entry.signerName} (${input.signerType}).`,
      metadata: {
        signerType: input.signerType,
        stampMode: result.entry.stamp.mode,
        hasSignatureImage: Boolean(result.entry.signatureUrl),
      },
    });

    return Response.json({ ok: true, entry: result.entry });
  } catch (error) {
    console.error("[POST /api/signatures] Error:", error);
    return Response.json({ error: "Failed to save the signature" }, { status: 500 });
  }
}
