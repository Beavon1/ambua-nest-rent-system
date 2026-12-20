import { z } from "zod";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { plots } from "@/db/schema";
import { resolvePortalLink } from "@/lib/portal-link-server";
import { writeAuditLog } from "@/lib/audit";
import { getVaultEntry, saveVaultEntry } from "@/lib/signature-vault";
import { stampSnapshot } from "@/lib/signature-types";

export const dynamic = "force-dynamic";

/**
 * The landlord's own signature & stamp, saved from the landlord portal.
 *
 * A landlord link only ever touches the signatures of the landlord(s) it owns —
 * the name comes from the link's plots, never from the request body, and the
 * caretaker role is refused outright.
 */
const stampSchema = z.object({
  mode: z.enum(["none", "vector", "image"]).optional().default("none"),
  imageUrl: z.string().max(1_500_000).optional().default(""),
  entityName: z.string().trim().max(60).optional().default(""),
  tagline: z.string().trim().max(80).optional().default(""),
  registration: z.string().trim().max(60).optional().default(""),
  boxText: z.string().trim().max(60).optional().default(""),
  color: z.string().trim().max(9).optional().default("#064E3B"),
  rotation: z.number().finite().optional().default(-6),
  opacity: z.number().finite().optional().default(0.9),
});

const bodySchema = z.object({
  signerName: z.string().trim().max(120),
  signatureTitle: z.string().trim().max(120).optional().default("Landlord"),
  signatureUrl: z.string().max(1_200_000).optional().default(""),
  signatureKind: z.enum(["drawn", "uploaded", "typed", ""]).optional().default(""),
  typedSignature: z.string().trim().max(120).optional().default(""),
  stamp: stampSchema.optional(),
});

/** The landlord name(s) this portal link belongs to, read from its own plots. */
async function landlordNamesForLink(
  agencyId: string,
  plotIds: string[]
): Promise<string[]> {
  if (!plotIds.length) return [];
  const owned = await db
    .select({ id: plots.id, landlordName: plots.landlordName })
    .from(plots)
    .where(eq(plots.agencyId, agencyId));
  const scoped = new Set(plotIds);
  const names = new Set<string>();
  for (const plot of owned) {
    if (scoped.has(plot.id) && plot.landlordName.trim()) names.add(plot.landlordName.trim());
  }
  return Array.from(names);
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLink(token);
    if (!resolved.ok) {
      return Response.json(
        { error: resolved.error, code: resolved.code },
        { status: resolved.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    const { link, role, plotIds } = resolved.value;
    if (role !== "landlord") {
      return Response.json(
        { error: "Only a landlord portal link can manage a landlord signature.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const names = await landlordNamesForLink(link.agencyId, plotIds);
    const landlordName = names[0] ?? "";
    const entry = landlordName
      ? await getVaultEntry({
          agencyId: link.agencyId,
          signerType: "landlord",
          signerKey: landlordName,
        })
      : null;

    return Response.json(
      {
        entry,
        landlordName,
        landlordNames: names,
        canEdit: true,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLink(token);
    if (!resolved.ok) {
      return Response.json(
        { error: resolved.error, code: resolved.code },
        { status: resolved.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    const { link, role, plotIds } = resolved.value;
    if (role !== "landlord") {
      return Response.json(
        { error: "Only a landlord portal link can save a landlord signature.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid request", code: "INVALID_INPUT" },
        { status: 400 }
      );
    }

    const names = await landlordNamesForLink(link.agencyId, plotIds);
    const landlordName = names[0] ?? link.recipientName ?? "";
    if (!landlordName) {
      return Response.json(
        { error: "This link is not attached to a landlord plot.", code: "NO_LANDLORD" },
        { status: 409 }
      );
    }

    const result = await saveVaultEntry({
      agencyId: link.agencyId,
      signerType: "landlord",
      signerKey: landlordName,
      signerName: parsed.data.signerName || landlordName,
      signatureTitle: parsed.data.signatureTitle || "Landlord",
      signatureUrl: parsed.data.signatureUrl,
      signatureKind: parsed.data.signatureKind,
      typedSignature: parsed.data.typedSignature,
      stamp: parsed.data.stamp ? stampSnapshot(parsed.data.stamp) : null,
      savedByName: `${landlordName} (landlord portal)`,
    });

    if (!result.ok) {
      return Response.json({ error: result.error, code: result.code }, { status: 400 });
    }

    await writeAuditLog({
      agencyId: link.agencyId,
      actorRole: "landlord",
      actorName: landlordName,
      actorPortal: "landlord",
      action: "signature.saved_landlord_portal",
      entityType: "signature_vault",
      entityId: result.entry.id,
      summary: `${landlordName} saved their signature${result.entry.stamp.mode !== "none" ? " and stamp" : ""} in the landlord portal.`,
      metadata: { stampMode: result.entry.stamp.mode },
    });

    return Response.json({ ok: true, entry: result.entry, landlordName });
  });
}
