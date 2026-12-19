/**
 * Statutory / brand identity line printed on every official document:
 * eviction notices, rent receipts and landlord statements.
 *
 * Ambua Nest Realty's details are the platform defaults; a partner agency's own
 * compliance fields (business reg no, KRA PIN, address) are used when present.
 * The agency name is always printed in full — "AMA" or other abbreviations are
 * never acceptable on a document that may be relied on as evidence.
 */

export const PLATFORM_COMPLIANCE = {
  legalName: "AMBUA NEST REALTY",
  /** Sole official name — no trading name is used anywhere. */
  tradingName: "",
  businessRegNo: "BN-P7SEBWY7",
  kraPin: "A017460595Z",
  contactEmail: "eldorethousefinder.helpdesk@gmail.com",
  registeredAddress:
    "Floor 001, Room 001, Langas Road, P.O. Box 30100-30100, Eldoret",
  phone: "+254 722 712 935",
  accountingYearEnd: "12-31",
  brigadierNote: "BRS validation is by SMS to 21546.",
} as const;

export interface ComplianceAgencyInput {
  name?: string | null;
  businessRegNo?: string | null;
  kraPin?: string | null;
  contactEmail?: string | null;
  email?: string | null;
  registeredAddress?: string | null;
  address?: string | null;
  phone?: string | null;
  accountingYearEnd?: string | null;
}

function pick(value: string | null | undefined, fallback: string): string {
  const clean = (value ?? "").trim();
  return clean || fallback;
}

/** Month name for the financial year end, e.g. `12-31` → `31 December`. */
export function formatYearEnd(value: string | null | undefined): string {
  const raw = pick(value, PLATFORM_COMPLIANCE.accountingYearEnd);
  const match = /^(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return "31 December";
  const monthNames = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const monthIndex = Number(match[1]) - 1;
  const day = Number(match[2]);
  if (monthIndex < 0 || monthIndex > 11) return "31 December";
  return `${day} ${monthNames[monthIndex]}`;
}

/** The exact line printed on documents: name • Reg • KRA PIN • address • email • Tel. */
export function complianceFooterText(agency?: ComplianceAgencyInput | null): string {
  const name = pick(agency?.name, PLATFORM_COMPLIANCE.legalName).toUpperCase();
  const reg = pick(agency?.businessRegNo, PLATFORM_COMPLIANCE.businessRegNo);
  const pin = pick(agency?.kraPin, PLATFORM_COMPLIANCE.kraPin);
  const address = pick(
    agency?.registeredAddress || agency?.address,
    PLATFORM_COMPLIANCE.registeredAddress
  );
  const email = pick(
    agency?.contactEmail || agency?.email,
    PLATFORM_COMPLIANCE.contactEmail
  );
  const phone = pick(agency?.phone, PLATFORM_COMPLIANCE.phone);
  return `${name} • Reg: ${reg} • KRA PIN: ${pin} • ${address} • ${email} • Tel: ${phone}`;
}

/** HTML fragment for documents built as strings (receipts, notice PDFs). */
export function complianceFooterHtml(
  agency?: ComplianceAgencyInput | null,
  options?: { color?: string }
): string {
  const color = options?.color ?? "#475569";
  return (
    `<div style="margin-top:18px;border-top:1px solid #e2e8f0;padding-top:10px;` +
    `font-size:9.5px;line-height:1.5;color:${color};text-align:center;">` +
    `${complianceFooterText(agency)}` +
    `</div>`
  );
}

interface ComplianceFooterProps {
  agency?: ComplianceAgencyInput | null;
  /** Adds the "Powered by Ambua Nest Realty" platform credit. */
  showPoweredBy?: boolean;
  className?: string;
}

/**
 * React version for print modals. Marked `no-print`-safe: it is meant to be
 * printed, so it carries no interactive elements.
 */
export function ComplianceFooter({
  agency,
  showPoweredBy = false,
  className = "",
}: ComplianceFooterProps) {
  return (
    <div
      className={`mt-4 border-t border-slate-200 pt-2.5 text-center text-[9.5px] leading-relaxed text-slate-500 ${className}`}
    >
      <p className="font-semibold tracking-wide text-slate-600">
        {complianceFooterText(agency)}
      </p>
      <p className="mt-0.5">
        Financial year end: {formatYearEnd(agency?.accountingYearEnd)} ·{" "}
        {PLATFORM_COMPLIANCE.brigadierNote}
      </p>
      {showPoweredBy && (
        <p className="mt-0.5 text-slate-400">
          Powered by Ambua Nest Realty · {PLATFORM_COMPLIANCE.phone}
        </p>
      )}
    </div>
  );
}

export default ComplianceFooter;
