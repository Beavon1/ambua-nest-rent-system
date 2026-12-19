import { formatShortDate, getTodayISO } from "./format";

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
  commissionRate: number;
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
  const rate = Number.isFinite(input.commissionRate) ? input.commissionRate : 5;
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

1. MANAGEMENT COMMISSION (${rate}% OF GROSS COLLECTED RENT)
   Our management fee is proposed at ${rate}% of actual gross monthly rent collected — ensuring our incentives remain strictly aligned with your monthly collection performance. No commission is charged on uncollected arrears.

2. RENT COLLECTION, M-PESA TRACKING & BANK VERIFICATION
   • All monthly rent is due latest by the 10th day of every month at 5:00 PM via ${input.paybillNumber ? `the agency's official M-Pesa Paybill (${input.paybillNumber})` : "the official M-Pesa Paybill as advised by the agency"} or landlord-designated bank account.
   • Automated monthly rent reminders are dispatched on the last day of the month, the 5th, and the 10th until cleared.
   • Every tenant receives an official, watermarked & stamped receipt showing both Date of Payment and System Log Timestamp, with bank alert cross-verification and strict M-Pesa deduplication.

3. LANDLORD REMITTANCE & MONTHLY STAMPED STATEMENTS
   • Net collected rent (less the ${rate}% management commission) is remitted promptly on the agreed monthly payout date, accompanied by an Official Stamped Landlord Remittance Statement detailing unit-by-unit collections, tenant contacts, and balances.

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
