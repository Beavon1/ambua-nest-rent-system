/**
 * Africa/Nairobi (EAT, UTC+3) time helpers.
 *
 * Every receipt, statement, commission due date and quiet-hours decision is
 * expressed in EAT — never the server's UTC clock — because Kenyan tenants,
 * caretakers and landlords read these timestamps and because "the 11th" must
 * mean the 11th in Nairobi, not the 11th in UTC (which is already the 12th at
 * 00:00–02:59 EAT).
 */

export const EAT_TIME_ZONE = "Africa/Nairobi";
/** EAT is a fixed UTC+3 offset (Kenya has no daylight saving). */
export const EAT_OFFSET_MINUTES = 180;

const eatDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: EAT_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const eatDateTimeFormatter = new Intl.DateTimeFormat("en-KE", {
  timeZone: EAT_TIME_ZONE,
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});

/** `YYYY-MM-DD` in EAT for "now" or a supplied instant. */
export function eatDateISO(at: Date | string | number = new Date()): string {
  const date = toDate(at);
  if (!date) return "";
  return eatDateFormatter.format(date);
}

/** `18 Dec 2026, 03:15 pm` in EAT. */
export function formatEAT(at: Date | string | number | null | undefined): string {
  if (!at) return "—";
  const date = toDate(at);
  if (!date) return typeof at === "string" ? at : "—";
  return eatDateTimeFormatter.format(date);
}

/** Minutes since EAT midnight (0–1439). */
export function eatMinutesOfDay(at: Date | string | number = new Date()): number {
  const date = toDate(at) ?? new Date();
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes() + EAT_OFFSET_MINUTES;
  return ((minutes % 1440) + 1440) % 1440;
}

export function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Quiet hours (EAT) for non-urgent WhatsApp messages.
 *
 * Rent receipts and approval decisions are urgent and always go out; reminders,
 * statements and payout nudges are queued overnight.
 */
export const QUIET_HOURS_START_MINUTE = 20 * 60; // 20:00 EAT
export const QUIET_HOURS_END_MINUTE = 7 * 60; // 07:00 EAT

export function isQuietHours(at: Date | string | number = new Date()): boolean {
  const minutes = eatMinutesOfDay(at);
  return minutes >= QUIET_HOURS_START_MINUTE || minutes < QUIET_HOURS_END_MINUTE;
}

/** Next 07:00 EAT boundary as an ISO instant (used when queueing a message). */
export function nextQuietHoursEndIso(at: Date | string | number = new Date()): string {
  const date = toDate(at) ?? new Date();
  const minutes = eatMinutesOfDay(date);
  const minutesUntilEnd =
    minutes >= QUIET_HOURS_START_MINUTE
      ? 1440 - minutes + QUIET_HOURS_END_MINUTE
      : QUIET_HOURS_END_MINUTE - minutes;
  return new Date(date.getTime() + minutesUntilEnd * 60_000).toISOString();
}

/**
 * The plot's payout day in the month AFTER `period` (YYYY-MM), as `YYYY-MM-DD` in EAT.
 */
export function commissionDueDate(period: string, payoutDay = 15): string {
  const match = /^(\d{4})-(\d{2})$/.exec(period.trim());
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  const day = Math.min(Math.max(1, Math.round(payoutDay) || 15), lastDay);
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Days from today (EAT) until `isoDate`; negative when overdue. */
export function daysUntilEAT(isoDate: string, today = eatDateISO()): number {
  const target = toDate(`${isoDate}T00:00:00Z`);
  const base = toDate(`${today}T00:00:00Z`);
  if (!target || !base) return 0;
  return Math.round((target.getTime() - base.getTime()) / 86_400_000);
}
