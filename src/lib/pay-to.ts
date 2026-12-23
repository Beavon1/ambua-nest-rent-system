/** The one "where to pay" line printed on receipts and sent in reminders. */

/** Ambua Nest Realty's own Buy Goods till; never shown for another agency. */
const PLATFORM_TILL = "9597373";

export interface PayToAgency {
  isPlatformOwner: boolean;
  tillNumber: string;
  paybillNumber: string;
}

export interface PayToPlot {
  receivingTill: string;
  receivingPaybill: string;
}

export function payToLabel(agency: PayToAgency, plot?: PayToPlot | null): string {
  const till =
    plot?.receivingTill.trim() ||
    (plot?.receivingPaybill.trim() ? "" : agency.tillNumber.trim() || (agency.isPlatformOwner ? PLATFORM_TILL : ""));
  if (till) return `Till ${till}`;
  const paybill = plot?.receivingPaybill.trim() || agency.paybillNumber.trim();
  return paybill ? `Paybill ${paybill}` : "";
}
