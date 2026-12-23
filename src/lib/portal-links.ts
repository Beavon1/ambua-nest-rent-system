/**
 * Tokenized caretaker / landlord portal links.
 *
 * A link is a long random token bound to ONE agency and a fixed set of plots.
 *   • caretaker → exactly one plot: roster + occupancy, water bill capture and
 *     maintenance tickets. Never rent money.
 *   • landlord  → one or more owned plots: rent collected vs arrears, water
 *     arrears, active notices, maintenance and a monthly statement.
 *
 * Only the SHA-256 hash of the token is stored; the plaintext is returned once
 * when the link is generated. Links are revocable (`is_active = false`) and
 * every use bumps `access_count` / `last_accessed_at` so misuse is visible.
 */
import crypto from "crypto";
import { generatePortalToken } from "./agency-auth";

export type PortalRole = "caretaker" | "landlord" | "tenant";

export const PORTAL_PERMISSION_KEYS = [
  "roster",
  "occupancy",
  "water_bills",
  "maintenance",
  "financials",
  "statements",
  "evictions",
] as const;

export type PortalPermissionKey = (typeof PORTAL_PERMISSION_KEYS)[number];
export type PortalPermissions = Record<PortalPermissionKey, boolean>;

export const CARETAKER_PERMISSIONS: PortalPermissions = {
  roster: true,
  occupancy: true,
  water_bills: true,
  maintenance: true,
  financials: false,
  statements: false,
  evictions: false,
};

export const LANDLORD_PERMISSIONS: PortalPermissions = {
  roster: true,
  occupancy: true,
  water_bills: true,
  maintenance: true,
  financials: true,
  statements: true,
  evictions: true,
};

export const TENANT_PERMISSIONS: PortalPermissions = {
  roster: false,
  occupancy: false,
  water_bills: false,
  maintenance: true,
  financials: false,
  statements: false,
  evictions: false,
};

export function defaultPermissions(role: PortalRole): PortalPermissions {
  if (role === "landlord") return { ...LANDLORD_PERMISSIONS };
  if (role === "tenant") return { ...TENANT_PERMISSIONS };
  return { ...CARETAKER_PERMISSIONS };
}

/** Merges a stored JSON blob over the role defaults (unknown keys ignored). */
export function parsePermissions(
  json: string | null | undefined,
  role: PortalRole
): PortalPermissions {
  const base = defaultPermissions(role);
  const raw = (json ?? "").trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const key of PORTAL_PERMISSION_KEYS) {
        if (typeof parsed[key] === "boolean") {
          base[key] = parsed[key] as boolean;
        }
      }
    } catch {
      // Corrupt JSON falls back to role defaults rather than failing open.
    }
  }
  // Hard role invariants: tampered permissions_json can never widen privileges.
  if (role === "caretaker") {
    base.financials = false;
    base.statements = false;
    base.evictions = false;
  } else if (role === "tenant") {
    base.roster = false;
    base.occupancy = false;
    base.water_bills = false;
    base.financials = false;
    base.statements = false;
    base.evictions = false;
  }
  return base;
}

export function parsePlotIds(json: string | null | undefined): string[] {
  const raw = (json ?? "").trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim())
      .filter(Boolean)
      .slice(0, 200);
  } catch {
    return [];
  }
}

export function hashPortalToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function newPortalToken(): { token: string; tokenHash: string } {
  const token = generatePortalToken();
  return { token, tokenHash: hashPortalToken(token) };
}

export function portalPathForRole(role: PortalRole): string {
  if (role === "landlord") return "/portal/landlord";
  if (role === "tenant") return "/portal/tenant";
  return "/portal/caretaker";
}

export function portalLinkPath(role: PortalRole, token: string): string {
  return `${portalPathForRole(role)}/${encodeURIComponent(token)}`;
}

/** Absolute URL used by the "Copy link" / WhatsApp share buttons. */
export function portalLinkUrl(
  baseUrl: string,
  role: PortalRole,
  token: string
): string {
  const base = (baseUrl || "").trim().replace(/\/+$/, "");
  return `${base}${portalLinkPath(role, token)}`;
}

export function portalWhatsAppMessage(input: {
  role: PortalRole;
  agencyName: string;
  recipientName: string;
  plotLabel: string;
  url: string;
}): string {
  const who = input.recipientName ? `Hi ${input.recipientName}, ` : "";
  const by = input.agencyName ? ` (${input.agencyName})` : "";
  if (input.role === "landlord") {
    return (
      `${who}here is your private landlord portal for ${input.plotLabel} ` +
      `${by}. You can view rent collected vs arrears, water arrears, ` +
      `active notices, maintenance tickets and your monthly statement:\n${input.url}\n\n` +
      `Keep this link private — it is your personal access key. ` +
      `Powered by Ambua Nest Realty.`
    );
  }
  if (input.role === "tenant") {
    return (
      `${who}here is your private tenant portal for ${input.plotLabel} ` +
      `${by}. You can view your rent and water balances, track receipts, ` +
      `submit M-Pesa payment references and log maintenance requests:\n${input.url}\n\n` +
      `Keep this link private — it is your personal access key. ` +
      `Powered by Ambua Nest Realty.`
    );
  }
  return (
    `${who}here is your private caretaker portal for ${input.plotLabel} ` +
    `${by}. You can view the tenant roster and occupancy, ` +
    `submit monthly water bills and raise maintenance tickets:\n${input.url}\n\n` +
    `Keep this link private — it is your personal access key. ` +
    `Powered by Ambua Nest Realty.`
  );
}

/** First message a tenant gets: who, where, how much, and their private link. */
export function tenantWelcomeMessage(input: {
  tenantName: string;
  agencyName: string;
  plotName: string;
  unitNumber: string;
  monthlyRent: string;
  url: string;
}): string {
  return (
    `Hello ${input.tenantName}, welcome to ${input.plotName}` +
    `${input.agencyName ? ` (managed by ${input.agencyName})` : ""}.\n\n` +
    `Unit: ${input.unitNumber}\n` +
    `Monthly rent: ${input.monthlyRent}\n\n` +
    `Your private tenant portal:\n${input.url}\n\n` +
    `Open it in your browser right away, or download the Android app (APK) from the same page.\n\n` +
    `Please do not share or forward this link. It opens your personal account.`
  );
}

export interface PortalLinkRecord {
  id: string;
  agencyId: string;
  role: PortalRole;
  recipientName: string;
  recipientPhone: string;
  plotId: string;
  tenantId?: string;
  plotIds: string[];
  permissions: PortalPermissions;
  isActive: boolean;
  lastAccessedAt: Date | null;
  accessCount: number;
  createdAt: Date;
}

export function normalizePortalRole(raw: string | null | undefined): PortalRole {
  const val = (raw ?? "").trim().toLowerCase();
  if (val === "landlord") return "landlord";
  if (val === "tenant") return "tenant";
  return "caretaker";
}
