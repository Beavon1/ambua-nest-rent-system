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
  "254722712935",
]);

/** TRUE when `phone` is one of the platform's own contact numbers. */
export function isPlatformPhone(phone: string | null | undefined): boolean {
  const normalized = (phone ?? "").trim();
  return normalized ? PLATFORM_DEFAULT_PHONES.has(normalized) : false;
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
