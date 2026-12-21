import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  listAccessCodes,
  mintAccessCode,
  validateScopeExists,
} from "@/lib/access-codes";
import { forbiddenResponse, requireRoles, resolveActorContext } from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { recordAuthEvent } from "@/lib/auth-audit";
import { writeAuditLog } from "@/lib/audit";
import { clientIpFromRequest } from "@/lib/rate-limit";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const mintSchema = z.object({
  role: z.enum(["landlord", "caretaker", "tenant"]),
  landlordName: z.string().trim().max(160).optional().default(""),
  caretakerName: z.string().trim().max(160).optional().default(""),
  tenantId: z.string().trim().max(120).optional().default(""),
  label: z.string().trim().max(160).optional().default(""),
  expiresInDays: z.coerce.number().int().min(0).max(730).optional().default(180),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(
      actor,
      ["admin"],
      "manage portal access codes"
    );
    if (denied) return denied;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot view or manage portal access codes.");
    }

    const codes = await withDatabaseReady(() => listAccessCodes(actor.agencyId));
    return Response.json(
      { codes },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/auth/access-codes] Error:", error);
    return Response.json(
      { error: "Failed to load portal access codes" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body as Record<string, unknown> | null)
    );
    const denied = requireRoles(
      actor,
      ["admin"],
      "issue portal access codes"
    );
    if (denied) return denied;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot issue portal access codes.");
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = mintSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid access code request" },
        { status: 400 }
      );
    }

    const scopeCheck = await withDatabaseReady(() =>
      validateScopeExists(actor.agencyId, parsed.data.role, {
        landlordName: parsed.data.landlordName,
        caretakerName: parsed.data.caretakerName,
        tenantId: parsed.data.tenantId,
      })
    );
    if (scopeCheck) {
      return Response.json({ error: scopeCheck }, { status: 400 });
    }

    const minted = await withDatabaseReady(() =>
      mintAccessCode({
        agencyId: actor.agencyId,
        role: parsed.data.role,
        landlordName: parsed.data.landlordName,
        caretakerName: parsed.data.caretakerName,
        tenantId: parsed.data.tenantId,
        label: parsed.data.label,
        createdBy: actor.actorName || "Agency Admin",
        expiresInDays: parsed.data.expiresInDays,
      })
    );

    await recordAuthEvent({
      agencyId: actor.agencyId,
      role: parsed.data.role,
      event: "code_minted",
      actorName: actor.actorName,
      scopeLabel: minted.item.label || parsed.data.role,
      detail: `Portal code ${minted.item.id} issued`,
      ip: clientIpFromRequest(request),
      userAgent: request.headers.get("user-agent") ?? "",
    });

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "access_code_minted",
      entityType: "portal_access_code",
      entityId: minted.item.id,
      summary: `Issued a ${parsed.data.role} portal code${
        parsed.data.label ? ` ("${parsed.data.label}")` : ""
      }${parsed.data.expiresInDays ? `, valid ${parsed.data.expiresInDays} days` : ""}.`,
      after: {
        role: parsed.data.role,
        landlordName: parsed.data.landlordName,
        caretakerName: parsed.data.caretakerName,
        tenantId: parsed.data.tenantId,
        expiresInDays: parsed.data.expiresInDays,
      },
      ip: clientIpFromRequest(request),
      userAgent: request.headers.get("user-agent") ?? "",
    });

    // The plaintext code is returned exactly once and never stored.
    return Response.json(
      {
        ok: true,
        code: minted.code,
        item: minted.item,
        portalPath:
          parsed.data.role === "landlord"
            ? "/portal/landlord"
            : parsed.data.role === "caretaker"
            ? "/portal/caretaker"
            : "/portal/tenant",
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[POST /api/auth/access-codes] Error:", error);
    return Response.json(
      { error: "Failed to issue portal access code" },
      { status: 500 }
    );
  }
}
