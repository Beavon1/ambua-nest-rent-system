/**
 * Water billing reminder text — pure builders shared by the API route, the
 * WhatsApp template payload and the on-screen preview.
 *
 * Multi-unit plots (Chinese Plot, Benom Kokwas, Kisumu Ndogo / Langas) meter
 * each tenant separately, so a tenant carries two figures: the bill for the
 * active month and whatever remains unsettled from earlier months. Both are
 * always stated explicitly — ambiguity is what turns a reminder into a dispute.
 *
 * Payment routing is configured, not hard-coded: each plot stores its own water
 * Paybill business number and default account number, and a tenant may override
 * the account number when the unit has its own meter / water-company account.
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

/**
 * The approved `water_bill_reminder` template normally carries five variables.
 * If the approved revision also exposes the paybill (`{{6}}`) and account
 * (`{{7}}`), set `WHATSAPP_TEMPLATE_WATER_REMINDER_PAYBILL_VARS=true` and both
 * are appended to the template payload.
 */
export function waterTemplateIncludesPaybill(): boolean {
  return (process.env.WHATSAPP_TEMPLATE_WATER_REMINDER_PAYBILL_VARS ?? "")
    .trim()
    .toLowerCase() === "true";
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

/* ------------------------------------------------------------------------- */
/* Paybill / account resolution                                              */
/* ------------------------------------------------------------------------- */

export interface WaterPaybillInput {
  /** `plots.water_paybill_business_no` */
  plotBusinessNo?: string;
  /** `plots.water_paybill_account_no` */
  plotAccountNo?: string;
  /** `tenants.water_account_no` — wins over the plot default when set */
  tenantAccountNo?: string;
  /** Agency Paybill, used only when the plot has no water Paybill. */
  fallbackBusinessNo?: string;
  /** Last resort account label (unit number, then tenant name). */
  fallbackAccountLabel?: string;
}

export interface WaterPaybillDetails {
  businessNo: string;
  accountNo: string;
  /** Where each value came from, so the UI can explain the fallback. */
  businessSource: "plot" | "agency" | "none";
  accountSource: "tenant" | "plot" | "unit" | "none";
}

/**
 * Resolves the Paybill a tenant must actually pay into.
 *
 * Account precedence is unit → plot, exactly as specified: a tenant with its own
 * water account always pays into that account; otherwise the plot's default
 * account is used; if neither is configured the unit number is used so the
 * reminder is never sent without an account (water companies match on it).
 */
export function resolveWaterPaybill(input: WaterPaybillInput): WaterPaybillDetails {
  const tenantAccount = (input.tenantAccountNo ?? "").trim();
  const plotAccount = (input.plotAccountNo ?? "").trim();
  const fallbackLabel = (input.fallbackAccountLabel ?? "").trim();
  const plotBusiness = (input.plotBusinessNo ?? "").trim();
  const agencyBusiness = (input.fallbackBusinessNo ?? "").trim();

  let accountNo = "";
  let accountSource: WaterPaybillDetails["accountSource"] = "none";
  if (tenantAccount) {
    accountNo = tenantAccount;
    accountSource = "tenant";
  } else if (plotAccount) {
    accountNo = plotAccount;
    accountSource = "plot";
  } else if (fallbackLabel) {
    accountNo = fallbackLabel;
    accountSource = "unit";
  }

  let businessNo = "";
  let businessSource: WaterPaybillDetails["businessSource"] = "none";
  if (plotBusiness) {
    businessNo = plotBusiness;
    businessSource = "plot";
  } else if (agencyBusiness) {
    businessNo = agencyBusiness;
    businessSource = "agency";
  }

  return { businessNo, accountNo, businessSource, accountSource };
}

/**
 * The numbered payment instructions used by every water reminder. Kept in one
 * place so the copied text, the WhatsApp text and the UI preview cannot drift.
 */
export function buildWaterPaymentInstructions(input: {
  paybill: WaterPaybillDetails;
  amount: number;
  agencyPhone?: string;
}): string[] {
  const businessNo = input.paybill.businessNo || "—";
  const accountNo = input.paybill.accountNo || "—";
  const phone = (input.agencyPhone ?? "").trim();
  return [
    "PAYMENT INSTRUCTIONS",
    "1. Open M-Pesa → Lipa na M-Pesa → Paybill",
    `2. Paybill Business No: ${businessNo}`,
    `3. Account No: ${accountNo}`,
    `4. Amount: ${money(input.amount)}`,
    phone
      ? `Then send the M-Pesa confirmation SMS to ${phone} so your water account is updated.`
      : "Then send the M-Pesa confirmation SMS to the Managing Agent so your water account is updated.",
  ];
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
  /** Plot water Paybill business number. */
  paybillBusinessNo?: string;
  /** Plot default water account number. */
  paybillAccountNo?: string;
  /** Tenant-level override (own meter / own water-company account). */
  tenantAccountNo?: string;
  /** Legacy alias for the business number, kept for older call sites. */
  paybillNumber?: string;
  agencyName?: string;
  agencyPhone?: string;
}

function unitAndProperty(unitNumber: string, plotName: string): string {
  return `Unit ${unitNumber || "—"}, ${plotName || "—"}`;
}

/** Resolves the Paybill details for one reminder input. */
export function paybillForReminder(
  input: WaterReminderMessageInput
): WaterPaybillDetails {
  return resolveWaterPaybill({
    plotBusinessNo: input.paybillBusinessNo || input.paybillNumber,
    plotAccountNo: input.paybillAccountNo,
    tenantAccountNo: input.tenantAccountNo,
    fallbackAccountLabel: input.unitNumber || input.tenantName,
  });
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
  const agency = input.agencyName?.trim() || "";
  const phone = input.agencyPhone?.trim() || "";
  const paybill = paybillForReminder(input);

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
  lines.push(...buildWaterPaymentInstructions({ paybill, amount: total, agencyPhone: phone }));
  lines.push("");
  lines.push(
    `Account details: Paybill Business No ${paybill.businessNo || "—"} · Account No ${paybill.accountNo || "—"}.`
  );
  lines.push(
    `For any query on this bill, contact ${[agency, phone].filter(Boolean).join(" on ") || "your managing agency"}. Thank you for your cooperation.`
  );
  lines.push("");
  lines.push("Powered by Ambua Nest Realty.");

  return lines.join("\n");
}

/**
 * Body parameters for the approved `water_bill_reminder` Utility template:
 * [tenant_name, unit_and_property, billing_month, total_water_due, due_date].
 *
 * When the approved revision also exposes the Paybill and account number, set
 * `WHATSAPP_TEMPLATE_WATER_REMINDER_PAYBILL_VARS=true` and `{{6}}`/`{{7}}` are
 * appended — nothing changes for the five-variable template.
 */
export function buildWaterTemplateParameters(
  input: WaterReminderMessageInput
): string[] {
  const parameters = [
    input.tenantName,
    unitAndProperty(input.unitNumber, input.plotName),
    billingMonthLabel(input.billingMonth),
    money(waterTotalDue(input.currentBill, input.arrears)),
    input.dueDate?.trim() || defaultWaterDueDate(input.billingMonth),
  ];

  if (waterTemplateIncludesPaybill()) {
    const paybill = paybillForReminder(input);
    parameters.push(paybill.businessNo || "—", paybill.accountNo || "—");
  }

  return parameters;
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

/** Normalises a typed Paybill / account number for storage. */
export function normalizePaybillValue(value: string, maxLength: number): string {
  return (value ?? "").trim().replace(/\s{2,}/g, " ").slice(0, maxLength);
}
