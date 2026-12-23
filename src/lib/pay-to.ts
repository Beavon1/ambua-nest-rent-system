/** The one "where to pay" line printed on receipts and sent in reminders. */
import { resolvePlotTerms, type AgencyTermsRow, type PlotTermsRow } from "./plot-terms";

/** Ambua Nest Realty's own Buy Goods till; never shown for another agency. */
const PLATFORM_TILL = "9597373";

export interface PayToAgency extends AgencyTermsRow {
  isPlatformOwner: boolean;
  tillNumber: string;
  paybillNumber: string;
}

export interface PayToPlot extends PlotTermsRow {
  receivingTill: string;
  receivingPaybill: string;
  landlordTill: string;
  landlordPaybill: string;
  landlordBankName: string;
  landlordBankAccount: string;
}

const line = (till: string, paybill: string) =>
  till.trim() ? `Till ${till.trim()}` : paybill.trim() ? `Paybill ${paybill.trim()}` : "";

/**
 * Empty when nothing is set up. On a plot whose landlord collects the rent this
 * is never the agency's own number: that would send rent to the wrong account.
 */
export function payToLabel(agency: PayToAgency, plot?: PayToPlot | null): string {
  if (plot && resolvePlotTerms(plot, agency).collectionMode === "direct_to_landlord") {
    return (
      line(plot.landlordTill, plot.landlordPaybill) ||
      (plot.landlordBankAccount.trim()
        ? `${plot.landlordBankName.trim() || "Bank"} A/C ${plot.landlordBankAccount.trim()}`
        : "") ||
      line(plot.receivingTill, plot.receivingPaybill)
    );
  }
  return (
    (plot && line(plot.receivingTill, plot.receivingPaybill)) ||
    line(agency.tillNumber || (agency.isPlatformOwner ? PLATFORM_TILL : ""), agency.paybillNumber)
  );
}

/** The same line for a ledger row, with a readable fallback. */
export function tenantPayTo(
  tenant: { payTo: string; collectionMode: string },
  agency: { paybillNumber: string }
): string {
  return (
    tenant.payTo ||
    (tenant.collectionMode === "direct_to_landlord"
      ? "the landlord's account"
      : `Paybill ${agency.paybillNumber}`)
  );
}
