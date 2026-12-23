/**
 * Signature & stamp vault (server side).
 *
 * Every read and write is `agency_id`-scoped: a signature saved inside agency A
 * can never be read, stamped onto a document or printed on a receipt belonging
 * to agency B. The agency's own Managing Agent signature is the one printed on
 * approved receipts; landlords keep their own signature + custom stamp (e.g.
 * `BENOM ENTERPRISES`) for management agreements and Stage-3 receipt sign-off.
 */
import crypto from "crypto";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies, signatureVault, tenants } from "@/db/schema";
import {
  EMPTY_STAMP,
  isSignatureDataUrl,
  isStampDataUrl,
  normalizeHexColor,
  normalizeSignerKey,
  stampSnapshot,
  type SignatureKind,
  type SignatureVaultEntry,
  type SignerType,
  type StampSnapshot,
} from "./signature-types";

export interface SaveVaultInput {
  agencyId: string;
  signerType: SignerType;
  /** `''` for the agency, the landlord's name, or a tenant id. */
  signerKey?: string;
  signerName: string;
  signatureTitle?: string;
  /** PNG data URL of the signature ('' when only typing the name). */
  signatureUrl?: string;
  signatureKind?: SignatureKind | "";
  typedSignature?: string;
  stamp?: Partial<StampSnapshot> | null;
  savedByName: string;
}

function toEntry(row: typeof signatureVault.$inferSelect): SignatureVaultEntry {
  return {
    id: row.id,
    agencyId: row.agencyId,
    signerType: (row.signerType as SignerType) || "agency",
    signerKey: row.signerKey,
    signerName: row.signerName,
    signatureTitle: row.signatureTitle,
    signatureUrl: row.signatureUrl,
    signatureKind: (row.signatureKind as SignatureKind | "") || "",
    typedSignature: row.typedSignature,
    stamp: stampSnapshot({
      mode: (row.stampMode as StampSnapshot["mode"]) || "none",
      imageUrl: row.stampImageUrl,
      entityName: row.stampEntityName,
      tagline: row.stampTagline,
      registration: row.stampRegistration,
      boxText: row.stampBoxText,
      color: row.stampColor,
      rotation: row.stampRotation,
      opacity: row.stampOpacity,
    }),
    savedAt: row.savedAt,
    savedByName: row.savedByName,
  };
}

/** One signer's vault entry inside an agency (`null` when they have none yet). */
export async function getVaultEntry(input: {
  agencyId: string;
  signerType: SignerType;
  signerKey?: string;
}): Promise<SignatureVaultEntry | null> {
  const key = input.signerType === "agency" ? "" : normalizeSignerKey(input.signerKey ?? "");
  const [row] = await db
    .select()
    .from(signatureVault)
    .where(
      and(
        eq(signatureVault.agencyId, input.agencyId),
        eq(signatureVault.signerType, input.signerType),
        eq(signatureVault.signerKey, key)
      )
    )
    .limit(1);
  return row ? toEntry(row) : null;
}

export async function listVaultEntries(agencyId: string): Promise<SignatureVaultEntry[]> {
  const rows = await db
    .select()
    .from(signatureVault)
    .where(eq(signatureVault.agencyId, agencyId))
    .orderBy(asc(signatureVault.signerType), asc(signatureVault.signerKey));
  return rows.map(toEntry);
}

/**
 * Saves (or replaces) a signer's signature + stamp.
 *
 * The signature itself may be drawn/uploaded (PNG data URL) or typed. Anything
 * that is not a real image data URL is rejected rather than stored — a remote
 * URL here would let one agency point a receipt at somebody else's image.
 */
export async function saveVaultEntry(
  input: SaveVaultInput
): Promise<{ ok: true; entry: SignatureVaultEntry } | { ok: false; error: string; code: string }> {
  const signerName = (input.signerName ?? "").trim().slice(0, 120);
  if (!signerName) {
    return { ok: false, error: "Enter the signer's full name.", code: "NAME_REQUIRED" };
  }

  const signatureUrl = (input.signatureUrl ?? "").trim();
  if (signatureUrl && !isSignatureDataUrl(signatureUrl)) {
    return {
      ok: false,
      error: "The signature image must be a transparent PNG under ~600 KB.",
      code: "INVALID_SIGNATURE",
    };
  }

  const stamp = stampSnapshot(input.stamp ?? null);
  if (stamp.mode === "image" && !isStampDataUrl(stamp.imageUrl)) {
    return {
      ok: false,
      error: "The stamp image must be a PNG under ~800 KB.",
      code: "INVALID_STAMP",
    };
  }
  if (stamp.mode === "vector" && !stamp.entityName) {
    return {
      ok: false,
      error: "Give the digital stamp an entity name (e.g. BENOM ENTERPRISES).",
      code: "STAMP_ENTITY_REQUIRED",
    };
  }

  const typedSignature = (input.typedSignature ?? "").trim().slice(0, 120);
  const kind: SignatureKind | "" = signatureUrl
    ? input.signatureKind === "uploaded"
      ? "uploaded"
      : "drawn"
    : typedSignature
      ? "typed"
      : "";

  const key = input.signerType === "agency" ? "" : normalizeSignerKey(input.signerKey ?? signerName);
  if (input.signerType !== "agency" && !key) {
    return { ok: false, error: "Choose who this signature belongs to.", code: "SIGNER_REQUIRED" };
  }

  const now = new Date();
  const patch = {
    signerName,
    signatureTitle: (input.signatureTitle ?? "").trim().slice(0, 120),
    signatureUrl,
    signatureKind: kind,
    typedSignature,
    stampMode: stamp.mode,
    stampImageUrl: stamp.imageUrl,
    stampEntityName: stamp.entityName,
    stampTagline: stamp.tagline,
    stampRegistration: stamp.registration,
    stampBoxText: stamp.boxText,
    stampColor: normalizeHexColor(stamp.color, "#0F3D2E"),
    stampRotation: stamp.rotation,
    stampOpacity: stamp.opacity,
    savedAt: now.toISOString(),
    savedByName: (input.savedByName ?? "").trim().slice(0, 120),
    updatedAt: now,
  };

  const [row] = await db
    .insert(signatureVault)
    .values({
      id: `sig-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      signerType: input.signerType,
      signerKey: key,
      ...patch,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: [signatureVault.agencyId, signatureVault.signerType, signatureVault.signerKey],
      set: patch,
    })
    .returning();

  return { ok: true, entry: toEntry(row) };
}

export interface AgencySignatureResolution {
  signerName: string;
  signerTitle: string;
  signatureSnapshot: string;
  signatureKind: SignatureKind | "";
  stamp: StampSnapshot;
  /** Where the signature came from — useful in the receipt footer. */
  source: "vault" | "agency" | "none";
}

/**
 * The signature that must appear on an approved receipt.
 *
 * Prefers the vault entry saved by the owner in Settings → Signatures, then
 * falls back to the legacy `agencies.agent_signature_*` columns so existing
 * agencies keep printing a signed receipt without re-saving anything.
 */
export async function resolveAgencySignature(
  agencyId: string
): Promise<AgencySignatureResolution> {
  const entry = await getVaultEntry({ agencyId, signerType: "agency" });
  if (entry && (entry.signatureUrl || entry.typedSignature)) {
    return {
      signerName: entry.signerName,
      signerTitle: entry.signatureTitle || "Authorized Managing Agent",
      signatureSnapshot: entry.signatureUrl || entry.typedSignature,
      signatureKind: entry.signatureUrl ? entry.signatureKind || "drawn" : "typed",
      stamp: entry.stamp,
      source: "vault",
    };
  }

  const [agency] = await db
    .select({
      name: agencies.name,
      agentSignatureName: agencies.agentSignatureName,
      agentSignatureTitle: agencies.agentSignatureTitle,
      agentSignatureUrl: agencies.agentSignatureUrl,
      stampMode: agencies.stampMode,
      stampImageUrl: agencies.stampImageUrl,
      stampTitle: agencies.stampTitle,
      stampSubtitle: agencies.stampSubtitle,
      stampFooter: agencies.stampFooter,
      stampColor: agencies.stampColor,
      stampRotation: agencies.stampRotation,
      stampOpacity: agencies.stampOpacity,
    })
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);

  if (!agency) {
    return {
      signerName: "",
      signerTitle: "",
      signatureSnapshot: "",
      signatureKind: "",
      stamp: { ...EMPTY_STAMP },
      source: "none",
    };
  }

  const legacyStamp: StampSnapshot = stampSnapshot({
    mode: agency.stampMode === "image" && agency.stampImageUrl ? "image" : "vector",
    imageUrl: agency.stampImageUrl,
    entityName: agency.stampTitle || agency.name,
    tagline: agency.stampSubtitle,
    boxText: agency.stampFooter,
    color: agency.stampColor,
    rotation: agency.stampRotation,
    opacity: agency.stampOpacity,
  });

  return {
    signerName: agency.agentSignatureName || `${agency.name} Agent`,
    signerTitle: agency.agentSignatureTitle || "Authorized Managing Agent",
    signatureSnapshot: agency.agentSignatureUrl || "",
    signatureKind: agency.agentSignatureUrl ? "uploaded" : "",
    stamp: legacyStamp,
    source: agency.agentSignatureUrl ? "agency" : "none",
  };
}

/**
 * The landlord's own signature + stamp for a plot (Stage-3 sign-off, management
 * agreements). Returns `null` when that landlord has not saved one yet — a
 * document must never invent a landlord signature.
 */
export async function resolveLandlordSignature(input: {
  agencyId: string;
  landlordName: string;
}): Promise<SignatureVaultEntry | null> {
  const name = (input.landlordName ?? "").trim();
  if (!name) return null;
  return getVaultEntry({
    agencyId: input.agencyId,
    signerType: "landlord",
    signerKey: name,
  });
}

/** Landlord names that have plots in this agency (for the vault picker). */
export async function listLandlordNames(agencyId: string): Promise<string[]> {
  const rows = await db
    .select({ landlordName: signatureVault.signerKey })
    .from(signatureVault)
    .where(and(eq(signatureVault.agencyId, agencyId), eq(signatureVault.signerType, "landlord")))
    .orderBy(asc(signatureVault.signerKey));
  return rows.map((row) => row.landlordName).filter(Boolean);
}

/** Confirms a tenant id belongs to this agency (used for tenant vault entries). */
export async function tenantBelongsToAgency(
  agencyId: string,
  tenantId: string
): Promise<boolean> {
  if (!tenantId) return false;
  const [row] = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(and(eq(tenants.id, tenantId), eq(tenants.agencyId, agencyId)))
    .limit(1);
  return Boolean(row);
}
