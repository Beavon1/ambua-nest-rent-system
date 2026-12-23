/**
 * Pure payer matching, safe to import in the browser. The server matchers
 * (`payment-intake.ts`, `mpesa-reconcile.ts`) use the same rules.
 */
import type { ParsedMpesaSms } from "./mpesa-parse";
import { normalizeKenyanPhone, samePhone } from "./phone";

export interface AliasKey {
  key: string;
  type: "phone" | "name";
}

/**
 * The key a payment is remembered under. The phone wins whenever M-Pesa shows
 * it. A name is only used when the phone is missing or masked, and only when it
 * has at least two words, because a first name alone fits too many people.
 */
export function payerAliasKey(sender: {
  senderPhone?: string | null;
  senderName?: string | null;
}): AliasKey | null {
  const phone = normalizeKenyanPhone((sender.senderPhone ?? "").trim());
  if (phone) return { key: phone, type: "phone" };
  const words = (sender.senderName ?? "")
    .toUpperCase()
    .replace(/[^A-Z\s'-]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 1);
  return words.length >= 2 ? { key: `NAME:${words.join(" ")}`, type: "name" } : null;
}

/** Case/space-insensitive name key for repeat-payer matching. */
export function nameKey(name: string): string {
  return (name ?? "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Last-name-and-first-initial overlap — tolerant of "Grace W." vs "Grace Wanjiku". */
export function namesLooselyMatch(a: string, b: string): boolean {
  const left = nameKey(a).split(" ").filter(Boolean);
  const right = nameKey(b).split(" ").filter(Boolean);
  if (!left.length || !right.length) return false;
  if (left.join(" ") === right.join(" ")) return true;
  const shared = left.filter((token) => token.length > 2 && right.includes(token));
  return shared.length >= 2;
}

/** Unit/reference comparison: "HFCB-04" ↔ unit "04". */
export function referenceMatchesUnit(reference: string, unitNumber: string): boolean {
  const ref = (reference ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const unit = (unitNumber ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!ref || !unit) return false;
  if (ref === unit) return true;
  // HFCB04 / AMBUA04 → ends with the unit and starts with a known prefix
  return ref.endsWith(unit) && /^(HFCB|AMBUA|ANR|RENT|[A-Z]{2,6})\d/.test(ref);
}

export interface MatchTenant {
  id: string;
  fullName: string;
  phone: string;
  unitNumber: string;
  status: string;
}

export interface MatchAlias {
  payerLabel: string;
  payerPhone: string;
  tenantId: string;
}

export interface PayerSuggestion {
  tenantId: string;
  /** Shown to staff, so they can judge the match. */
  reason: string;
  /** `high` may be selected for the user; `low` is only ever offered. */
  confidence: "high" | "low";
}

/**
 * Tenancies a pasted message most likely belongs to, best first (at most 3).
 *
 * Only a remembered payer, a tenant's own phone number or a unit reference that
 * fits a single unit counts as certain, and only while those signals agree. A
 * name is always just a suggestion.
 */
export function suggestPayers(
  parsed: Pick<ParsedMpesaSms, "senderName" | "senderPhone" | "accountReference">,
  tenants: MatchTenant[],
  aliases: MatchAlias[]
): PayerSuggestion[] {
  const active = tenants.filter((t) => t.status === "active" || t.status === "notice");
  const { senderName, senderPhone, accountReference } = parsed;

  const alias = payerAliasKey(parsed);
  const remembered = active.filter((t) =>
    aliases.some(
      (a) =>
        a.tenantId === t.id &&
        alias !== null &&
        payerAliasKey({ senderPhone: a.payerPhone, senderName: a.payerLabel })?.key === alias.key
    )
  );
  const byPhone = active.filter((t) => samePhone(t.phone, senderPhone));
  const byReference = accountReference
    ? active.filter((t) => referenceMatchesUnit(accountReference, t.unitNumber))
    : [];

  const strong = new Map<string, string>();
  const note = (rows: MatchTenant[], reason: string) => {
    for (const row of rows) if (!strong.has(row.id)) strong.set(row.id, reason);
  };
  note(remembered, `${senderName || senderPhone} is a saved payer for this unit`);
  note(byPhone, `Phone ${senderPhone} is on this tenant's record`);
  note(byReference, `Account reference "${accountReference}" fits this unit`);

  if (strong.size > 0) {
    // One payer for two units plus a reference to one of them is still certain.
    const signals = [remembered, byPhone, byReference].filter((rows) => rows.length > 0);
    const agreed = active.filter((t) => signals.every((rows) => rows.includes(t)));
    const certain = agreed.length === 1 ? agreed[0].id : "";
    return [...strong]
      .map(([tenantId, reason]): PayerSuggestion => ({
        tenantId,
        reason,
        confidence: tenantId === certain ? "high" : "low",
      }))
      .sort((a, b) => Number(b.confidence === "high") - Number(a.confidence === "high"))
      .slice(0, certain ? 1 : 3);
  }

  const name = nameKey(senderName);
  if (!name) return [];
  const exact = active.filter((t) => nameKey(t.fullName) === name);
  const loose = active.filter((t) => namesLooselyMatch(t.fullName, senderName));
  // "Dear RACHEL" gives one word, which is still worth offering.
  const oneWord =
    !name.includes(" ") && name.length > 2
      ? active.filter((t) => nameKey(t.fullName).split(" ").includes(name))
      : [];
  const found = exact.length > 0 ? exact : loose.length > 0 ? loose : oneWord;
  return found.slice(0, 3).map((t) => ({
    tenantId: t.id,
    reason: `Name "${senderName}" matches this tenant`,
    confidence: "low",
  }));
}
