/**
 * Copy-ready payment prompts.
 *
 * Two audiences, two prompts:
 *
 *   • TENANT — an itemised bill (rent + power + water + penalty), the active
 *     rails with their account references, and an STK Push offer when the rail
 *     can be prompted. Built for the clipboard and for WhatsApp: it must read
 *     correctly in a phone notification.
 *
 *   • LANDLORD / AGENCY-TO-LANDLORD — either a commission settlement on a
 *     direct-to-landlord plot, or the confirmation that an agency-collected
 *     payout has been sent.
 *
 * Attribution: the agency's own name is the headline; `Powered by Ambua Nest
 * Realty` is the last line and no Ambua Nest phone number is ever inserted into
 * another agency's prompt.
 */
import { formatKES, formatPeriodLabel } from "./format";
import { describeRails, type AgencyRailSummary, type ReceivingRail } from "./payment-rails";
import type { TenantBillSnapshot } from "./utility-billing";
import type { LandlordPayable } from "./collection-modes";
import { commissionLabel, type CollectionMode } from "./plot-terms";

export interface TenantPromptInput {
  agencyName: string;
  rails: AgencyRailSummary;
  rail: ReceivingRail;
  bill: TenantBillSnapshot;
  billingPeriod: string;
  /** The account reference the tenant must type (HFCB-04 …). */
  accountReference: string;
  /** TRUE when the rail can be prompted and the office wants to offer it. */
  stkOffered: boolean;
  landlordDirect?: boolean;
}

export interface PromptResult {
  text: string;
  /** `wa.me` link so staff can send it in one tap. */
  whatsappUrl: string;
  /** Short one-liner for the clipboard at the caretaker desk. */
  shortText: string;
}

/** `wa.me` deep link (no API needed — this is the manual fallback). */
export function whatsappLink(phone: string, text: string): string {
  const digits = (phone ?? "").replace(/[^\d]/g, "");
  const normalised = digits.startsWith("254")
    ? digits
    : digits.startsWith("0")
      ? `254${digits.slice(1)}`
      : digits;
  return `https://wa.me/${normalised}?text=${encodeURIComponent(text)}`;
}

/**
 * The itemised tenant prompt.
 *
 * Only the charges the tenant actually owes are printed, so a unit with no water
 * bill does not read "Water: Ksh 0" — the prompt stays short and unambiguous.
 */
export function buildTenantPrompt(input: TenantPromptInput): PromptResult {
  const { bill, rails, rail, accountReference } = input;
  const lines: string[] = [];

  lines.push(`*${input.agencyName} — ${formatPeriodLabel(input.billingPeriod)} statement*`);
  lines.push(`Unit ${bill.unitNumber} · ${bill.plotName}`);
  lines.push("");

  if (bill.rent > 0) lines.push(`Rent: ${formatKES(bill.rent)}`);
  if (bill.water.tenantPayable && bill.water.totalDue > 0) {
    const note = bill.water.meterNo ? ` (meter ${bill.water.meterNo})` : "";
    lines.push(`Water: ${formatKES(bill.water.totalDue)}${note}`);
  }
  if (bill.power.tenantPayable && bill.power.totalDue > 0) {
    const note = bill.power.meterNo ? ` (meter ${bill.power.meterNo})` : "";
    lines.push(`Power: ${formatKES(bill.power.totalDue)}${note}`);
  }
  if (bill.penalty > 0) lines.push(`Penalty: ${formatKES(bill.penalty)}`);
  lines.push(`*Total due: ${formatKES(bill.totalDue)}*`);
  lines.push("");

  if (input.landlordDirect) {
    lines.push("Pay the landlord directly on:");
  } else {
    lines.push("Pay on any of these:");
  }
  for (const line of describeRails(rails.rails)) {
    // The exact account reference is printed on its own line below, so the
    // "<unit>" placeholder would only confuse the tenant.
    lines.push(`• ${line.replace(/ · Account: .*$/, "")}`);
  }

  if (accountReference) {
    lines.push("");
    lines.push(`Account/Reference: *${accountReference}*`);
  }

  if (input.stkOffered) {
    lines.push("");
    lines.push(
      `Reply *PAY* and we will send an M-Pesa prompt to your phone for ${formatKES(bill.totalDue)} — no Paybill numbers to type.`
    );
  }

  if (bill.power.token) {
    lines.push("");
    lines.push(`Token: ${bill.power.token}`);
  }

  lines.push("");
  lines.push(`Powered by Ambua Nest Realty`);

  const text = lines.join("\n");
  return {
    text,
    whatsappUrl: whatsappLink("", text),
    shortText: `${formatKES(bill.totalDue)} due — ${rail.rail === "paybill" ? `Paybill ${rail.businessNo} acct ${accountReference}` : describeRails([rail])[0]}`,
  };
}

export interface LandlordPromptInput {
  agencyName: string;
  landlordName: string;
  landlordPhone: string;
  plotName: string;
  billingPeriod: string;
  collectionMode: CollectionMode;
  payable: LandlordPayable;
  /** "15th–16th of the following month". */
  settlementLabel: string;
  /** For direct-to-landlord plots: the agency's Paybill the commission goes to. */
  agencyRail?: ReceivingRail | null;
  payoutReference?: string;
}

/** The agency → landlord prompt (payout confirmation or commission invoice). */
export function buildLandlordPrompt(input: LandlordPromptInput): PromptResult {
  const lines: string[] = [];
  lines.push(`*${input.agencyName} — ${input.plotName}*`);
  lines.push(`${formatPeriodLabel(input.billingPeriod)} · ${input.landlordName}`);
  lines.push("");

  if (input.collectionMode === "direct_to_landlord") {
    lines.push(`Rent received directly by you: ${formatKES(input.payable.rentCollected)}`);
    lines.push(`Commission (${commissionLabel(input.payable)}): ${formatKES(input.payable.commissionAmount)}`);
    if (input.payable.expensesAmount > 0) {
      lines.push(`Expenses paid by the agency: ${formatKES(input.payable.expensesAmount)}`);
    }
    lines.push(`*Due to ${input.agencyName}: ${formatKES(input.payable.amountDueToAgency)}*`);
    lines.push(`Due: ${input.settlementLabel}`);
    lines.push("");
    if (input.agencyRail) {
      const rail = input.agencyRail;
      if (rail.rail === "paybill") {
        lines.push(`Send the commission to Paybill *${rail.businessNo}*, account *COMMISSION*.`);
      } else if (rail.rail === "till") {
        lines.push(`Send the commission to Till *${rail.businessNo}*.`);
      } else if (rail.rail === "bank") {
        lines.push(
          `Send the commission to ${rail.bankName} A/C *${rail.bankAccountNumber}*${rail.bankCode ? ` (code ${rail.bankCode})` : ""}.`
        );
      }
    }
    lines.push("");
    lines.push("Share the M-Pesa code once sent and we will issue your commission receipt.");
  } else {
    lines.push(`Gross collected: ${formatKES(input.payable.grossCollected)}`);
    lines.push(`Commission (${commissionLabel(input.payable)}): ${formatKES(input.payable.commissionAmount)}`);
    if (input.payable.expensesAmount > 0) {
      lines.push(`Approved expenses: ${formatKES(input.payable.expensesAmount)}`);
    }
    lines.push(`*Net payable to you: ${formatKES(input.payable.netLandlordPayable)}*`);
    lines.push(`Due: ${input.settlementLabel}`);
    lines.push("");
    if (input.payoutReference) {
      lines.push(`Paid — reference *${input.payoutReference}*.`);
      lines.push("The stamped statement is attached to your portal.");
    } else {
      lines.push("Your payout is being prepared and will be confirmed with a reference number.");
    }
  }

  lines.push("");
  lines.push(`Powered by Ambua Nest Realty`);

  const text = lines.join("\n");
  return {
    text,
    whatsappUrl: whatsappLink(input.landlordPhone, text),
    shortText:
      input.collectionMode === "direct_to_landlord"
        ? `Due to agency: ${formatKES(input.payable.amountDueToAgency)}`
        : `Net payout: ${formatKES(input.payable.netLandlordPayable)}`,
  };
}

/**
 * The caretaker's short prompt: unit, total, rail. Caretakers paste this into
 * WhatsApp; it deliberately omits the agency's internal figures.
 */
export function buildCaretakerPrompt(input: {
  agencyName: string;
  plotName: string;
  unitNumber: string;
  totalDue: number;
  rail: ReceivingRail;
  accountReference: string;
}): PromptResult {
  const railText =
    input.rail.rail === "paybill"
      ? `Paybill ${input.rail.businessNo}, account ${input.accountReference}`
      : describeRails([input.rail])[0];
  const text = [
    `*${input.agencyName}* — ${input.plotName}`,
    `Unit ${input.unitNumber}`,
    `${formatKES(input.totalDue)} due`,
    railText,
    `Powered by Ambua Nest Realty`,
  ].join("\n");
  return { text, whatsappUrl: whatsappLink("", text), shortText: `${formatKES(input.totalDue)} — ${railText}` };
}
