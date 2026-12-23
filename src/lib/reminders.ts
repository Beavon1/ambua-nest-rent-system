import type {
  Agency,
  ReminderScheduleItem,
  TenantLedgerItem,
} from "./types";
import { formatKES, formatPeriodLabel, formatShortDate } from "./format";
import { tenantPayTo } from "./pay-to";

export type ReminderSlot = "last_day" | "day_5" | "day_10";

export interface ScheduledDatesInfo {
  billingPeriod: string;
  lastDayOfPrevMonth: string;
  day5OfMonth: string;
  day10OfMonth: string;
  lastDayOfMonth: string;
  todaySlot: ReminderSlot | null;
  nextScheduledLabel: string;
}

export function getScheduledReminderDates(
  billingPeriod: string
): ScheduledDatesInfo {
  const [yStr, mStr] = /^\d{4}-\d{2}$/.test(billingPeriod)
    ? billingPeriod.split("-")
    : new Date().toISOString().slice(0, 7).split("-");
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1; // 0-indexed

  const lastDayPrev = new Date(year, monthIdx, 0);
  const lastDayCurr = new Date(year, monthIdx + 1, 0);

  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate()
    ).padStart(2, "0")}`;

  const lastDayOfPrevMonth = fmt(lastDayPrev);
  const day5OfMonth = `${year}-${String(monthIdx + 1).padStart(2, "0")}-05`;
  const day10OfMonth = `${year}-${String(monthIdx + 1).padStart(2, "0")}-10`;
  const lastDayOfMonth = fmt(lastDayCurr);

  const now = new Date();
  const todayDay = now.getDate();
  const lastDayNumNow = new Date(
    now.getFullYear(),
    now.getMonth() + 1,
    0
  ).getDate();

  let todaySlot: ReminderSlot | null = null;
  if (todayDay === lastDayNumNow) todaySlot = "last_day";
  else if (todayDay === 5) todaySlot = "day_5";
  else if (todayDay === 10) todaySlot = "day_10";

  let nextScheduledLabel = "Last Day of Month";
  if (todayDay < 5) nextScheduledLabel = "5th of the Month";
  else if (todayDay < 10) nextScheduledLabel = "10th of the Month";
  else if (todayDay < lastDayNumNow) nextScheduledLabel = "Last Day of Month";
  else nextScheduledLabel = "Today (Last Day of Month)";

  return {
    billingPeriod,
    lastDayOfPrevMonth,
    day5OfMonth,
    day10OfMonth,
    lastDayOfMonth,
    todaySlot,
    nextScheduledLabel,
  };
}

export function renderReminderBody(
  schedule: ReminderScheduleItem,
  slot: ReminderSlot,
  agency: Agency,
  tenant: TenantLedgerItem,
  billingPeriod: string
): string {
  const template =
    slot === "last_day"
      ? schedule.templateLastDay
      : slot === "day_5"
      ? schedule.templateDay5
      : schedule.templateDay10;

  const balance = Math.max(0, tenant.balanceForPeriod);
  const amountDue = formatKES(
    balance > 0 ? balance : tenant.monthlyRent,
    agency.currency
  );
  const brand = agency.displayName
    ? `${agency.name} (${agency.displayName})`
    : agency.name;
  const payTo = tenantPayTo(tenant, agency);
  const account = `${agency.accountPrefix}-${tenant.unitNumber}`;

  return template
    .replace(/\{\{tenantName\}\}/g, tenant.fullName)
    .replace(/\{\{agencyName\}\}/g, brand)
    .replace(/\{\{period\}\}/g, formatPeriodLabel(billingPeriod))
    .replace(/\{\{plotName\}\}/g, tenant.plotName)
    .replace(/\{\{unit\}\}/g, tenant.unitNumber)
    .replace(/\{\{amountDue\}\}/g, amountDue)
    .replace(/\{\{dueDate\}\}/g, formatShortDate(tenant.rentDueDate))
    // The plot decides where rent is paid, so "Paybill {{paybill}}" as a whole
    // becomes that plot's Till, Paybill or bank account.
    .replace(/(M-Pesa )?Paybill \{\{paybill\}\}/gi, payTo)
    .replace(/\{\{paybill\}\}/g, payTo.replace(/^(Till|Paybill) /, ""))
    .replace(/\{\{account\}\}/g, account)
    .replace(/\{\{phone\}\}/g, agency.phone);
}
