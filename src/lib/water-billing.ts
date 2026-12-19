/**
 * Water billing reminder text — pure builders shared by the API route, the
 * WhatsApp template payload and the on-screen preview.
 *
 * Multi-unit plots (Chinese Plot, Benom Kokwas, Kisumu Ndogo / Langas) meter
 * each tenant separately, so a tenant carries two figures: the bill for the
 * active month and whatever remains unsettled from earlier months. Both are
 * always stated explicitly — ambiguity is what turns a reminder into a dispute.
 */
import { formatPeriodLabel, getTodayISO } from "./format";

export type WaterReminderType = "new_bill" | "unsettled_arrears";

export const WATER_REMINDER_TYPES: WaterReminderType[] = [
  "new_bill",
  "unsettled_arrears",
];

export function isWaterReminderType(value: string): value is WaterReminderType {
  return (WATER_REMINDER_TYPES as string[]).includes(value);
}

export const WATER_REMINDER_LABELS: Record<WaterReminderType, string> = {
  new_bill: "Pay Current Water Bill",
  unsettled_arrears: "Unsettled Water Arrears Reminder",
};

/** Approved Utility template used outside the 24-hour window. */
export function waterTemplateName(): string {
  return (
    process.env.WHATSAPP_TEMPLATE_WATER_REMINDER?.trim() ||
    "water_bill_reminder"
  );
}

/** Money with up to two decimals, without the "KES" prefix. */
export function formatAmount(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat("en-KE", {
    minimumFractionDigits: Math.abs(safe - Math.round(safe)) > 0.005 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function money(value: number): string {
  return `KES ${formatAmount(Math.max(0, Number(value) || 0))}`;
}

/** Total water due = current month's bill + everything unsettled. */
export function waterTotalDue(
  currentWaterBill: number,
  waterArrears: number
): number {
  const current = Math.max(0, Number(currentWaterBill) || 0);
  const arrears = Math.max(0, Number(waterArrears) || 0);
  return Math.round((current + arrears) * 100) / 100;
}

/** `2026-01` → `January 2026`; anything else passes through unchanged. */
export function billingMonthLabel(billingMonth: string): string {
  const value = (billingMonth ?? "").trim();
  if (!/^\d{4}-\d{2}$/.test(value)) {
    return value || formatPeriodLabel(getTodayISO().slice(0, 7));
  }
  return formatPeriodLabel(value);
}

export function defaultWaterDueDate(billingMonth?: string): string {
  // Water is invoiced with the month and settled by the end of it.
  const source = /^\d{4}-\d{2}$/.test((billingMonth ?? "").trim())
    ? `${(billingMonth ?? "").trim()}-01`
    : `${getTodayISO().slice(0, 7)}-01`;
  const date = new Date(`${source}T00:00:00`);
  if (Number.isNaN(date.getTime())) return getTodayISO();
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0);
  const month = String(lastDay.getMonth() + 1).padStart(2, "0");
  const day = String(lastDay.getDate()).padStart(2, "0");
  return `${lastDay.getFullYear()}-${month}-${day}`;
}

export interface WaterReminderMessageInput {
  reminderType: WaterReminderType;
  tenantName: string;
  unitNumber: string;
  plotName: string;
  billingMonth: string;
  currentBill: number;
  arrears: number;
  dueDate?: string;
  paybillNumber?: string;
  agencyName?: string;
  agencyPhone?: string;
}

function unitAndProperty(unitNumber: string, plotName: string): string {
  return `Unit ${unitNumber || "—"}, ${plotName || "—"}`;
}

/**
 * The message an agent copies or sends. Deliberately plain text: it survives
 * WhatsApp, SMS, a printed slip and a copy-paste into a court bundle.
 */
export function buildWaterReminderMessage(
  input: WaterReminderMessageInput
): string {
  const total = waterTotalDue(input.currentBill, input.arrears);
  const month = billingMonthLabel(input.billingMonth);
  const dueDate = input.dueDate?.trim() || defaultWaterDueDate(input.billingMonth);
  const paybill = input.paybillNumber?.trim() || "522533";
  const agency = input.agencyName?.trim() || "AMBUA NEST REALTY";
  const phone = input.agencyPhone?.trim() || "+254 722 712 935";
  const account = input.unitNumber?.trim() || input.tenantName;

  const lines: string[] = [];
  if (input.reminderType === "unsettled_arrears") {
    lines.push(`${agency.toUpperCase()} — WATER ARREARS NOTICE`);
  } else {
    lines.push(`${agency.toUpperCase()} — WATER BILL`);
  }
  lines.push(`Plot: ${input.plotName || "—"}`);
  lines.push(`Tenant: ${input.tenantName}`);
  lines.push(`Premises: ${unitAndProperty(input.unitNumber, input.plotName)}`);
  lines.push(`Billing month: ${month}`);
  lines.push("");

  if (input.reminderType === "unsettled_arrears") {
    lines.push(`UNSETTLED WATER ARREARS: ${money(input.arrears)}`);
    lines.push(`Current water bill (${month}): ${money(input.currentBill)}`);
    lines.push(`TOTAL WATER BALANCE: ${money(total)}`);
    lines.push("");
    lines.push(
      `Our records show that ${money(input.arrears)} in water charges from previous months remains unsettled. Kindly clear the outstanding arrears on or before ${dueDate} so that your water account is up to date.`
    );
  } else {
    lines.push(`Current water bill (${month}): ${money(input.currentBill)}`);
    lines.push(`Carried-forward arrears: ${money(input.arrears)}`);
    lines.push(`TOTAL WATER DUE: ${money(total)}`);
    lines.push("");
    lines.push(
      `Kindly settle the total water due of ${money(total)} on or before ${dueDate}. This amount includes any water balance carried forward from previous months.`
    );
  }

  lines.push("");
  lines.push("PAYMENT INSTRUCTIONS");
  lines.push(`M-Pesa Paybill: ${paybill}`);
  lines.push(`Account Number: ${account}`);
  lines.push(
    `After payment, kindly send the M-Pesa confirmation message to ${phone} so that your account is updated.`
  );
  lines.push("");
  lines.push(
    `For any query on this bill, contact ${agency} on ${phone}. Thank you for your cooperation.`
  );

  return lines.join("\n");
}

/**
 * Body parameters for the approved `water_bill_reminder` Utility template:
 * [tenant_name, unit_and_property, billing_month, total_water_due, due_date].
 */
export function buildWaterTemplateParameters(
  input: WaterReminderMessageInput
): string[] {
  return [
    input.tenantName,
    unitAndProperty(input.unitNumber, input.plotName),
    billingMonthLabel(input.billingMonth),
    money(waterTotalDue(input.currentBill, input.arrears)),
    input.dueDate?.trim() || defaultWaterDueDate(input.billingMonth),
  ];
}

export interface WaterReminderCandidate {
  id: string;
  fullName: string;
  unitNumber: string;
  plotId: string;
  plotName: string;
  phone: string;
  status: string;
  currentWaterBill: number;
  waterArrears: number;
}

/**
 * Tenants who should receive a bulk reminder: still in occupation and owing
 * something. Vacated tenants keep the debt on record but are not chased here.
 */
export function selectWaterReminderCandidates<
  T extends WaterReminderCandidate
>(tenants: T[]): T[] {
  return tenants.filter((tenant) => {
    if (tenant.status === "vacated" || tenant.status === "vacant") return false;
    return waterTotalDue(tenant.currentWaterBill, tenant.waterArrears) > 0;
  });
}

/** Matches a plot by id, exact name, or a loose name fragment ("Chinese"). */
export function matchesPlotFilter(
  plot: { id: string; name: string },
  filter: { plotId?: string; propertyName?: string }
): boolean {
  const plotId = (filter.plotId ?? "").trim();
  if (plotId) return plot.id === plotId;

  const name = (filter.propertyName ?? "").trim().toLowerCase();
  if (!name) return false;
  const haystack = `${plot.name}`.toLowerCase();
  if (haystack.includes(name)) return true;

  // "Chinese Plot" is stored as "BENOM CHINESE": match on the distinctive word
  // after dropping the generic "plot" suffix from the filter.
  const stripped = name.replace(/\bplot\b/g, "").trim();
  return stripped.length > 0 && haystack.includes(stripped);
}
