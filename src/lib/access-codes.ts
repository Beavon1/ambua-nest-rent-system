import crypto from "crypto";
import { db } from "@/db";
import { portalAccessCodes, plots, tenants } from "@/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import type { PortalAccessCodeItem, ViewRole } from "./types";
import { normalizeRole, sha256 } from "./session";

/**
 * Portal access codes are the credential for non-admin portals (landlord,
 * caretaker, tenant) and for the bootstrap admin. The plaintext code is shown
 * once at mint time; only its SHA-256 hash is stored.
 */

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DEFAULT_EXPIRY_DAYS = 180;

/** Codes are case-insensitive and forgiving about dashes/spaces. */
export function normalizeAccessCode(raw: string | null | undefined): string {
  return (raw ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

export function hashAccessCode(raw: string): string {
  return sha256(normalizeAccessCode(raw));
}

export function generateAccessCode(): string {
  const draw = (count: number) => {
    let out = "";
    for (let i = 0; i < count; i += 1) {
      out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
    }
    return out;
  };
  return `ANR-${draw(4)}-${draw(4)}`;
}

export interface MintAccessCodeInput {
  agencyId: string;
  role: ViewRole;
  landlordName?: string;
  caretakerName?: string;
  tenantId?: string;
  label?: string;
  createdBy?: string;
  expiresInDays?: number;
}

export interface MintedAccessCode {
  code: string;
  item: PortalAccessCodeItem;
}

function toItem(row: {
  id: string;
  agencyId: string;
  role: string;
  label: string;
  landlordName: string;
  caretakerName: string;
  tenantId: string;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  useCount: number;
  revokedAt: string;
}): PortalAccessCodeItem {
  return {
    id: row.id,
    agencyId: row.agencyId,
    role: normalizeRole(row.role),
    label: row.label,
    landlordName: row.landlordName,
    caretakerName: row.caretakerName,
    tenantId: row.tenantId,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : "",
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : "",
    useCount: row.useCount,
    revokedAt: row.revokedAt,
  };
}

export async function mintAccessCode(
  input: MintAccessCodeInput
): Promise<MintedAccessCode> {
  const code = generateAccessCode();
  const days = input.expiresInDays ?? DEFAULT_EXPIRY_DAYS;
  const expiresAt =
    days > 0 ? new Date(Date.now() + days * 24 * 60 * 60 * 1000) : null;

  const [row] = await db
    .insert(portalAccessCodes)
    .values({
      id: `pac-${crypto.randomUUID().slice(0, 16)}`,
      agencyId: input.agencyId,
      role: input.role,
      codeHash: hashAccessCode(code),
      label: (input.label ?? "").slice(0, 160),
      landlordName: (input.landlordName ?? "").trim(),
      caretakerName: (input.caretakerName ?? "").trim(),
      tenantId: (input.tenantId ?? "").trim(),
      createdBy: (input.createdBy ?? "").slice(0, 160),
      createdAt: new Date(),
      expiresAt,
      revokedAt: "",
      useCount: 0,
    })
    .returning();

  return { code, item: toItem(row) };
}

export interface VerifiedAccessCode {
  id: string;
  agencyId: string;
  role: ViewRole;
  landlordName: string;
  caretakerName: string;
  tenantId: string;
  label: string;
}

/**
 * Resolves a plaintext access code to its scope. Returns null for unknown,
 * revoked, expired, or scope-less codes (fail closed).
 */
export async function verifyAccessCode(
  rawCode: string
): Promise<VerifiedAccessCode | null> {
  const normalized = normalizeAccessCode(rawCode);
  if (normalized.length < 8) return null;

  const [row] = await db
    .select()
    .from(portalAccessCodes)
    .where(
      and(
        eq(portalAccessCodes.codeHash, hashAccessCode(normalized)),
        eq(portalAccessCodes.revokedAt, "")
      )
    )
    .limit(1);

  if (!row) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;

  const role = normalizeRole(row.role);
  const scope = {
    id: row.id,
    agencyId: row.agencyId,
    role,
    landlordName: (row.landlordName ?? "").trim(),
    caretakerName: (row.caretakerName ?? "").trim(),
    tenantId: (row.tenantId ?? "").trim(),
    label: row.label,
  };

  // A portal code without its scope can never see or change anything.
  if (role === "landlord" && !scope.landlordName) return null;
  if (role === "caretaker" && !scope.caretakerName) return null;
  if (role === "tenant" && !scope.tenantId) return null;

  await db
    .update(portalAccessCodes)
    .set({
      lastUsedAt: new Date(),
      useCount: sql`${portalAccessCodes.useCount} + 1`,
    })
    .where(eq(portalAccessCodes.id, row.id))
    .catch(() => undefined);

  return scope;
}

export async function listAccessCodes(
  agencyId: string
): Promise<PortalAccessCodeItem[]> {
  const rows = await db
    .select()
    .from(portalAccessCodes)
    .where(eq(portalAccessCodes.agencyId, agencyId))
    .orderBy(desc(portalAccessCodes.createdAt))
    .limit(200);
  return rows.map(toItem);
}

export async function revokeAccessCode(
  id: string,
  agencyId: string
): Promise<boolean> {
  const rows = await db
    .update(portalAccessCodes)
    .set({ revokedAt: new Date().toISOString() })
    .where(
      and(
        eq(portalAccessCodes.id, id),
        eq(portalAccessCodes.agencyId, agencyId),
        eq(portalAccessCodes.revokedAt, "")
      )
    )
    .returning({ id: portalAccessCodes.id });
  return rows.length > 0;
}

/**
 * Validates that the requested scope really exists inside the agency before a
 * code is minted, so a typo cannot silently produce a "sees nothing" portal.
 */
export async function validateScopeExists(
  agencyId: string,
  role: ViewRole,
  scope: { landlordName?: string; caretakerName?: string; tenantId?: string }
): Promise<string | null> {
  if (role === "landlord") {
    const name = (scope.landlordName ?? "").trim();
    if (!name) return "A landlord name is required for landlord portal codes.";
    const rows = await db
      .select({ landlordName: plots.landlordName })
      .from(plots)
      .where(eq(plots.agencyId, agencyId))
      .limit(5000);
    if (rows.length === 0) {
      return "This workspace has no plots yet, so no landlord portal can be issued.";
    }
    const match = rows.some(
      (row) => row.landlordName.trim().toLowerCase() === name.toLowerCase()
    );
    return match ? null : `No plot in this workspace is owned by "${name}".`;
  }

  if (role === "caretaker") {
    const name = (scope.caretakerName ?? "").trim();
    if (!name) return "A caretaker name is required for caretaker portal codes.";
    const rows = await db
      .select({ caretakerName: plots.caretakerName })
      .from(plots)
      .where(eq(plots.agencyId, agencyId))
      .limit(5000);
    const match = rows.some(
      (row) => row.caretakerName.trim().toLowerCase() === name.toLowerCase()
    );
    return match
      ? null
      : `No plot in this workspace is assigned to caretaker "${name}".`;
  }

  if (role === "tenant") {
    const tenantId = (scope.tenantId ?? "").trim();
    if (!tenantId) return "A tenant is required for tenant portal codes.";
    const [found] = await db
      .select({ id: tenants.id })
      .from(tenants)
      .innerJoin(plots, eq(plots.id, tenants.plotId))
      .where(and(eq(tenants.id, tenantId), eq(plots.agencyId, agencyId)))
      .limit(1);
    return found ? null : "That tenant does not belong to this workspace.";
  }

  if (role === "admin") return null;
  return "Unsupported portal role.";
}
