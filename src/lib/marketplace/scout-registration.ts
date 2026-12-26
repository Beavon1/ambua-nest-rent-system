/** Pure validation for public Scout Portal onboarding. */
import { z } from "zod";
import { normalizeKenyanPhone } from "../phone";
import { sanitizePlainLine } from "../sanitize";
import { canonicalArea } from "./constants";
import { normalizeTikTokHandle } from "./tiktok";

/** Shared password policy for registration and phone-confirmed recovery. */
export const scoutPasswordSchema = z
  .string()
  .min(8, "Use at least 8 characters for your password.")
  .max(200, "Password must be 200 characters or fewer.");

export const scoutRegistrationSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  /** Required by the register route; optional here for backwards-compatible profile validation. */
  password: z.string().max(200).optional(),
  callPhone: z.string().trim().max(30).optional(),
  phone: z.string().trim().max(30).optional(),
  whatsappPhone: z.string().trim().max(30).optional(),
  whatsappNumber: z.string().trim().max(30).optional(),
  primaryCounty: z.string().trim().max(80).optional().default("Uasin Gishu"),
  primaryCity: z.string().trim().max(80).optional().default("Eldoret"),
  city: z.string().trim().max(80).optional(),
  estates: z.array(z.string().trim().max(40)).min(1).max(30).optional(),
  operatingEstates: z.array(z.string().trim().max(40)).min(1).max(30).optional(),
  tiktokHandle: z.string().trim().max(120),
  termsAccepted: z.boolean().optional(),
  scoutTermsAccepted: z.boolean().optional(),
  scoutTermsAcceptedAt: z.string().trim().max(80).optional(),
  /** Honeypot; never persisted. */
  website: z.string().max(200).optional().default(""),
});

export interface ScoutRegistrationData {
  fullName: string;
  /** Plaintext only for the immediate scrypt hash; never persisted or returned. */
  password: string;
  callPhone: string;
  whatsappPhone: string;
  primaryCounty: string;
  primaryCity: string;
  estates: string[];
  tiktokHandle: string;
  termsAcceptedAt: Date;
}

export type ScoutRegistrationParse =
  | { success: true; data: ScoutRegistrationData }
  | { success: false; error: string; code?: string };

/** Normalize aliases used by the web form and API clients, then validate. */
export function parseScoutRegistration(raw: unknown, now = new Date()): ScoutRegistrationParse {
  const parsed = scoutRegistrationSchema.safeParse(raw);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message || "Invalid registration details." };
  const data = parsed.data;
  if (data.website) return { success: false, error: "Registration could not be completed." };
  const callPhone = normalizeKenyanPhone(data.callPhone || data.phone || "");
  if (!callPhone) return { success: false, error: "Enter a valid Kenyan call phone number (07XX XXX XXX or 01XX XXX XXX).", code: "PHONE_INVALID" };
  // One number can be used for both channels. An explicitly supplied invalid
  // WhatsApp number is still rejected rather than silently replaced.
  const rawWhatsapp = data.whatsappPhone || data.whatsappNumber || callPhone;
  const whatsappPhone = normalizeKenyanPhone(rawWhatsapp);
  if (!whatsappPhone) return { success: false, error: "Enter a valid Kenyan WhatsApp number (07XX XXX XXX or 01XX XXX XXX).", code: "WHATSAPP_INVALID" };
  const tiktokHandle = normalizeTikTokHandle(data.tiktokHandle);
  if (!tiktokHandle) return { success: false, error: "Enter a valid TikTok handle (2–24 letters, numbers, dots or underscores).", code: "TIKTOK_HANDLE_INVALID" };
  const accepted = data.termsAccepted === true || data.scoutTermsAccepted === true;
  if (!accepted) return { success: false, error: "You must accept the Scout Terms to register.", code: "SCOUT_TERMS_REQUIRED" };
  let termsAcceptedAt = now;
  if (data.scoutTermsAcceptedAt) {
    const supplied = new Date(data.scoutTermsAcceptedAt);
    if (!Number.isFinite(supplied.getTime()) || supplied.getTime() > now.getTime() + 5 * 60_000) {
      return { success: false, error: "The Scout Terms acceptance timestamp is invalid." };
    }
    termsAcceptedAt = supplied;
  }
  const rawEstates = data.operatingEstates?.length ? data.operatingEstates : data.estates || [];
  const estates: string[] = [];
  const seen = new Set<string>();
  for (const value of rawEstates) {
    const estate = canonicalArea(value) || sanitizePlainLine(value, 40);
    const key = estate.toLowerCase();
    if (estate && !seen.has(key)) {
      seen.add(key);
      estates.push(estate);
    }
  }
  if (!estates.length) return { success: false, error: "Choose at least one estate." };
  return {
    success: true,
    data: {
      fullName: sanitizePlainLine(data.fullName, 120),
      password: data.password ?? "",
      callPhone,
      whatsappPhone,
      primaryCounty: sanitizePlainLine(data.primaryCounty || "Uasin Gishu", 80),
      primaryCity: sanitizePlainLine(data.city || data.primaryCity || "Eldoret", 80),
      estates,
      tiktokHandle,
      termsAcceptedAt,
    },
  };
}
