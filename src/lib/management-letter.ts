import { formatShortDate, getTodayISO } from "./format";
import { commissionBasis, ordinal, settlementLabel, type PlotTerms } from "./plot-terms";

export interface ManagementLetterDraftInput {
  agencyName: string;
  agencyDisplayName?: string;
  agencyPhone?: string;
  agencySecondaryPhone?: string;
  agencyEmail?: string;
  agencyAddress?: string;
  paybillNumber?: string;
  landlordName: string;
  landlordPhone?: string;
  landlordEmail?: string;
  propertyName: string;
  propertyLocation?: string;
  unitCount: number;
  terms: PlotTerms;
  customTerms?: string;
  letterDate?: string;
}

export function buildManagementRequestLetter(
  input: ManagementLetterDraftInput
): { subject: string; body: string } {
  const brand = input.agencyDisplayName
    ? `${input.agencyName} (${input.agencyDisplayName})`
    : input.agencyName || "Ambua Nest Realty";
  const dateStr = formatShortDate(input.letterDate || getTodayISO());
  const { terms } = input;
  const direct = terms.collectionMode === "direct_to_landlord";
  const fee = commissionBasis(terms);
  const when = settlementLabel(terms);
  const unitsText =
    input.unitCount > 0
      ? `${input.unitCount} residential/commercial unit${input.unitCount === 1 ? "" : "s"}`
      : "your rental units";

  const subject = `PROPOSAL & REQUEST FOR PROPERTY MANAGEMENT MANDATE — ${input.propertyName.toUpperCase()}`;

  const body = `Date: ${dateStr}

To: ${input.landlordName || "The Property Owner / Landlord"}${
    input.landlordPhone ? `\nTel: ${input.landlordPhone}` : ""
  }${input.landlordEmail ? `\nEmail: ${input.landlordEmail}` : ""}
Property: ${input.propertyName || "Your Rental Property"}${
    input.propertyLocation ? ` — ${input.propertyLocation}` : ""
  } (${unitsText})

Dear ${input.landlordName || "Landlord"},

RE: ${subject}

We write on behalf of ${brand} to formally express our interest in serving as your appointed Managing Agent for ${input.propertyName || "your property"}${
    input.propertyLocation ? `, located at ${input.propertyLocation}` : ""
  } (${unitsText}).

Our digital property management platform and dedicated on-ground field team are structured to maximize your occupancy, eliminate rent collection leakages, and give you full real-time financial visibility.

PROPOSED MANAGEMENT SCOPE & TERMS:

1. MANAGEMENT COMMISSION (${fee.toUpperCase()})
   Our management fee is proposed at ${fee}. No commission is charged on uncollected arrears.

2. RENT COLLECTION, M-PESA TRACKING & BANK VERIFICATION
   • All monthly rent is due by the ${ordinal(terms.rentDueDay)} day of every month via ${direct ? "your own M-Pesa or bank account" : input.paybillNumber ? `the agency's official M-Pesa Paybill (${input.paybillNumber})` : "the official M-Pesa Paybill as advised by the agency"}.
   • Automated monthly rent reminders are sent before and after the due date until the rent is cleared.
   • Every tenant receives an official, watermarked & stamped receipt showing both Date of Payment and System Log Timestamp, with bank alert cross-verification and strict M-Pesa deduplication.

3. LANDLORD REMITTANCE & MONTHLY STAMPED STATEMENTS
   • ${
     direct
       ? `You receive the rent directly. Our commission is invoiced each month and is due on the ${when}, with`
       : `Net collected rent, less our commission and approved plot expenses, is remitted to you on the ${when}, with`
   } an Official Stamped Landlord Remittance Statement detailing unit-by-unit collections, tenant contacts, and balances.

4. TENANT VETTING, AGREEMENTS & MOVE-IN / MOVE-OUT PHOTO INSPECTIONS
   • Professional Residential Tenancy Agreements executed through Caretaker → Agent → Landlord → Tenant sign-off and permanently locked once signed (with a KES 1,000 tenancy agreement fee and strict KES 1,000 lockout/unlock penalty + full arrears policy).
   • Photographic Move-In vs. Move-Out condition reports (Walls, Floor, Doors/Windows, Kitchen, Bathroom, Electrical/Fixtures) with side-by-side comparison to safeguard your property and calculate fair deposit settlements.
   • Formal 30-day written vacate notices and proactive tenant placement to keep vacancy periods minimal.${
     input.customTerms?.trim()
       ? `\n\n5. ADDITIONAL CUSTOM TERMS & NOTES\n   ${input.customTerms.trim()}`
       : ""
   }

We would welcome the opportunity to meet with you at your convenience or finalize the Property Management Mandate so we can onboard ${input.propertyName || "the property"} immediately.

Thank you for considering ${brand}. We look forward to building a transparent, profitable, and long-term partnership with you.

Yours faithfully,

${brand}
${input.agencyAddress || "Eldoret, Kenya"}
Tel: ${input.agencyPhone || ""}${
    input.agencySecondaryPhone ? ` / ${input.agencySecondaryPhone}` : ""
  }${input.agencyEmail ? `\nEmail: ${input.agencyEmail}` : ""}`;

  return { subject, body };
}
