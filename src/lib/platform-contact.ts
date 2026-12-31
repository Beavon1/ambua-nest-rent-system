/**
 * Platform contact safety for white-label documents.
 *
 * `agencies.phone` (and its bootstrap default) starts life as the platform
 * owner's own number, so an external agency that never changed it would print
 * Ambua Nest Realty's line on its receipts, agreements and utility bills.
 *
 * The rule this module encodes:
 *
 *   • the platform owner keeps the number;
 *   • an external agency prints a number ONLY when it is its own — the seeded
 *     platform default is suppressed everywhere a tenant can read it.
 *
 * Pure and dependency-free so both server libraries and print pages can use it.
 */

/** Every spelling of the seeded platform contact numbers. */
export const PLATFORM_DEFAULT_PHONES: ReadonlySet<string> = new Set([
  "+254 718 442 910",
  "+254718442910",
  "0718442910",
  "254718442910",
  "+254 722 712 935",
  "+254722712935",
  "0722712935",
  "254722712935",
  // Desk lines printed on platform documents (call / WhatsApp).
  "0718654762",
  "+254 718 654 762",
  "254718654762",
  "0719682059",
  "+254 719 682 059",
  "254719682059",
]);

/** Normalises any spelling of a Kenyan number to its `07XXXXXXXX` national form. */
function nationalDigits(phone: string | null | undefined): string {
  const digits = (phone ?? "").replace(/\D+/g, "");
  if (!digits) return "";
  if (digits.startsWith("254")) return `0${digits.slice(3)}`;
  if (digits.startsWith("0")) return digits;
  if (digits.length === 9) return `0${digits}`;
  return digits;
}

/** The canonical national form of every platform number. */
const PLATFORM_NATIONAL = new Set(
  ["0718442910", "0722712935", "0718654762", "0719682059"].map(nationalDigits)
);

/**
 * TRUE when `phone` is one of the platform's own contact numbers, in any
 * spelling a workspace might have saved it in (`0722712935`, `+254 722 712
 * 935`, `254-722-712935`, …).
 */
export function isPlatformPhone(phone: string | null | undefined): boolean {
  const normalized = (phone ?? "").trim();
  if (!normalized || PLATFORM_DEFAULT_PHONES.has(normalized)) return true;
  const national = nationalDigits(normalized);
  return national ? PLATFORM_NATIONAL.has(national) : false;
}

/**
 * The phone number an agency may show on a document it issues.
 *
 * Returns "" when the agency is not the platform owner and the stored value is
 * the seeded platform default — never the platform's number on somebody else's
 * document.
 */
export function agencyPublicPhone(
  phone: string | null | undefined,
  isPlatformOwner: boolean | null | undefined
): string {
  const normalized = (phone ?? "").trim();
  if (!normalized) return "";
  if (isPlatformOwner) return normalized;
  return isPlatformPhone(normalized) ? "" : normalized;
}
