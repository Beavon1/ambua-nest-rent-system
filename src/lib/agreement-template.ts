import { formatKES, formatShortDate, getTodayISO } from "./format";

export const STANDARD_INSPECTION_AREAS = [
  "Walls",
  "Floor",
  "Doors/Windows",
  "Kitchen",
  "Bathroom",
  "Electrical/Fixtures",
  "Ceiling",
  "Plumbing/Water",
  "Exterior/Balcony",
  "Keys & Locks",
] as const;

export type InspectionConditionStatus =
  | "good"
  | "fair"
  | "wear"
  | "damage"
  | "missing";

export const INSPECTION_CONDITION_META: Record<
  InspectionConditionStatus,
  { label: string; severity: number; badgeClass: string }
> = {
  good: {
    label: "Good / Clean",
    severity: 0,
    badgeClass: "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200",
  },
  fair: {
    label: "Fair / Acceptable",
    severity: 1,
    badgeClass: "bg-blue-50 text-blue-800 ring-1 ring-blue-200",
  },
  wear: {
    label: "Normal Wear",
    severity: 2,
    badgeClass: "bg-amber-50 text-amber-900 ring-1 ring-amber-200",
  },
  damage: {
    label: "New Damage",
    severity: 3,
    badgeClass: "bg-red-50 text-red-700 ring-1 ring-red-200",
  },
  missing: {
    label: "Missing Item",
    severity: 4,
    badgeClass: "bg-rose-100 text-rose-900 ring-1 ring-rose-300",
  },
};

export interface AgreementDraftInput {
  agencyName: string;
  agencyDisplayName?: string;
  agencyPhone?: string;
  agencyAddress?: string;
  paybillNumber?: string;
  accountPrefix?: string;
  currency?: string;
  plotName: string;
  plotLocation?: string;
  unitNumber: string;
  landlordName: string;
  caretakerName?: string;
  tenantName: string;
  tenantPhone?: string;
  tenantIdNumber?: string;
  agreementDate?: string;
  startDate: string;
  endDate?: string;
  monthlyRent: number;
  depositAmount: number;
  rentDueDay: number;
  /** "Till 123456"; the agency Paybill when left out. */
  payTo?: string;
  rentDueTime?: string;
  lockoutPenalty?: number;
  agreementFee?: number;
  noticePeriodDays?: number;
}

function ordinalDay(day: number): string {
  const n = Math.max(1, Math.min(31, Math.round(day)));
  if (n >= 11 && n <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function buildTenancyAgreementDraft(input: AgreementDraftInput): string {
  const currency = input.currency || "KES";
  const agencyBrand = input.agencyDisplayName
    ? `${input.agencyName} / ${input.agencyDisplayName}`
    : input.agencyName || "";
  const agreementDate = input.agreementDate || getTodayISO();
  const rentDueDay = input.rentDueDay;
  const rentDueTime = input.rentDueTime || "5:00 PM";
  const lockoutPenalty = input.lockoutPenalty ?? 1000;
  const agreementFee = input.agreementFee ?? 1000;
  const noticePeriodDays = input.noticePeriodDays ?? 30;
  const paybill = input.paybillNumber || "as advised by the agency";
  const account = `${input.accountPrefix ? `${input.accountPrefix}-` : ""}${input.unitNumber || "UNIT"}`;

  return `RESIDENTIAL TENANCY AGREEMENT
${agencyBrand.toUpperCase()}

Agreement Date: ${formatShortDate(agreementDate)} (${agreementDate})
Managing Agent: ${agencyBrand}${input.agencyPhone ? ` · Tel: ${input.agencyPhone}` : ""}${input.agencyAddress ? ` · ${input.agencyAddress}` : ""}
Landlord (Owner): ${input.landlordName || "Property Owner"}
Property / Plot: ${input.plotName || "Managed Plot"}${input.plotLocation ? ` (${input.plotLocation})` : ""}
Unit / Room Number: ${input.unitNumber || "Unit"}
${input.caretakerName ? `Assigned Caretaker: ${input.caretakerName}\n` : ""}Tenant Full Name: ${input.tenantName || "Tenant Name"}
Tenant Contact: ${input.tenantPhone || "On File"}${input.tenantIdNumber ? ` · National ID: ${input.tenantIdNumber}` : ""}
Tenancy Start Date: ${formatShortDate(input.startDate)} (${input.startDate})
Tenancy Term / End Date: ${input.endDate ? `${formatShortDate(input.endDate)} (${input.endDate})` : "Periodic Monthly Tenancy"}

FINANCIAL SCHEDULE:
• Monthly Rent: ${formatKES(input.monthlyRent, currency)}
• Security Deposit: ${formatKES(input.depositAmount, currency)}
• Tenancy Agreement Fee: ${formatKES(agreementFee, currency)}
• Lockout / Unlock Penalty: ${formatKES(lockoutPenalty, currency)}

TERMS & COVENANTS:

1. MONTHLY RENT DUE DATE (LATEST ${ordinalDay(rentDueDay).toUpperCase()} AT ${rentDueTime.toUpperCase()})
   The Tenant agrees to pay the monthly rent of ${formatKES(input.monthlyRent, currency)} in full latest by the ${ordinalDay(rentDueDay)} day of every calendar month at ${rentDueTime}. Payments shall be remitted via ${input.payTo || `M-Pesa Paybill ${paybill}`} (Account: ${account}) or other authorized agency channel.

2. LOCKOUT & UNLOCK PENALTY POLICY
   If the demised house/unit is locked by Management due to unpaid rent or accumulated arrears after the due date, the house/unit shall NOT be unlocked until the Tenant clears ALL outstanding rent arrears in full PLUS a mandatory ${formatKES(lockoutPenalty, currency)} lockout/unlock penalty fee.

3. TENANCY AGREEMENT FEE (${formatKES(agreementFee, currency)})
   A one-time, non-refundable Tenancy Agreement Fee of ${formatKES(agreementFee, currency)} applies to the preparation, official stamping, and execution of this Residential Tenancy Agreement.

4. SECURITY DEPOSIT & MOVE-IN / MOVE-OUT PHOTOGRAPHIC INSPECTION
   The Tenant shall maintain a refundable Security Deposit of ${formatKES(input.depositAmount, currency)}. Move-In (Check-In) and Move-Out (Check-Out) photographic condition records for Walls, Floor, Doors/Windows, Kitchen, Bathroom, and Electrical/Fixtures form part of this tenancy record. Any new damage, missing items, or unpaid utility/rent balances at vacate inspection shall be deducted prior to refund.

5. ${noticePeriodDays}-DAY WRITTEN NOTICE TO VACATE
   Either party intending to terminate this tenancy must give at least ${noticePeriodDays} days (one full calendar month) formal written Notice to Vacate prior to handover. Failure to issue proper ${noticePeriodDays}-day written notice may result in forfeiture of rent/deposit equivalent to the notice period.

6. CARE, PROPER USE & CONDUCT
   The Tenant shall occupy the premises strictly for lawful residential purposes, keep the room/unit and shared compound clean and sanitary, observe quiet enjoyment for neighboring tenants, and promptly report plumbing, water, or electrical faults to the Caretaker or Managing Agent.

7. NO UNAUTHORIZED SUBLETTING OR STRUCTURAL ALTERATIONS
   The Tenant shall NOT sublet, assign, transfer possession, host unauthorized occupants, drill/alter walls, repaint without approval, or carry out any structural or electrical alterations without prior written consent of the Managing Agent and Landlord.

8. OFFICIAL PAYMENT TRACKING & STAMPED RECEIPTS
   All rent payments are tracked electronically through the ${agencyBrand} Rent Ledger. Only payments confirmed through official channels and backed by an Official Stamped Receipt shall be recognized as valid settlement. Cash handovers without an official stamped receipt are strictly prohibited.

9. EXECUTION & IMMUTABILITY
   Once approved by the Caretaker (where assigned), stamped by the Managing Agent and Landlord, and signed by the Tenant (online or uploaded signed copy), this Agreement and its attached Move-In Condition Photos are permanently marked "Signed & Locked (Immutable)" for the protection of all parties.`;
}
