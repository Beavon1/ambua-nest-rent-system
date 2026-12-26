/**
 * Helpers for the Client Requests Board.
 *
 * Pure functions safe to import from client components, API routes, scripts,
 * and `tsx --test` suites.
 */

import { canonicalArea, type EldoretArea, type UnitType } from "@/lib/marketplace/constants";
import { normalizeKenyanPhone } from "@/lib/phone";
import { parseBudgetKes } from "@/lib/marketplace/intent-parser";
import {
  normalizeUnitCategory,
  toStorageUnitType,
  type UnitCategory,
} from "@/lib/marketplace/unit-categories";

export const REQUEST_CODE_PREFIX = "REQ-ELD-";

/** `REQ-ELD-001`, `REQ-ELD-042`, `REQ-ELD-1234` (never shorter than 3 digits). */
export function formatRequestCode(sequence: number): string {
  const n = Math.max(1, Math.floor(sequence));
  return `${REQUEST_CODE_PREFIX}${String(n).padStart(3, "0")}`;
}

export function isRequestCode(value: unknown): value is string {
  return typeof value === "string" && /^REQ-ELD-\d{3,6}$/.test(value);
}

/**
 * Masks a phone number for the public/scout feed before unlock.
 * Example: `254712345678` -> `254 712 ••• 678` or `0712 ••• 678`.
 */
export function maskPhoneForFeed(raw: string | null | undefined): string {
  const normalized = normalizeKenyanPhone((raw ?? "").trim());
  if (!normalized) {
    const digits = (raw ?? "").replace(/[^\d]/g, "");
    if (digits.length < 6) return "••••••";
    return `${digits.slice(0, 3)}•••${digits.slice(-2)}`;
  }
  // 254712345678 -> 0712 ••• 678
  const local = `0${normalized.slice(3)}`;
  return `${local.slice(0, 4)} ••• ${local.slice(-3)}`;
}

export interface RawHouseRequestInput {
  clientName?: unknown;
  requesterName?: unknown;
  clientPhone?: unknown;
  requesterPhone?: unknown;
  phone?: unknown;
  unitType?: unknown;
  unitCategory?: unknown;
  category?: unknown;
  area?: unknown;
  preferredAreas?: unknown;
  maxBudgetKes?: unknown;
  budgetMaxKes?: unknown;
  budgetKes?: unknown;
  budget?: unknown;
  notes?: unknown;
  source?: unknown;
  listingCode?: unknown;
}

export interface NormalizedHouseRequestInput {
  clientName: string;
  requesterPhone: string;
  /** Legacy storage value (see unit-categories.toStorageUnitType). */
  unitType: UnitType;
  /** Canonical uppercase category (BEDSITTER, STUDIO, 1BR, …). */
  unitCategory: UnitCategory;
  area: EldoretArea;
  preferredAreas: EldoretArea[];
  budgetMaxKes: number;
  notes: string;
  source: string;
  listingCode: string;
}

export type NormalizeHouseRequestResult =
  | { ok: true; data: NormalizedHouseRequestInput }
  | { ok: false; error: string };

function asTrimmedString(value: unknown, maxLen: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLen) : "";
}

/**
 * Parses a budget in any form tenants actually type: `8k`, `15K`, `12.5k`,
 * `KES 12,000`, `ksh 12000`, `under 20000`, plain numbers. Returns 0 when no
 * usable amount is present.
 */
export function parseShorthandBudgetKes(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  if (typeof value !== "string" || !value.trim()) return 0;
  const shorthand = parseBudgetKes(value);
  if (shorthand > 0) return shorthand;
  const cleaned = value.replace(/[^\d]/g, "");
  const n = Number(cleaned);
  if (Number.isFinite(n) && n > 0) {
    return /k\b/i.test(value) && n < 1000 ? n * 1000 : Math.round(n);
  }
  return 0;
}

function asBudgetKes(value: unknown): number {
  return parseShorthandBudgetKes(value);
}

/**
 * Validates and normalizes a tenant house request payload.
 * Rejects single rooms (via `isUnitType()`), unknown estates, and invalid
 * Kenyan phone numbers.
 */
export function normalizeHouseRequestInput(
  input: RawHouseRequestInput
): NormalizeHouseRequestResult {
  const clientName =
    asTrimmedString(input.clientName, 80) || asTrimmedString(input.requesterName, 80);

  const rawPhone =
    asTrimmedString(input.requesterPhone, 40) ||
    asTrimmedString(input.clientPhone, 40) ||
    asTrimmedString(input.phone, 40);
  const requesterPhone = normalizeKenyanPhone(rawPhone);
  if (!requesterPhone) {
    return {
      ok: false,
      error: "Please enter a valid Kenyan phone number (07XX or 01XX).",
    };
  }

  const rawUnitTypeInput =
    asTrimmedString(input.unitCategory, 40) ||
    asTrimmedString(input.category, 40) ||
    asTrimmedString(input.unitType, 40);
  const unitCategory = normalizeUnitCategory(rawUnitTypeInput);
  if (!unitCategory) {
    return {
      ok: false,
      error:
        "Please select a valid unit type (bedsitter, studio, 1-bedroom, 2-bedroom, 3-bedroom, 4-bedroom, own compound, shop, or other). Single rooms are not supported.",
    };
  }
  const unitType = toStorageUnitType(unitCategory);

  const preferredRaw: string[] = [];
  if (typeof input.area === "string" && input.area.trim()) {
    preferredRaw.push(input.area.trim());
  }
  if (Array.isArray(input.preferredAreas)) {
    for (const item of input.preferredAreas) {
      if (typeof item === "string" && item.trim()) preferredRaw.push(item.trim());
    }
  }

  const canonicalAreas: EldoretArea[] = [];
  for (const candidate of preferredRaw) {
    const area = canonicalArea(candidate);
    if (area && !canonicalAreas.includes(area)) {
      canonicalAreas.push(area);
    }
  }
  if (canonicalAreas.length === 0) {
    return {
      ok: false,
      error: "Please select a valid Eldoret estate/area.",
    };
  }

  const budgetMaxKes =
    asBudgetKes(input.budgetMaxKes) ||
    asBudgetKes(input.maxBudgetKes) ||
    asBudgetKes(input.budgetKes) ||
    asBudgetKes(input.budget);
  if (budgetMaxKes <= 0) {
    return {
      ok: false,
      error: "Please provide a valid maximum monthly budget in KES.",
    };
  }

  const notes = asTrimmedString(input.notes, 600);
  const rawSource = asTrimmedString(input.source, 40).toLowerCase();
  const source = rawSource || "web";
  const listingCode = asTrimmedString(input.listingCode, 30);

  return {
    ok: true,
    data: {
      clientName,
      requesterPhone,
      unitType,
      unitCategory,
      area: canonicalAreas[0],
      preferredAreas: canonicalAreas,
      budgetMaxKes,
      notes,
      source,
      listingCode,
    },
  };
}
