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

/* ------------------------------------------------------------------------- */
/* Dual entry modes: Direct Amount vs Meter Reading (migration 0015)        */
/* ------------------------------------------------------------------------- */

/**
 * How a monthly water charge is CAPTURED. This is deliberately separate from
 * the metering mode in `utility-billing.ts` (`shared_master_meter` /
 * `individual_submeter`), which decides where the figure comes from on
 * shared-meter plots:
 *
 *   `direct`  — Direct Amount / Arrears Mode (the default): the office or
 *               caretaker types the Water Arrears B/F and the Monthly Water
 *               Charge (e.g. KES 2,015) straight onto the tenant's account.
 *   `metered` — Meter Reading Mode: the Previous/Current reading calculator
 *               (`units consumed × rate + flat fee`), kept for sub-metered
 *               plots and partner agencies.
 */
export type WaterEntryMode = "direct" | "metered";

/** The mode that actually produced the bill currently open on an account. */
export type WaterCurrentMode = WaterEntryMode | "shared" | "";

export const WATER_ENTRY_MODES: WaterEntryMode[] = ["direct", "metered"];

export function isWaterEntryMode(value: unknown): value is WaterEntryMode {
  return typeof value === "string" && (WATER_ENTRY_MODES as string[]).includes(value);
}

/** Blank/unknown plot column → Direct Amount, the primary mode since 0015. */
export function normalizeWaterEntryMode(value: unknown): WaterEntryMode {
  return isWaterEntryMode(value) ? value : "direct";
}

/** Per-unit override wins when valid; otherwise the plot's entry mode. */
export function effectiveWaterEntryMode(
  plotMode: unknown,
  unitOverride: unknown
): WaterEntryMode {
  return isWaterEntryMode(unitOverride)
    ? unitOverride
    : normalizeWaterEntryMode(plotMode);
}

export const WATER_ENTRY_MODE_LABELS: Record<WaterEntryMode, string> = {
  direct: "Direct Amount",
  metered: "Metered",
};

export function waterEntryModeLabel(mode: unknown): string {
  if (mode === "shared") return "Shared Meter Split";
  return WATER_ENTRY_MODE_LABELS[normalizeWaterEntryMode(mode)];
}

/* ------------------------------------------------------------------------- */
/* Water ledger figures (the Water Bills & Arrears table)                    */
/* ------------------------------------------------------------------------- */

export type WaterLedgerStatus = "paid" | "arrears" | "credit";

/**
 * One tenant's water account, presented so the columns reconcile:
 *
 *   Total Due (gross billed: arrears B/F + current month)
 *     − Water Paid (cash applied to those open bills, arrears first,
 *       plus any overpayment sitting as credit)
 *   = Balance (signed: negative means the tenant is in credit)
 *
 * `current`/`arrears`/`paidApplied` are the RAW tenant columns and
 * `waterPaid` is the tenant's total non-voided water payments — the same
 * inputs `netWater` (water-balance.ts) nets. They are spelled out here as
 * plain numbers so this pure helper stays client-safe and unit-testable.
 */
export interface WaterLedgerFigures {
  /** Arrears B/F as billed (gross, before payments allocated to it). */
  arrearsBf: number;
  /** Current month's bill as billed (gross). */
  currentBill: number;
  /** arrearsBf + currentBill. */
  totalDue: number;
  /** Cash applied to the open bills plus overpayment held as credit. */
  paid: number;
  /** Still owed after payments (net arrears + net current). */
  balanceDue: number;
  /** Overpayment beyond everything billed; comes off the next bill. */
  credit: number;
  /** Signed balance: positive = owed, negative = in credit. */
  balance: number;
  status: WaterLedgerStatus;
}

export function computeWaterLedger(input: {
  currentWaterBill: number;
  waterArrears: number;
  waterPaidApplied: number;
  /** Total non-voided water payments received for this tenant. */
  waterPaid: number;
}): WaterLedgerFigures {
  const round = (value: number) => Math.round((Number(value) || 0) * 100) / 100;
  const grossCurrent = Math.max(0, round(input.currentWaterBill));
  const grossArrears = Math.max(0, round(input.waterArrears));
  const totalDue = round(grossCurrent + grossArrears);

  // Mirror netWater's allocation (arrears first, then current) so the net
  // figures here always agree with the tenant columns the rest of the app
  // reads through withNetWater.
  const unapplied = round((Number(input.waterPaid) || 0) - (Number(input.waterPaidApplied) || 0));
  let arrears = grossArrears;
  let current = grossCurrent;
  let left = unapplied;
  if (left < 0) arrears = round(arrears - left);
  left = Math.max(0, left);
  const offArrears = Math.min(left, arrears);
  arrears = round(arrears - offArrears);
  left = round(left - offArrears);
  const offCurrent = Math.min(left, current);
  current = round(current - offCurrent);
  left = round(left - offCurrent);

  const balanceDue = round(arrears + current);
  const credit = round(left);
  // Cash counted against the open bills, plus the credit slice of it, so
  // Total Due − Paid = signed Balance exactly.
  const paid = round(totalDue - balanceDue + credit);
  const balance = round(balanceDue - credit);
  return {
    arrearsBf: grossArrears,
    currentBill: grossCurrent,
    totalDue,
    paid,
    balanceDue,
    credit,
    balance,
    status: credit > 0 ? "credit" : balanceDue > 0 ? "arrears" : "paid",
  };
}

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
