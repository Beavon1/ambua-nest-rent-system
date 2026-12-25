/** Pure helpers for the append-only listing_phone_history trail. */
import { normalizeKenyanPhone } from "../phone";

export type ListingPhoneType = "call" | "whatsapp";
export type ListingPhoneSource = "scout" | "admin" | "profile" | "system";

export interface PhoneHistoryEntryInput {
  listingId: string;
  agentId: string;
  phoneType: ListingPhoneType;
  oldPhone: string;
  newPhone: string;
  changedBy: string;
  source: ListingPhoneSource;
  changedAt?: Date;
}

export interface PhoneHistoryEntry extends PhoneHistoryEntryInput {
  changedAt: Date;
}

function comparablePhone(raw: string): string {
  const canonical = normalizeKenyanPhone(raw);
  return canonical || raw.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Return one immutable entry only for a real old → new change. Canonical
 * Kenyan formatting differences (0712… vs +254712…) are not fake edits.
 */
export function buildPhoneHistoryEntry(input: PhoneHistoryEntryInput): PhoneHistoryEntry | null {
  if (!input.listingId || !input.agentId || !input.changedBy) return null;
  if (!input.newPhone.trim()) return null;
  if (comparablePhone(input.oldPhone) === comparablePhone(input.newPhone)) return null;
  return { ...input, changedAt: input.changedAt ?? new Date() };
}

export function phoneHistoryForAudit(entry: PhoneHistoryEntry): { changedAt: Date; source: string; oldPhone: string; newPhone: string } {
  return {
    changedAt: entry.changedAt,
    source: entry.source,
    oldPhone: entry.oldPhone,
    newPhone: entry.newPhone,
  };
}
