import { withDatabaseReady } from "@/db/bootstrap";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import { resolveSigningToken, signDocument } from "@/lib/esign";
import { partyLabel, statusLabel, type EsignParty } from "@/lib/esign-types";

export const dynamic = "force-dynamic";

/**
 * Public signing endpoint (tokenized link).
 *
 * The token *is* the credential: it names one party on one document. It never
 * reveals another agency's data, never accepts a different party, and is burned
 * on use. No session or cookie is required, so a tenant can sign from a phone
 * straight from a WhatsApp link.
 */
const MAX_PER_MINUTE = 30;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;
    const limit = checkRateLimit({
      key: "esign-sign",
      identity: clientIpFromRequest(request),
      limit: MAX_PER_MINUTE,
      windowMs: 60_000,
    });
    if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

    const resolved = await withDatabaseReady(() => resolveSigningToken(token));
    if (!resolved.ok) {
      return Response.json(
        { error: resolved.error, code: resolved.code },
        { status: resolved.status, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { document, party, agency, payload } = resolved.value;
    const alreadySigned = document.status === "executed";

    /**
     * White-label rule: an external agency's document must never print the
     * platform owner's phone number. The seal on the document is the agency's
     * own, so blank the platform contact unless this IS the platform owner.
     */
    const safePayload =
      agency.isPlatformOwner || !payload.agency
        ? payload
        : { ...payload, agency: { ...payload.agency, phone: "" } };

    return Response.json(
      {
        document: {
          id: document.id,
          docType: document.docType,
          reference: document.reference,
          title: document.title,
          status: document.status,
          statusLabel: statusLabel(document.status),
          documentHash: document.documentHash,
          issuedAt: document.issuedAt,
          executedAt: document.executedAt,
          landlordName: document.landlordName,
          version: document.version,
        },
        party,
        partyLabel: partyLabel(party),
        payload: safePayload,
        agency: {
          name: agency.name,
          displayName: agency.displayName,
          logoUrl: agency.logoUrl,
          phone: agency.isPlatformOwner ? agency.phone : "",
          email: agency.contactEmail || agency.email,
          address: agency.registeredAddress || agency.address,
          currency: agency.currency,
          showPoweredBy: agency.showPoweredBy,
        },
        canSign: !alreadySigned && document.status !== "voided",
        alreadySigned,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/esign/sign/:token] Error:", error);
    return Response.json({ error: "Failed to load this signing link" }, { status: 500 });
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;
    const limit = checkRateLimit({
      key: "esign-sign-post",
      identity: clientIpFromRequest(request),
      limit: MAX_PER_MINUTE,
      windowMs: 60_000,
    });
    if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

    const body = (await request.json().catch(() => null)) as
      | {
          signerName?: string;
          signatureDataUrl?: string;
          typedSignature?: string;
          stamp?: Record<string, unknown> | null;
          consent?: boolean;
          notes?: string;
        }
      | null;

    if (!body?.consent) {
      return Response.json(
        {
          error: "Tick the consent box — an electronic signature is legally binding.",
          code: "CONSENT_REQUIRED",
        },
        { status: 400 }
      );
    }

    const resolved = await withDatabaseReady(() => resolveSigningToken(token));
    if (!resolved.ok) {
      return Response.json(
        { error: resolved.error, code: resolved.code },
        { status: resolved.status }
      );
    }

    const { document, party, token: tokenRow } = resolved.value;

    const result = await withDatabaseReady(() =>
      signDocument({
        agencyId: document.agencyId,
        documentId: document.id,
        party,
        signerName: body.signerName ?? "",
        signatureDataUrl: body.signatureDataUrl ?? "",
        typedSignature: body.typedSignature ?? "",
        stamp: (body.stamp as never) ?? null,
        notes: body.notes ?? "",
        tokenId: tokenRow.id,
        ip: clientIpFromRequest(request),
        userAgent: request.headers.get("user-agent") ?? "",
        requireToken: true,
      })
    );

    if (!result.ok) {
      return Response.json({ error: result.error, code: result.code }, { status: result.status ?? 400 });
    }

    return Response.json({
      ok: true,
      party: party as EsignParty,
      status: result.status,
      statusLabel: statusLabel(result.status),
      executed: result.executed,
      signedAt: result.signature.createdAt.toISOString(),
      documentHash: result.signature.documentHash,
      signatureHash: result.signature.signatureHash,
    });
  } catch (error) {
    console.error("[POST /api/esign/sign/:token] Error:", error);
    return Response.json({ error: "Failed to record the signature" }, { status: 500 });
  }
}
