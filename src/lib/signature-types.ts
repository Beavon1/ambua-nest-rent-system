/**
 * Signature & stamp vocabulary — pure, client-safe.
 *
 * This module must never import `@/db` (or anything that does): it is used by
 * the signature pad, the stamp renderer and the receipt modal, all of which run
 * in the browser. A single database import here would drag `pg` into the client
 * bundle and break the Turbopack build.
 */

export type SignerType = "agency" | "landlord" | "tenant";
export type SignatureKind = "typed" | "drawn" | "uploaded" | "vault";
export type StampMode = "none" | "vector" | "image";

export const SIGNER_TYPES: Array<{ id: SignerType; label: string }> = [
  { id: "agency", label: "Agency (Managing Agent)" },
  { id: "landlord", label: "Landlord" },
  { id: "tenant", label: "Tenant" },
];

/**
 * The stamp a signer uses. Snapshotted onto every signature and receipt, so a
 * later change to the vault never rewrites a document that was already signed.
 */
export interface StampSnapshot {
  mode: StampMode;
  imageUrl: string;
  entityName: string;
  tagline: string;
  registration: string;
  boxText: string;
  color: string;
  rotation: number;
  opacity: number;
}

export interface SignatureVaultEntry {
  id: string;
  agencyId: string;
  signerType: SignerType;
  signerKey: string;
  signerName: string;
  signatureTitle: string;
  signatureUrl: string;
  signatureKind: SignatureKind | "";
  typedSignature: string;
  stamp: StampSnapshot;
  savedAt: string;
  savedByName: string;
}

export const EMPTY_STAMP: StampSnapshot = {
  mode: "none",
  imageUrl: "",
  entityName: "",
  tagline: "",
  registration: "",
  boxText: "",
  color: "#0F3D2E",
  rotation: -6,
  opacity: 0.9,
};

/** ~600 KB of base64 — enough for a crisp 900×300 PNG, small enough to store. */
export const MAX_SIGNATURE_DATA_URL = 900_000;
export const MAX_STAMP_DATA_URL = 1_200_000;

/** Landlord/tenant keys are the normalized display name (or id). */
export function normalizeSignerKey(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function isSignerType(value: unknown): value is SignerType {
  return value === "agency" || value === "landlord" || value === "tenant";
}

export function isStampMode(value: unknown): value is StampMode {
  return value === "none" || value === "vector" || value === "image";
}

/** `data:image/png;base64,…` (or jpeg) of a sane size — never an http URL. */
export function isSignatureDataUrl(value: string | null | undefined): boolean {
  const raw = (value ?? "").trim();
  if (!raw) return false;
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(raw)) return false;
  return raw.length <= MAX_SIGNATURE_DATA_URL;
}

export function isStampDataUrl(value: string | null | undefined): boolean {
  const raw = (value ?? "").trim();
  if (!raw) return true; // a vector stamp has no image
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(raw)) return false;
  return raw.length <= MAX_STAMP_DATA_URL;
}

export function normalizeHexColor(raw: string | null | undefined, fallback = "#0F3D2E"): string {
  const value = (raw ?? "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value.toUpperCase() : fallback;
}

/** Builds the immutable stamp snapshot that gets written to signatures/receipts. */
export function stampSnapshot(input: Partial<StampSnapshot> | null | undefined): StampSnapshot {
  const source = input ?? {};
  const mode = isStampMode(source.mode) ? source.mode : "none";
  const imageUrl = (source.imageUrl ?? "").trim();
  const resolvedMode: StampMode =
    mode === "image" && !imageUrl ? "none" : mode === "vector" ? "vector" : mode === "image" ? "image" : "none";
  return {
    mode: resolvedMode,
    imageUrl: resolvedMode === "image" ? imageUrl : "",
    entityName: (source.entityName ?? "").trim().slice(0, 60),
    tagline: (source.tagline ?? "").trim().slice(0, 80),
    registration: (source.registration ?? "").trim().slice(0, 60),
    boxText: (source.boxText ?? "").trim().slice(0, 60),
    color: normalizeHexColor(source.color),
    rotation: Number.isFinite(source.rotation) ? Math.max(-30, Math.min(30, Number(source.rotation))) : -6,
    opacity: Number.isFinite(source.opacity)
      ? Math.min(1, Math.max(0.3, Number(source.opacity)))
      : 0.9,
  };
}

/** TRUE when the snapshot actually draws something. */
export function stampIsVisible(snapshot: Partial<StampSnapshot> | null | undefined): boolean {
  if (!snapshot) return false;
  if (snapshot.mode === "image") return Boolean((snapshot.imageUrl ?? "").trim());
  if (snapshot.mode === "vector") return Boolean((snapshot.entityName ?? "").trim());
  return false;
}

export function parseStampJson(raw: string | null | undefined): StampSnapshot {
  if (!raw) return { ...EMPTY_STAMP };
  try {
    const parsed = JSON.parse(raw) as Partial<StampSnapshot>;
    return stampSnapshot(parsed);
  } catch {
    return { ...EMPTY_STAMP };
  }
}

/** Human label for a signature snapshot (typed name or "drawn signature"). */
export function describeSignatureSnapshot(snapshot: string | null | undefined): string {
  const raw = (snapshot ?? "").trim();
  if (!raw) return "";
  if (raw.startsWith("data:image/")) return "Drawn signature";
  return raw;
}
