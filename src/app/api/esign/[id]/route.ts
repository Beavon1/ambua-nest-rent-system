import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import { resolveAgencySignature } from "@/lib/signature-vault";
import { clientIpFromRequest } from "@/lib/rate-limit";
import {
  getDocumentBundle,
  issueDocument,
  mintSigningToken,
  reissueDocument,
  signDocument,
  verifyDocumentHash,
  voidDocument,
} from "@/lib/esign";
import {
  isEsignParty,
  requiredParties,
  statusLabel,
  type EsignDocType,
} from "@/lib/esign-types";

export const dynamic = "force-dynamic";

/**
 * One e-signing document: detail (with the immutable audit trail) and the
 * lifecycle actions.
 *
 * `issue` / `void` / `reissue` / `resend` are owner-or-office only. `sign` lets
 * the agency sign its own side from the console — the agency is the first party,
 * so the office must be able to sign without emailing itself a link.
 */
const bodySchema = z.object({
  action: z.enum(["issue", "sign", "void", "reissue", "resend"]),
  reason: z.string().trim().max(400).optional().default(""),
  party: z.enum(["agency", "landlord", "tenant"]).optional(),
  signerName: z.string().trim().max(120).optional().default(""),
  signatureDataUrl: z.string().max(1_200_000).optional().default(""),
  typedSignature: z.string().trim().max(120).optional().default(""),
  notes: z.string().trim().max(400).optional().default(""),
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "view an agreement");
    if (roleErr) return roleErr;

    const { id } = await params;
    const bundle = await withDatabaseReady(() => getDocumentBundle(actor.agencyId, id));
    if (!bundle) {
      return Response.json(
        { error: "Agreement not found in this agency.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const required = requiredParties(bundle.document.docType as EsignDocType);
    const signedParties = bundle.signatures.map((signature) => signature.party);

    return Response.json(
      {
        document: {
          ...bundle.document,
          createdAt: bundle.document.createdAt.toISOString(),
          updatedAt: bundle.document.updatedAt.toISOString(),
        },
        payload: bundle.payload,
        plotName: bundle.plotName,
        signatures: bundle.signatures.map((signature) => ({
          ...signature,
          createdAt: signature.createdAt.toISOString(),
        })),
        tokens: bundle.tokens,
        requiredParties: required,
        pendingParties: required.filter((party) => !signedParties.includes(party)),
        hashValid: verifyDocumentHash(bundle.payload, bundle.document.documentHash),
        canManage:
          actor.role === "admin" &&
          staffCan(actor, "approve_records"),
        canSignAgency:
          actor.role === "admin" && staffCan(actor, "approve_records"),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/esign/:id] Error:", error);
    return Response.json({ error: "Failed to load the agreement" }, { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(actor, ["admin"], "manage an agreement");
    if (roleErr) return roleErr;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    if (!staffCan(actor, "approve_records")) {
      return forbiddenResponse(
        "Only the agency owner or office manager can manage agreements."
      );
    }

    const parsed = bodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid request",
          code: "INVALID_INPUT",
        },
        { status: 400 }
      );
    }

    const { id } = await params;
    const input = parsed.data;

    if (input.action === "issue") {
      const result = await withDatabaseReady(() =>
        issueDocument({
          agencyId: actor.agencyId,
          documentId: id,
          actorName: actor.actorName || "Agency office",
        })
      );
      if (!result.ok) {
        return Response.json({ error: result.error, code: result.code }, { status: result.status ?? 400 });
      }
      return Response.json({
        ok: true,
        status: result.document.status,
        links: result.links,
        message: `Issued — ${result.links.length} signing link(s) created.`,
      });
    }

    if (input.action === "sign") {
      if (input.party && isEsignParty(input.party) && input.party !== "agency") {
        return forbiddenResponse(
          "The landlord and tenant sign through their own tokenized links."
        );
      }
      /**
       * The signature block must carry the official Managing Agent name saved
       * in Settings → Signatures, not the generic login the operator happens to
       * hold. Explicit input always wins, then the vault, then the session.
       */
      const agencySignature = input.signerName
        ? null
        : await withDatabaseReady(() => resolveAgencySignature(actor.agencyId)).catch(
            () => null
          );
      const signerName =
        input.signerName ||
        agencySignature?.signerName ||
        actor.actorName ||
        "Agency office";

      const result = await withDatabaseReady(() =>
        signDocument({
          agencyId: actor.agencyId,
          documentId: id,
          party: "agency",
          signerName,
          signatureDataUrl: input.signatureDataUrl,
          typedSignature: input.typedSignature,
          notes: input.notes,
          ip: clientIpFromRequest(request),
          userAgent: request.headers.get("user-agent") ?? "",
        })
      );
      if (!result.ok) {
        return Response.json({ error: result.error, code: result.code }, { status: result.status ?? 400 });
      }
      return Response.json({
        ok: true,
        status: result.status,
        executed: result.executed,
        documentHash: result.signature.documentHash,
        message: `Signed — agreement is now ${statusLabel(result.status)}.`,
      });
    }

    if (input.action === "void") {
      const result = await withDatabaseReady(() =>
        voidDocument({
          agencyId: actor.agencyId,
          documentId: id,
          reason: input.reason,
          actorName: actor.actorName || "Agency office",
        })
      );
      if (!result.ok) {
        return Response.json({ error: result.error, code: result.code }, { status: result.status ?? 400 });
      }
      return Response.json({ ok: true, status: result.document.status });
    }

    if (input.action === "reissue") {
      const result = await withDatabaseReady(() =>
        reissueDocument({
          agencyId: actor.agencyId,
          documentId: id,
          actorName: actor.actorName || "Agency office",
        })
      );
      if (!result.ok) {
        return Response.json({ error: result.error, code: result.code }, { status: result.status ?? 400 });
      }
      return Response.json({
        ok: true,
        document: { id: result.document.id, reference: result.document.reference },
        message: `Re-issued as ${result.document.reference}.`,
      });
    }

    // resend
    const party = input.party;
    if (!party || !isEsignParty(party)) {
      return Response.json(
        { error: "Choose which party the link is for.", code: "PARTY_REQUIRED" },
        { status: 400 }
      );
    }
    const minted = await withDatabaseReady(() =>
      mintSigningToken({
        agencyId: actor.agencyId,
        documentId: id,
        party,
        actorName: actor.actorName || "Agency office",
      })
    );
    if (!minted.ok) {
      return Response.json({ error: minted.error, code: minted.code }, { status: minted.status ?? 400 });
    }
    return Response.json({
      ok: true,
      party,
      token: minted.token,
      expiresAt: minted.expiresAt,
      url: `/sign/document/${minted.token}`,
    });
  } catch (error) {
    console.error("[POST /api/esign/:id] Error:", error);
    return Response.json({ error: "Failed to update the agreement" }, { status: 500 });
  }
}
