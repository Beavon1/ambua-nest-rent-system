/**
 * Agency account credentials & identifiers (multi-tenant SaaS).
 *
 * Passwords use Node's built-in scrypt — no extra dependency, and a memory-hard
 * KDF rather than a plain digest. The stored format is
 * `scrypt:<N>:<salt-b64>:<hash-b64>` so the cost can be raised later without
 * invalidating existing hashes.
 */
import crypto from "crypto";

const SCRYPT_KEYLEN = 64;
const SCRYPT_COST = 16384; // N
const SCRYPT_BLOCK = 8; // r
const SCRYPT_PARALLEL = 1; // p

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_COST,
    r: SCRYPT_BLOCK,
    p: SCRYPT_PARALLEL,
  });
  return `scrypt:${SCRYPT_COST}:${salt.toString("base64")}:${derived.toString("base64")}`;
}

/**
 * Constant-time password check. Returns false for malformed/empty hashes rather
 * than throwing, so an agency that predates password auth simply cannot log in
 * by password (it keeps using its access code).
 */
export function verifyPassword(password: string, stored: string): boolean {
  if (!password || !stored) return false;
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== "scrypt") return false;
  const cost = Number(parts[1]);
  if (!Number.isFinite(cost) || cost < 1024) return false;
  try {
    const salt = Buffer.from(parts[2], "base64");
    const expected = Buffer.from(parts[3], "base64");
    const derived = crypto.scryptSync(password, salt, expected.length, {
      N: cost,
      r: SCRYPT_BLOCK,
      p: SCRYPT_PARALLEL,
    });
    return derived.length === expected.length &&
      crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeEmail(email));
}

/** `Hodari Homes Eldoret` → `hodari-homes-eldoret`; caller adds a suffix if taken. */
export function slugifyAgencyName(name: string): string {
  const base = (name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base || "agency";
}

export function generateInviteToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export function generatePortalToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function agencyIdForNewRegistration(slug: string): string {
  return `ag-${slug.slice(0, 40)}-${crypto.randomBytes(3).toString("hex")}`;
}

/**
 * Parses the TEXT trial columns (`''`, `2026-01-31` or full ISO) into a Date.
 * Dates without a time are treated as end-of-day UTC so a trial never expires
 * early because of a timezone offset.
 */
export function parseAgencyDate(value: string | null | undefined): Date | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59Z` : raw;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function toIsoOrEmpty(date: Date | null): string {
  return date ? date.toISOString() : "";
}

/** Adds whole days to a date and returns the ISO string. */
export function addDaysIso(base: Date, days: number): string {
  return new Date(base.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}
