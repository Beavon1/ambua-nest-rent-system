/**
 * White-label brand helpers.
 *
 * A subscribing agency never inherits Ambua Nest Realty's logo. When an agency
 * has not uploaded its own logo we render a neutral monogram built from its own
 * name instead of borrowing the platform's artwork.
 */

/** Up to two initials from an agency name, e.g. "Lakeview Property" → "LP". */
export function brandInitials(name: string | null | undefined): string {
  const words = (name ?? "")
    .trim()
    .split(/\s+/)
    .filter((word) => /[a-z0-9]/i.test(word));
  if (!words.length) return "AG";
  const first = words[0]![0] ?? "";
  const second = words.length > 1 ? (words[1]![0] ?? "") : (words[0]![1] ?? "");
  return `${first}${second}`.toUpperCase();
}

/** The agency's own logo URL, or "" — never a platform fallback. */
export function agencyLogoSrc(logoUrl: string | null | undefined): string {
  return (logoUrl ?? "").trim();
}
