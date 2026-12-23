/**
 * Kenyan phone number normalization.
 *
 * The ledger has always accepted whatever was typed (0712…, +254712…, 254712…,
 * 00254712…, with spaces or dashes), which made matching an M-Pesa sender to a
 * tenant unreliable. Everything written by the app now goes through
 * `phoneForStorage()` — `+254XXXXXXXXX` — and any comparison against data that
 * predates this change should use `phoneVariants()`, which expands a number to
 * every form it might already be stored as.
 */

/** Strips formatting and returns the 9 significant digits, or "" if not Kenyan. */
function significantDigits(raw: string): string {
  const cleaned = (raw ?? "").replace(/[^\d+]/g, "").trim();
  if (!cleaned) return "";
  let digits = cleaned.replace(/^\+/, "");

  if (digits.startsWith("00254")) digits = digits.slice(2);
  if (digits.startsWith("254") && digits.length >= 12) {
    digits = digits.slice(3);
  } else if (digits.startsWith("0") && digits.length === 10) {
    digits = digits.slice(1);
  }

  // Now expect 9 digits starting with 7 (Safaricom/Airtel) or 1 (new ranges).
  if (!/^[17]\d{8}$/.test(digits)) return "";
  return digits;
}

/** `254712345678` for a valid Kenyan number, `""` otherwise. */
export function normalizeKenyanPhone(raw: string): string {
  const digits = significantDigits(raw);
  return digits ? `254${digits}` : "";
}

/**
 * Value to persist. Valid Kenyan numbers are stored canonically; anything else
 * is kept verbatim (trimmed, capped) so a foreign or mistyped number is never
 * silently destroyed — it simply won't match during reconciliation.
 */
export function phoneForStorage(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  const canonical = normalizeKenyanPhone(trimmed);
  return canonical ? `+${canonical}` : trimmed.slice(0, 40);
}

export function isKenyanPhone(raw: string | null | undefined): boolean {
  return Boolean(normalizeKenyanPhone((raw ?? "").trim()));
}

/**
 * Every stored form the same number could legitimately have:
 * `254712345678`, `+254712345678`, `0712345678`, `712345678`.
 */
export function phoneVariants(raw: string | null | undefined): string[] {
  const canonical = normalizeKenyanPhone((raw ?? "").trim());
  if (!canonical) {
    const fallback = (raw ?? "").replace(/[^\d]/g, "");
    return fallback ? [fallback] : [];
  }
  const local = canonical.slice(3); // 712345678
  return [
    canonical,
    `+${canonical}`,
    `0${local}`,
    local,
    `00254${local}`,
  ];
}

/** True when two numbers are the same Kenyan number in any notation. */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normalizeKenyanPhone((a ?? "").trim());
  const right = normalizeKenyanPhone((b ?? "").trim());
  if (!left || !right) return false;
  return left === right;
}

/** Human display form: `+254 712 345 678`. Falls back to the raw value. */
export function formatKenyanPhone(raw: string | null | undefined): string {
  const canonical = normalizeKenyanPhone((raw ?? "").trim());
  if (!canonical) return (raw ?? "").trim();
  const rest = canonical.slice(3);
  return `+254 ${rest.slice(0, 3)} ${rest.slice(3, 6)} ${rest.slice(6)}`;
}

/**
 * WhatsApp / wa.me form (no plus, no leading zero): `254712345678`.
 * Returns "" when the number cannot be normalized.
 */
export function toWhatsAppMsisdn(raw: string | null | undefined): string {
  return normalizeKenyanPhone((raw ?? "").trim());
}
