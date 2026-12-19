import { NextRequest } from "next/server";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { landlordAgreements } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { requireActorScope, requireRoles, resolveActorContext } from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import {
  AGREEMENT_STATUS,
  agreementWhatsAppMessage,
  createLandlordAgreement,
} from "@/lib/landlord-agreements";
import { dispatchWhatsAppDetached } from "@/lib/whatsapp-dispatch";
import { formatEAT } from "@/lib/time-eat";

export const dynamic = "force-dynamic";

function baseUrl(request: NextRequest): string {
  const configured = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  const proto = request.headers.get("x-forwarded-proto") ?? "https";
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
  return host ? `${proto}://${host}` : "";
}

/** GET /api/landlord-agreements — agreements for the agency (admin only). */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(
      actor,
      ["admin"],
      "Only an agency admin can review landlord agreements."
    );
    if (denied) return denied;

    const rows = await db
      .select()
      .from(landlordAgreements)
      .where(eq(landlordAgreements.agencyId, actor.agencyId))
      .orderBy(desc(landlordAgreements.createdAt))
      .limit(200);

    return Response.json(
      {
        agreements: rows.map((row) => ({
          id: row.id,
          landlordName: row.landlordName,
          landlordPhone: row.landlordPhone,
          landlordIdRef: row.landlordIdRef,
          plotIds: safeArray(row.plotIdsJson),
          plotNames: safeArray(row.plotNamesJson),
          managementFeeRate: row.managementFeeRate,
          payoutDay: row.payoutDay,
          payoutRules: row.payoutRules,
          status: row.status,
          signedAt: row.signedAt,
          signedAtLabel: row.signedAt ? formatEAT(row.signedAt) : "",
          signerName: row.signerName,
          signerPhone: row.signerPhone,
          signatureMethod: row.signatureMethod,
          documentHash: row.documentHash,
          effectiveFrom: row.effectiveFrom,
          signPath: row.signToken ? `/agreement/${row.signToken}` : "",
          createdAt: row.createdAt.toISOString(),
        })),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

const createSchema = z.object({
  landlordName: z.string().trim().min(2, "Enter the landlord's name").max(120),
  landlordPhone: z.string().trim().min(9, "Enter the landlord's phone").max(30),
  landlordIdRef: z.string().trim().max(40).optional().default(""),
  plotIds: z.array(z.string().trim().min(1)).min(1, "Choose at least one property").max(60),
  managementFeeRate: z.coerce.number().min(0).max(6).optional().default(5),
  payoutDay: z.coerce.number().int().min(1).max(28).optional().default(11),
  payoutRules: z.string().trim().max(2000).optional().default(""),
  sendWhatsApp: z.boolean().optional().default(true),
});

/** POST /api/landlord-agreements — draft an agreement and mint the sign link. */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(
      actor,
      ["admin"],
      "Only an agency admin can draft landlord agreements."
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = createSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid agreement payload" },
        { status: 400 }
      );
    }

    const result = await createLandlordAgreement({
      agencyId: actor.agencyId,
      landlordName: parsed.data.landlordName,
      landlordPhone: parsed.data.landlordPhone,
      landlordIdRef: parsed.data.landlordIdRef,
      plotIds: parsed.data.plotIds,
      managementFeeRate: parsed.data.managementFeeRate,
      payoutDay: parsed.data.payoutDay,
      payoutRules: parsed.data.payoutRules,
      createdBy: actor.actorName || "Admin",
    });

    if (!result.ok) {
      return Response.json({ error: result.error }, { status: 400 });
    }

    const signUrl = `${baseUrl(request)}${result.signPath ?? ""}`;
    if (parsed.data.sendWhatsApp) {
      dispatchWhatsAppDetached({
        agencyId: actor.agencyId,
        to: parsed.data.landlordPhone,
        urgent: true,
        idempotencyKey: `agreement:${result.agreementId}:invite`,
        relatedType: "agreement",
        body: agreementWhatsAppMessage({
          landlordName: parsed.data.landlordName,
          plotNames: result.plotNames ?? [],
          managementFeeRate: result.managementFeeRate ?? 5,
          payoutDay: result.payoutDay ?? 11,
          signUrl,
        }),
      });
    }

    return Response.json(
      {
        ok: true,
        agreementId: result.agreementId,
        signUrl,
        managementFeeRate: result.managementFeeRate,
        payoutDay: result.payoutDay,
        plotNames: result.plotNames,
        message: `Agreement drafted for ${parsed.data.landlordName}.`,
      },
      { status: 201 }
    );
  });
}

function safeArray(json: string): string[] {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export { AGREEMENT_STATUS };
