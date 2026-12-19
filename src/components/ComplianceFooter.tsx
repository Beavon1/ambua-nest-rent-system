import Link from "next/link";

/**
 * White-label document footer.
 *
 * Two separate things live here, and they must never be confused:
 *
 *  1. THE AGENCY'S OWN COMPLIANCE LINE — printed name, business registration,
 *     KRA PIN, registered address, email and phone. Every value comes from the
 *     signed-in agency's own `agencies` row. There are deliberately **no**
 *     platform fallbacks: a partner agency must never inherit Ambua Nest
 *     Realty's BRS number, PIN, address, email or phone. Missing values are
 *     simply omitted, which keeps the line honest instead of inventing data.
 *
 *  2. THE LOCKED PLATFORM CREDIT — "Powered by Ambua Nest Realty". It is not
 *     editable, has no plan gate and carries **no platform phone number or
 *     email**, because the customer's own contacts are the only ones a tenant
 *     should ever be able to act on.
 *
 * Ambua Nest Realty's own statutory details remain in the database on its own
 * agency record; nothing here hard-codes them into a partner's document.
 */

/** The one platform string allowed on a partner document. Locked, no contacts. */
export const PLATFORM_CREDIT = {
  name: "Ambua Nest Realty",
  label: "Powered by Ambua Nest Realty",
  href: "/",
} as const;

/**
 * Ambua Nest Realty's own statutory identity.
 *
 * Used ONLY on the platform's own surfaces (agency login, signup, onboarding,
 * super-admin) — never as a fallback on a partner agency's document.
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
  displayName?: string | null;
  businessRegNo?: string | null;
  kraPin?: string | null;
  contactEmail?: string | null;
  email?: string | null;
  registeredAddress?: string | null;
  address?: string | null;
  phone?: string | null;
  secondaryPhone?: string | null;
  accountingYearEnd?: string | null;
}

function clean(value: string | null | undefined): string {
  return (value ?? "").trim();
}

/** Month name for the financial year end, e.g. `12-31` → `31 December`. */
export function formatYearEnd(value: string | null | undefined): string {
  const raw = clean(value);
  const match = /^(\d{1,2})-(\d{1,2})$/.exec(raw);
  if (!match) return "";
  const monthNames = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const monthIndex = Number(match[1]) - 1;
  const day = Number(match[2]);
  if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) return "";
  return `${day} ${monthNames[monthIndex]}`;
}

/**
 * The agency's own compliance line: `NAME • Reg: … • KRA PIN: … • address •
 * email • Tel: …`. Only segments the agency actually filled in are printed —
 * there is no platform fallback anywhere in here.
 */
export function complianceFooterText(agency?: ComplianceAgencyInput | null): string {
  const name = clean(agency?.name) || clean(agency?.displayName);
  const parts: string[] = [];
  if (name) parts.push(name.toUpperCase());

  const reg = clean(agency?.businessRegNo);
  if (reg) parts.push(`Reg: ${reg}`);

  const pin = clean(agency?.kraPin);
  if (pin) parts.push(`KRA PIN: ${pin}`);

  const address = clean(agency?.registeredAddress) || clean(agency?.address);
  if (address) parts.push(address);

  const email = clean(agency?.contactEmail) || clean(agency?.email);
  if (email) parts.push(email);

  const phone = clean(agency?.phone) || clean(agency?.secondaryPhone);
  if (phone) parts.push(`Tel: ${phone}`);

  return parts.join(" • ");
}

/** Locked credit as plain text, for string-built documents (HTML/PDF exports). */
export function poweredByText(): string {
  return PLATFORM_CREDIT.label;
}

/**
 * HTML footer for documents built as strings (receipt downloads, notice PDFs).
 * Agency line first, then the locked credit on its own line.
 */
export function complianceFooterHtml(
  agency?: ComplianceAgencyInput | null,
  options?: { color?: string }
): string {
  const color = options?.color ?? "#475569";
  const line = complianceFooterText(agency);
  return (
    `<div style="margin-top:18px;border-top:1px solid #e2e8f0;padding-top:10px;` +
    `font-size:9.5px;line-height:1.5;color:${color};text-align:center;">` +
    (line ? `${line}<br />` : "") +
    `<span style="font-size:9px;color:#94a3b8;letter-spacing:0.02em;">${poweredByText()}</span>` +
    `</div>`
  );
}

interface ComplianceFooterProps {
  agency?: ComplianceAgencyInput | null;
  className?: string;
}

/**
 * React footer for printed documents (statements, notices, agreements,
 * management letters, tick sheets, portals). Always ends with the locked
 * platform credit.
 */
export function ComplianceFooter({ agency, className = "" }: ComplianceFooterProps) {
  const line = complianceFooterText(agency);
  const yearEnd = formatYearEnd(agency?.accountingYearEnd);

  return (
    <div
      className={`mt-4 border-t border-slate-200 pt-2.5 text-center text-[9.5px] leading-relaxed text-slate-500 ${className}`}
    >
      {line && <p className="font-semibold tracking-wide text-slate-600">{line}</p>}
      <p className="mt-0.5">
        {yearEnd ? `Financial year end: ${yearEnd} · ` : ""}
        {PLATFORM_COMPLIANCE.brigadierNote}
      </p>
      <p className="powered-by mt-1 text-[9px] tracking-[0.02em] text-slate-400">
        {PLATFORM_CREDIT.label}
      </p>
    </div>
  );
}

/**
 * The portal / sidebar badge: a subtle, non-editable credit that links to the
 * public landing page. It is a link for humans only — never printed.
 */
export function PoweredByCredit({
  className = "",
  tone = "light",
}: {
  className?: string;
  /** `light` on white surfaces, `dark` on the forest sidebar. */
  tone?: "light" | "dark";
}) {
  const base =
    tone === "dark"
      ? "text-emerald-100/60 hover:text-emerald-50"
      : "text-slate-400 hover:text-slate-600";
  return (
    <Link
      href={PLATFORM_CREDIT.href}
      className={`powered-by no-print inline-flex items-center gap-1 text-[10px] font-semibold tracking-wide transition ${base} ${className}`}
      title="Ambua Nest Realty — rent management platform"
    >
      {PLATFORM_CREDIT.label}
    </Link>
  );
}

export default ComplianceFooter;
