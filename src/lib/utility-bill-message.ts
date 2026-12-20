/**
 * Itemized tenant utility bill message — pure text builders shared by the
 * dispatch API, the WhatsApp template payload and the on-screen preview.
 *
 * One message per tenant per billing period can carry both a water and an
 * electricity section, and each section shows exactly what the tenant needs
 * to verify the charge:
 *
 *   • shared bills     — the Total Plot Bill that arrived, how it was split
 *                        (`Total ÷ Units = Share`) and the tenant's share;
 *   • individual bills — account/meter number, previous & current readings,
 *                        units used and the amount due.
 *
 * Payment instructions are exact: KPLC Postpaid Paybill `888888` + KPLC
 * Account No. for power, the plot's water Paybill (e.g. ELDOWAS) for water,
 * falling back to the agency's own utility rail. Attribution is white-label:
 * the agency's name heads the message, `Powered by Ambua Nest Realty` is the
 * last line, and no Ambua Nest phone number is ever inserted — only the
 * agency's own contact number, when configured.
 */
import { formatKESDecimal, formatPeriodLabel } from "./format";
import {
  buildWaterPaymentInstructions,
  money as waterMoney,
  resolveWaterPaybill,
  type WaterPaybillDetails,
} from "./water-billing";

/** KPLC's official Postpaid Paybill — printed on every KPLC bill notice. */
export const KPLC_POSTPAID_PAYBILL = "888888";

export type UtilityMessageKind = "water" | "power";

export interface UtilityBillSectionInput {
  kind: UtilityMessageKind;
  /** Effective mode: shared_master_meter | individual_submeter | postpaid_*. */
  mode: string;
  /** This period's charge (share of the split, or the reading-based bill). */
  amount: number;
  /** Unsettled balance carried from earlier months. */
  arrears: number;
  billingPeriod: string;
  // ---- shared split ------------------------------------------------------
  /** Master plot bill that arrived (shared modes only). */
  masterTotal?: number;
  /** Exact persisted formula, e.g. `KES 12,000 ÷ 4 units = KES 3,000 each`. */
  splitFormula?: string;
  // ---- individual reading ------------------------------------------------
  accountNo?: string;
  meterNo?: string;
  prevReading?: number | null;
  currReading?: number | null;
  unitsConsumed?: number;
  ratePerUnit?: number;
  dueDate?: string;
  // ---- payment rail ------------------------------------------------------
  /** Water: plot water Paybill (e.g. ELDOWAS). Power: KPLC 888888. */
  paybillBusinessNo?: string;
  paybillAccountNo?: string;
  /** Tenant-level water account override (own meter / own account). */
  tenantAccountNo?: string;
  /** Last-resort account label (the unit number) when no account is configured. */
  fallbackAccountLabel?: string;
}

export interface UtilityBillMessageInput {
  agencyName: string;
  /** The AGENCY's own contact number — never an Ambua Nest number. */
  agencyPhone?: string;
  tenantName: string;
  unitNumber: string;
  plotName: string;
  sections: UtilityBillSectionInput[];
  /** Attached M-Pesa proof, echoed back as confirmation of a pasted payment. */
  proof?: {
    txCode: string;
    destinationAccount: string;
    amount: number;
    paidAt: string;
  };
}

function reading(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-KE", { maximumFractionDigits: 3 }).format(value);
}

function isSharedMode(mode: string): boolean {
  return mode === "shared_master_meter" || mode === "postpaid_shared_split";
}

function sectionHeading(section: UtilityBillSectionInput): string {
  if (section.kind === "water") return "WATER BILL";
  return section.mode === "prepaid_token"
    ? "ELECTRICITY (PREPAID — REFERENCE ONLY)"
    : "ELECTRICITY BILL (KPLC POSTPAID)";
}

/** The per-section charge breakdown the tenant reads. */
function sectionLines(section: UtilityBillSectionInput): string[] {
  const lines: string[] = [];
  const month = formatPeriodLabel(section.billingPeriod);
  const arrears = Math.max(0, Number(section.arrears) || 0);

  lines.push(`Billing period: ${month}`);

  if (isSharedMode(section.mode)) {
    const masterTotal = Math.max(0, Number(section.masterTotal) || 0);
    lines.push("");
    lines.push(`Total plot bill received: ${waterMoney(masterTotal)}`);
    lines.push(
      `Split: ${section.splitFormula || `${waterMoney(masterTotal)} ÷ occupied units = share`}`
    );
    lines.push(`Your share: ${waterMoney(section.amount)}`);
  } else {
    const bits: string[] = [];
    if (section.accountNo) bits.push(`Account No: ${section.accountNo}`);
    if (section.meterNo) bits.push(`Meter: ${section.meterNo}`);
    if (bits.length) {
      lines.push("");
      lines.push(bits.join(" · "));
    }
    if (section.prevReading !== null && section.prevReading !== undefined) {
      lines.push(`Previous reading: ${reading(section.prevReading)}`);
    }
    if (section.currReading !== null && section.currReading !== undefined) {
      lines.push(`Current reading: ${reading(section.currReading)}`);
    }
    if ((section.unitsConsumed ?? 0) > 0) {
      const rate =
        (section.ratePerUnit ?? 0) > 0
          ? ` × ${waterMoney(section.ratePerUnit!)} per unit`
          : "";
      lines.push(
        `Units used: ${reading(section.unitsConsumed)}${rate} = ${waterMoney(section.amount)}`
      );
    } else if (!isSharedMode(section.mode)) {
      lines.push(`Amount for this period: ${waterMoney(section.amount)}`);
    }
  }

  if (arrears > 0) {
    lines.push(`Carried-forward arrears: ${waterMoney(arrears)}`);
  }
  const total = Math.round((section.amount + arrears) * 100) / 100;
  lines.push(`TOTAL DUE: ${waterMoney(total)}`);
  if (section.dueDate) {
    lines.push(`Pay on or before ${section.dueDate}.`);
  }
  return lines;
}

/**
 * Exact payment instructions for one section. Water reuses the shared
 * `buildWaterPaymentInstructions` so this message can never drift from the
 * water reminder; power always prints KPLC's Postpaid Paybill + account.
 */
function paymentLines(section: UtilityBillSectionInput, agencyPhone: string): string[] {
  const arrears = Math.max(0, Number(section.arrears) || 0);
  const amount = Math.round((section.amount + arrears) * 100) / 100;

  if (section.kind === "water") {
    const paybill: WaterPaybillDetails = resolveWaterPaybill({
      plotBusinessNo: section.paybillBusinessNo,
      plotAccountNo: section.paybillAccountNo,
      tenantAccountNo: section.tenantAccountNo,
      fallbackAccountLabel: section.fallbackAccountLabel || section.accountNo || "",
    });
    return buildWaterPaymentInstructions({
      paybill,
      amount,
      agencyPhone,
    });
  }

  const accountNo = section.paybillAccountNo || section.accountNo || "—";
  const lines = [
    "PAYMENT INSTRUCTIONS",
    "1. Open M-Pesa → Lipa na M-Pesa → Paybill",
    `2. Paybill Business No: ${KPLC_POSTPAID_PAYBILL}`,
    `3. Account No: ${accountNo}`,
    `4. Amount: ${waterMoney(amount)}`,
  ];
  lines.push(
    agencyPhone
      ? `Then send the M-Pesa confirmation SMS to ${agencyPhone} so your utility account is updated.`
      : "Then send the M-Pesa confirmation SMS to the Managing Agent so your utility account is updated."
  );
  return lines;
}

/**
 * The full itemized message: headline, every utility section, payment
 * instructions, optional payment proof and the locked platform credit line.
 */
export function buildUtilityBillMessage(input: UtilityBillMessageInput): string {
  const agency = (input.agencyName ?? "").trim() || "Your Managing Agency";
  const phone = (input.agencyPhone ?? "").trim();
  const lines: string[] = [];

  const title =
    input.sections.length > 1
      ? "UTILITY BILL (WATER & POWER)"
      : input.sections[0]?.kind === "power"
        ? "ELECTRICITY BILL (KPLC)"
        : "WATER BILL";

  lines.push(`${agency.toUpperCase()} — ${title}`);
  lines.push(`Plot: ${input.plotName || "—"}`);
  lines.push(`Tenant: ${input.tenantName}`);
  lines.push(`Premises: Unit ${input.unitNumber || "—"}, ${input.plotName || "—"}`);

  for (const section of input.sections) {
    lines.push("");
    lines.push(`— ${sectionHeading(section)} —`);
    lines.push(...sectionLines(section));
    lines.push("");
    lines.push(...paymentLines(section, phone));
  }

  if (input.proof && input.proof.txCode) {
    lines.push("");
    lines.push("PAYMENT RECEIVED (M-Pesa proof):");
    lines.push(
      `${waterMoney(input.proof.amount)} · M-Pesa code ${input.proof.txCode}` +
        (input.proof.destinationAccount
          ? ` · paid to ${input.proof.destinationAccount}`
          : "") +
        (input.proof.paidAt ? ` · ${input.proof.paidAt}` : "")
    );
  }

  lines.push("");
  lines.push(
    `For any query on this bill, contact ${[agency, phone].filter(Boolean).join(" on ") || "your managing agency"}. Thank you for your cooperation.`
  );
  lines.push("");
  lines.push("Powered by Ambua Nest Realty.");

  return lines.join("\n");
}

/**
 * Body parameters for the approved Utility template used outside the 24-hour
 * window — same five-variable shape as `water_bill_reminder`:
 * [tenant_name, unit_and_property, billing_period, total_due, due_date].
 */
export function buildUtilityTemplateParameters(input: UtilityBillMessageInput): string[] {
  const totalDue = input.sections.reduce(
    (sum, section) =>
      sum +
      Math.max(0, Number(section.amount) || 0) +
      Math.max(0, Number(section.arrears) || 0),
    0
  );
  const dueDate =
    input.sections
      .map((section) => section.dueDate ?? "")
      .find(Boolean) ?? "";
  return [
    input.tenantName,
    `Unit ${input.unitNumber || "—"}, ${input.plotName || "—"}`,
    input.sections[0] ? formatPeriodLabel(input.sections[0].billingPeriod) : "",
    formatKESDecimal(totalDue),
    dueDate,
  ];
}
