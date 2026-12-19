export function formatKES(amount: number, currency = "KES"): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = new Intl.NumberFormat("en-KE", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Math.round(safe));
  return `${currency} ${formatted}`;
}

export function formatKESDecimal(amount: number, currency = "KES"): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const hasDecimals = Math.abs(safe - Math.round(safe)) > 0.005;
  const formatted = new Intl.NumberFormat("en-KE", {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(safe);
  return `${currency} ${formatted}`;
}

export function getCurrentPeriod(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function getTodayISO(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate()
  ).padStart(2, "0")}`;
}

export function addDaysToISO(baseIso: string, days: number): string {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(baseIso)
    ? new Date(`${baseIso}T00:00:00`)
    : new Date();
  parsed.setDate(parsed.getDate() + days);
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(
    2,
    "0"
  )}-${String(parsed.getDate()).padStart(2, "0")}`;
}

export function daysRemainingUntil(isoDate: string): number {
  if (!isoDate) return 0;
  const target = new Date(
    isoDate.length === 10 ? `${isoDate}T23:59:59` : isoDate
  );
  if (Number.isNaN(target.getTime())) return 0;
  const diffMs = target.getTime() - Date.now();
  return Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
}

export function formatPeriodLabel(period: string): string {
  if (!/^\d{4}-\d{2}$/.test(period)) return period || "Current Month";
  const [yearStr, monthStr] = period.split("-");
  const date = new Date(Number(yearStr), Number(monthStr) - 1, 1);
  return new Intl.DateTimeFormat("en-KE", {
    month: "long",
    year: "numeric",
  }).format(date);
}

export function shiftPeriod(period: string, deltaMonths: number): string {
  const [yearStr, monthStr] = /^\d{4}-\d{2}$/.test(period)
    ? period.split("-")
    : getCurrentPeriod().split("-");
  const d = new Date(Number(yearStr), Number(monthStr) - 1 + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function normalizeMpesaCode(code: string | undefined | null): string {
  return (code ?? "").trim().toUpperCase().replace(/\s+/g, "");
}

/**
 * Natural room/unit ordering comparator:
 * Sorts A1, A2, ..., A9, A10, B1, B2, Room 1, Room 2, Room 10 naturally.
 */
export function compareUnitsNatural(a: string, b: string): number {
  const collator = new Intl.Collator("en", {
    numeric: true,
    sensitivity: "base",
  });
  return collator.compare((a ?? "").trim(), (b ?? "").trim());
}

export function formatShortDate(isoDate: string): string {
  if (!isoDate) return "—";
  const d = new Date(isoDate.length === 10 ? `${isoDate}T00:00:00` : isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return new Intl.DateTimeFormat("en-KE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

export function formatDateTimeKE(isoDateTime: string): string {
  if (!isoDateTime) return "—";
  const d = new Date(
    isoDateTime.length === 10 ? `${isoDateTime}T00:00:00` : isoDateTime
  );
  if (Number.isNaN(d.getTime())) return isoDateTime;
  // Always render in Africa/Nairobi (EAT). The Render server clock is UTC, so
  // without an explicit timeZone every receipt, statement and audit line would
  // be three hours early (and "the 11th" would start on the 10th).
  return new Intl.DateTimeFormat("en-KE", {
    timeZone: "Africa/Nairobi",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(d);
}

export function formatRelativeSync(isoString: string | null): string {
  if (!isoString) return "Not synced yet";
  const diffSec = Math.max(
    0,
    Math.floor((Date.now() - new Date(isoString).getTime()) / 1000)
  );
  if (diffSec < 10) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ago`;
}

export function toWhatsAppPhone(phone: string | undefined | null): string {
  const digits = (phone ?? "").replace(/\D+/g, "");
  if (!digits) return "";
  if (digits.startsWith("254") && digits.length >= 12) return digits;
  if (digits.startsWith("0") && digits.length === 10) {
    return `254${digits.slice(1)}`;
  }
  if (
    (digits.startsWith("7") || digits.startsWith("1")) &&
    digits.length === 9
  ) {
    return `254${digits}`;
  }
  return digits;
}

export function buildWhatsAppLink(
  phone: string | undefined | null,
  text: string
): string {
  const waPhone = toWhatsAppPhone(phone);
  const encoded = encodeURIComponent(text);
  return waPhone
    ? `https://wa.me/${waPhone}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;
}

export function buildSmsLink(
  phone: string | undefined | null,
  text: string
): string {
  const waPhone = toWhatsAppPhone(phone);
  const target = waPhone ? `+${waPhone}` : (phone ?? "").replace(/\s+/g, "");
  return `sms:${target}?body=${encodeURIComponent(text)}`;
}

export function generateReceiptNumber(
  paymentId: string,
  paymentDate: string,
  prefix = "ANR"
): string {
  const cleanPrefix = (prefix || "ANR")
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 6)
    .toUpperCase();
  const datePart =
    (paymentDate || "").replace(/-/g, "").slice(2, 8) || "000000";
  const idPart = (paymentId || "")
    .replace(/^pay-/i, "")
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(-5)
    .toUpperCase();
  return `${cleanPrefix}-${datePart}-${idPart || "0001"}`;
}

/**
 * Small words that stay lower-case inside a display name ("Benom of Langas"),
 * except when they open or close it.
 */
const TITLE_CASE_MINOR_WORDS = new Set([
  "of",
  "and",
  "the",
  "de",
  "la",
  "wa",
  "ya",
  "na",
  "at",
  "on",
  "for",
  "by",
]);

/**
 * Smart display-only Title Case for plot / property names.
 *
 * Plots are stored exactly as the agent typed them — `BENOM CHINESE`,
 * `benom langas kisumu ndogo`, `Benom-Langas` — and that raw value stays the
 * database identifier everywhere (lookups, M-Pesa matching, exports). Only the
 * UI and printed documents run it through this formatter, so headers, filter
 * cards, ledger groups, portals and statements all read the same way:
 *
 *   "BENOM CHINESE"                → "Benom Chinese"
 *   "benom langas kisumu ndogo"    → "Benom Langas Kisumu Ndogo"
 *   "benom-langas (block a)"       → "Benom-Langas (Block A)"
 *   "Mwireri 47 of Langas"         → "Mwireri 47 of Langas"
 *
 * Words containing digits (`A12`, `47`) and short all-caps acronyms (`EHF`,
 * `KRA`) are preserved, never re-cased into nonsense.
 */
export function toDisplayTitleCase(value: string | undefined | null): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  if (raw === raw.toLowerCase() && raw === raw.toUpperCase()) {
    // No alphabetic content (e.g. "47", "A12") — nothing to case.
    return raw;
  }

  const words = raw.split(/(\s+|[-_/])/); // keep separators so spacing survives
  let letterIndex = 0;
  return words
    .map((token) => {
      if (/^(\s+|[-_/])$/.test(token) || token === "") return token === "_" ? " " : token;
      if (/\d/.test(token)) return token.toUpperCase() === token ? token : token;
      // Preserve deliberate acronyms (2–4 capitals with no vowels-only noise).
      if (/^[A-Z]{2,4}$/.test(token) && !/^[A-Z]{2,4}S$/.test(token)) {
        return token;
      }
      const lower = token.toLowerCase();
      // A bracket opens a new phrase: "(block a)" → "(Block A)".
      const isFirst = letterIndex === 0 || /^\(/.test(token);
      letterIndex += 1;
      const bare = lower.replace(/^[^a-z]+/, "");
      if (!isFirst && TITLE_CASE_MINOR_WORDS.has(bare)) {
        return lower;
      }
      return lower
        .split(/([\u2019'])/)
        .map((part, index) =>
          index % 2 === 1
            ? part
            : part.replace(
                /^([^a-zA-Z\u00C0-\u024F]*)([a-zA-Z\u00C0-\u024F])/,
                (_match, prefix: string, letter: string) =>
                  prefix + letter.toUpperCase()
              )
        )
        .join("");
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/** Display alias used across the console and portals. */
export function formatPlotName(name: string | undefined | null): string {
  return toDisplayTitleCase(name);
}

/**
 * Kenyan phone number in readable pairs: `254722712935` → `+254 722 712 935`.
 * Returns the raw value when it is not a recognisable mobile number.
 */
export function formatPhoneDisplay(phone: string | undefined | null): string {
  const raw = (phone ?? "").trim();
  const digits = raw.replace(/\D+/g, "");
  if (!digits) return "";
  const local =
    digits.startsWith("254") && digits.length === 12
      ? digits.slice(3)
      : digits.startsWith("0") && digits.length === 10
      ? digits.slice(1)
      : digits;
  if (local.length !== 9) return raw;
  return `+254 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
}

/** M-Pesa confirmation codes are printed upper-case, never re-spaced. */
export function formatMpesaReference(code: string | undefined | null): string {
  return normalizeMpesaCode(code);
}
