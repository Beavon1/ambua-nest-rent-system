/**
 * Eldoret move-in add-ons directory vocabulary (growth spec §4).
 *
 * v1 is a plain verified directory: no commission, no referral tracking.
 * Rows are served publicly only when `active && verified`; admins curate
 * them from `/marketplace/admin`. Pure helpers — safe for client components
 * and unit tests.
 */
import { normalizeKenyanPhone } from "@/lib/phone";

export const MOVE_IN_CATEGORIES = ["MOVERS", "CLEANING", "GAS_WATER", "PEST_CONTROL", "WIFI_CCTV"] as const;
export type MoveInCategory = (typeof MOVE_IN_CATEGORIES)[number];

export const MOVE_IN_CATEGORY_LABELS: Record<MoveInCategory, string> = {
  MOVERS: "Movers & Transport",
  CLEANING: "Cleaning",
  GAS_WATER: "Gas & Water",
  PEST_CONTROL: "Pest Control",
  WIFI_CCTV: "WiFi & CCTV",
};

export function isMoveInCategory(value: unknown): value is MoveInCategory {
  return typeof value === "string" && (MOVE_IN_CATEGORIES as readonly string[]).includes(value.trim().toUpperCase());
}

export function normalizeMoveInCategory(raw: unknown): MoveInCategory | "" {
  if (typeof raw !== "string") return "";
  const upper = raw.trim().toUpperCase().replace(/&/g, " AND ").replace(/[\s-]+/g, "_");
  if (isMoveInCategory(upper)) return upper;
  const aliases: Record<string, MoveInCategory> = {
    MOVERS_AND_TRANSPORT: "MOVERS",
    MOVE: "MOVERS",
    TRANSPORT: "MOVERS",
    CLEANERS: "CLEANING",
    CLEAN: "CLEANING",
    HOUSE_CLEANING: "CLEANING",
    GAS: "GAS_WATER",
    WATER: "GAS_WATER",
    GAS_AND_WATER: "GAS_WATER",
    PEST: "PEST_CONTROL",
    PESTCONTROL: "PEST_CONTROL",
    FUMIGATION: "PEST_CONTROL",
    WIFI: "WIFI_CCTV",
    CCTV: "WIFI_CCTV",
    INTERNET: "WIFI_CCTV",
    SECURITY: "WIFI_CCTV",
  };
  return aliases[upper] ?? "";
}

export interface MoveInServiceInput {
  name: string;
  category: MoveInCategory;
  /** Canonical `254…` or "" when not yet configured. */
  phone: string;
  areaCoverage: string;
  pricingNote: string;
  verified: boolean;
  active: boolean;
}

export type MoveInServiceValidation =
  | { ok: true; value: MoveInServiceInput }
  | { ok: false; error: string; field: string };

function asString(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * Validates an admin create/edit payload. Phone is optional at seed time but,
 * when present, must be a valid Kenyan number and is stored canonically.
 */
export function validateMoveInServiceInput(input: {
  name?: unknown;
  category?: unknown;
  phone?: unknown;
  areaCoverage?: unknown;
  area_coverage?: unknown;
  pricingNote?: unknown;
  pricing_note?: unknown;
  verified?: unknown;
  active?: unknown;
}): MoveInServiceValidation {
  const name = asString(input.name, 120);
  if (name.length < 2) return { ok: false, field: "name", error: "Enter the provider's name." };
  const category = normalizeMoveInCategory(input.category);
  if (!category) {
    return { ok: false, field: "category", error: `Category must be one of ${MOVE_IN_CATEGORIES.join(", ")}.` };
  }
  const rawPhone = asString(input.phone, 40);
  const phone = rawPhone ? normalizeKenyanPhone(rawPhone) : "";
  if (rawPhone && !phone) {
    return { ok: false, field: "phone", error: "Enter a valid Kenyan phone number (07XX or 01XX), or leave it blank." };
  }
  return {
    ok: true,
    value: {
      name,
      category,
      phone,
      areaCoverage: asString(input.areaCoverage ?? input.area_coverage, 200),
      pricingNote: asString(input.pricingNote ?? input.pricing_note, 300),
      verified: input.verified === true,
      active: input.active !== false,
    },
  };
}

/**
 * Seed Eldoret entries for the move-in directory. Most are placeholders
 * (verified: false) that admin fills in and verifies before they appear
 * publicly. The cleaning partner is the first verified invitee (ready for
 * the invited cleaner to claim).
 */
export const MOVE_IN_SERVICE_SEEDS: Array<{
  id: string;
  name: string;
  category: MoveInCategory;
  phone: string;
  areaCoverage: string;
  pricingNote: string;
  verified: boolean;
}> = [
  {
    id: "movein-eld-movers-placeholder",
    name: "Eldoret Movers (Placeholder)",
    category: "MOVERS",
    phone: "",
    areaCoverage: "Langas, Pioneer, Kapsoya, Elgon View, Town/CBD",
    pricingNote: "Placeholder — admin to confirm rates before verifying.",
    verified: false,
  },
  {
    id: "movein-eld-cleaning-verified",
    name: "Eldoret Deep Clean Services",
    category: "CLEANING",
    phone: "0700000000",
    areaCoverage: "Langas, Pioneer, Kapsoya, Elgon View, Town/CBD, Racecourse",
    pricingNote: "Deep-clean package from KES 3,500 (bedsitter) · KES 5,000 (2-bedroom) · KES 8,000 (3-bedroom+)",
    verified: true,
  },
  {
    id: "movein-eld-gaswater-placeholder",
    name: "Gas & Water Delivery (Placeholder)",
    category: "GAS_WATER",
    phone: "",
    areaCoverage: "Langas, Pioneer, Kapsoya, Racecourse",
    pricingNote: "Placeholder — admin to confirm rates before verifying.",
    verified: false,
  },
  {
    id: "movein-eld-pest-placeholder",
    name: "Pest Control (Placeholder)",
    category: "PEST_CONTROL",
    phone: "",
    areaCoverage: "Eldoret town-wide",
    pricingNote: "Placeholder — admin to confirm rates before verifying.",
    verified: false,
  },
  {
    id: "movein-eld-wificctv-placeholder",
    name: "WiFi & CCTV Installation (Placeholder)",
    category: "WIFI_CCTV",
    phone: "",
    areaCoverage: "Eldoret town-wide",
    pricingNote: "Placeholder — admin to confirm rates before verifying.",
    verified: false,
  },
];
