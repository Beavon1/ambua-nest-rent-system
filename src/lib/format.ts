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
  return new Intl.DateTimeFormat("en-KE", {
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
