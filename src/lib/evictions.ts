/**
 * Eviction / notice-to-vacate domain logic.
 *
 * Everything here is pure so the API route, the WhatsApp template payload and
 * the live UI preview all render the *same* wording — an agent must never send
 * a tenant a notice that differs from what was shown on screen.
 *
 * Kenyan tenancy practice is central to the wording:
 *  - residential notice to vacate is 30 days unless the lease says otherwise,
 *    so anything shorter is flagged (and the UI warns) rather than blocked;
 *  - a breach notice must give the tenant a chance to remedy before possession
 *    is sought;
 *  - the notice must NOT threaten water/power disconnection or a lockout —
 *    those are unlawful self-help remedies, and this module never produces
 *    that language.
 */
import { addDaysToISO, formatKES, getTodayISO } from "./format";

/**
 * @deprecated Platform identity lives on Ambua Nest Realty's own agency record.
 * Notices are rendered from the issuing agency's own details — these constants
 * exist only for backwards compatibility and must never be used as a fallback.
 */
export const AGENCY_LEGAL_NAME = "AMBUA NEST REALTY";
/** @deprecated see AGENCY_LEGAL_NAME. */
export const AGENCY_TRADING_NAME = "Ambua Nest Realty";
/** @deprecated see AGENCY_LEGAL_NAME. */
export const MANAGING_AGENT_NAME = "Beavon Atambo";
/** @deprecated see AGENCY_LEGAL_NAME. */
export const AGENCY_PHONE = "";

/** Notice reference prefix, e.g. ANR/NTV/2026-001. */
export const NOTICE_REF_PREFIX = "ANR/NTV";

export type BreachCategoryId =
  | "non_payment"
  | "chronic_late_payment"
  | "utility_arrears"
  | "subletting"
  | "nuisance"
  | "property_damage"
  | "unapproved_use"
  | "inspection_refusal"
  | "end_of_term"
  | "custom";

export interface BreachCategory {
  id: BreachCategoryId;
  label: string;
  shortLabel: string;
  /** Formal clause pre-filled into the notice; editable before sending. */
  clause: string;
  /** Notice period the clause is normally served with. */
  defaultNoticeDays: number;
}

/**
 * The ten breach reasons offered in the UI, each with formal Kenyan tenancy
 * wording an agent can send without rewriting it.
 */
export const BREACH_CATEGORIES: BreachCategory[] = [
  {
    id: "non_payment",
    label: "Non-Payment / Rent Arrears",
    shortLabel: "Rent arrears",
    defaultNoticeDays: 30,
    clause:
      "The Tenant has failed, refused and/or neglected to pay the monthly rent reserved under the tenancy agreement for the period(s) stated in this notice, notwithstanding that the same has fallen due and payable, and the account remains in arrears as tabulated below. The Tenant is hereby required to settle the outstanding rent in full within the notice period herein, failing which the Landlord shall be at liberty to seek possession of the premises in accordance with the law.",
  },
  {
    id: "chronic_late_payment",
    label: "Persistent Late Rent Payment",
    shortLabel: "Late payment",
    defaultNoticeDays: 30,
    clause:
      "The Tenant has persistently paid rent after the due date stipulated in the tenancy agreement, thereby repeatedly placing the Landlord in breach of his own financial obligations and occasioning loss and inconvenience. Despite previous reminders, the pattern of late payment has continued. The Tenant is hereby required to regularise the account and observe the rent due date strictly, failing which the Landlord may terminate the tenancy.",
  },
  {
    id: "utility_arrears",
    label: "Unsettled Utility / Water Bill Arrears",
    shortLabel: "Water arrears",
    defaultNoticeDays: 30,
    clause:
      "The Tenant has failed to settle water and other utility charges consumed at and billed to the premises, which charges are payable by the Tenant in addition to rent under the terms of the tenancy. The said utility account remains in arrears as tabulated below. The Tenant is hereby required to settle the outstanding utility balance in full within the notice period herein, failing which the Landlord shall be at liberty to recover the same and to seek possession of the premises in accordance with the law.",
  },
  {
    id: "subletting",
    label: "Unauthorized Subletting / Occupants",
    shortLabel: "Subletting",
    defaultNoticeDays: 30,
    clause:
      "The Tenant has, without the prior written consent of the Landlord or the Managing Agent, sublet, parted with possession of, or permitted persons other than those named in the tenancy agreement to occupy the premises. This constitutes a breach of the tenancy agreement. The Tenant is hereby required to regularise the occupation by removing all unauthorised occupants and ceasing any subletting within the notice period herein, failing which the Landlord may terminate the tenancy.",
  },
  {
    id: "nuisance",
    label: "Nuisance, Noise & Disturbances",
    shortLabel: "Nuisance",
    defaultNoticeDays: 30,
    clause:
      "The Tenant, members of the Tenant's household or the Tenant's invitees have persistently caused noise, nuisance or disturbance to the neighbouring occupants of the property, in breach of the covenant to use the premises in a manner that does not inconvenience other occupiers. Despite verbal and written reminders, the conduct has continued. The Tenant is hereby required to cause the nuisance to cease immediately and permanently within the notice period herein, failing which the Landlord may terminate the tenancy.",
  },
  {
    id: "property_damage",
    label: "Property Damage / Unauthorized Alterations",
    shortLabel: "Damage",
    defaultNoticeDays: 30,
    clause:
      "The Tenant has caused damage to the premises, or has carried out structural or other alterations to the premises without the prior written consent of the Landlord or the Managing Agent, in breach of the tenancy agreement. The Tenant is hereby required within the notice period herein to restore the premises to their original condition, or to make good the cost of reinstatement, failing which the Landlord shall be at liberty to recover the cost and to seek possession of the premises in accordance with the law.",
  },
  {
    id: "unapproved_use",
    label: "Illegal / Unapproved Use of Premises",
    shortLabel: "Unapproved use",
    defaultNoticeDays: 30,
    clause:
      "The Tenant is using, or permitting the premises to be used, for a purpose other than the residential purpose for which the premises were let, without the prior written consent of the Landlord, contrary to the tenancy agreement and to the applicable county by-laws. The Tenant is hereby required to cease the unapproved use immediately within the notice period herein, failing which the Landlord may terminate the tenancy.",
  },
  {
    id: "inspection_refusal",
    label: "Refusal of Inspection / Maintenance Access",
    shortLabel: "Access refused",
    defaultNoticeDays: 30,
    clause:
      "The Tenant has refused, obstructed or otherwise failed to grant the Landlord, the Managing Agent or their authorised representatives reasonable access to the premises for the purposes of inspection, repair or maintenance, contrary to the terms of the tenancy agreement. The Tenant is hereby required to grant such access on reasonable notice within the notice period herein, failing which the Landlord may treat the tenancy as at an end.",
  },
  {
    id: "end_of_term",
    label: "End of Fixed Term / Landlord Possession",
    shortLabel: "End of term",
    defaultNoticeDays: 60,
    clause:
      "The fixed term of the tenancy agreement has expired, or is about to expire, and the Landlord requires possession of the premises for his own lawful purposes. This notice is served to bring the tenancy to an end on the vacate date stated herein. The Tenant is hereby required to deliver up vacant possession of the premises in good and tenantable condition on or before the said vacate date.",
  },
  {
    id: "custom",
    label: "Custom Breach (editable)",
    shortLabel: "Custom",
    defaultNoticeDays: 30,
    clause:
      "The Tenant is in breach of the tenancy agreement in the particulars set out in this notice. The Tenant is hereby required to remedy the said breach within the notice period herein, failing which the Landlord shall be at liberty to terminate the tenancy and to seek possession of the premises in accordance with the law.",
  },
];

export function getBreachCategory(id: string): BreachCategory {
  return (
    BREACH_CATEGORIES.find((category) => category.id === id) ??
    BREACH_CATEGORIES[BREACH_CATEGORIES.length - 1]
  );
}

/** Residential notice shorter than this is flagged, never blocked. */
export const RESIDENTIAL_MIN_NOTICE_DAYS = 30;

export const NOTICE_DAY_PRESETS = [
  { days: 14, label: "14 Days", hint: "Breach cure" },
  { days: 30, label: "30 Days", hint: "Standard vacate" },
  { days: 60, label: "60 Days", hint: "Commercial / extended" },
] as const;

export type EvictionStatus =
  | "draft"
  | "sent"
  | "remedied"
  | "vacated"
  | "escalated";

export const EVICTION_STATUSES: EvictionStatus[] = [
  "draft",
  "sent",
  "remedied",
  "vacated",
  "escalated",
];

export function isEvictionStatus(value: string): value is EvictionStatus {
  return (EVICTION_STATUSES as string[]).includes(value);
}

/**
 * Status moves. A remedied or vacated notice is terminal evidence: it cannot be
 * flipped back to `sent` (that would erase when the breach was cured).
 */
export function isValidStatusTransition(
  from: EvictionStatus,
  to: EvictionStatus
): boolean {
  if (from === to) return false;
  switch (from) {
    case "draft":
      return to === "sent" || to === "escalated";
    case "sent":
      return to === "remedied" || to === "vacated" || to === "escalated";
    case "escalated":
      return to === "remedied" || to === "vacated";
    case "remedied":
      return false;
    case "vacated":
      return false;
    default:
      return false;
  }
}

export function statusLabel(status: string): string {
  switch (status) {
    case "draft":
      return "Draft";
    case "sent":
      return "Sent";
    case "remedied":
      return "Remedied";
    case "vacated":
      return "Vacated";
    case "escalated":
      return "Escalated";
    default:
      return status;
  }
}

/** `ANR/NTV/2026-001` */
export function formatNoticeRef(year: number, sequence: number): string {
  return `${NOTICE_REF_PREFIX}/${year}-${String(Math.max(1, sequence)).padStart(3, "0")}`;
}

/** Highest sequence already used for a given year, so the next ref is unique. */
export function nextNoticeSequence(existingRefs: string[], year: number): number {
  let max = 0;
  for (const ref of existingRefs) {
    const match = new RegExp(`^${NOTICE_REF_PREFIX}/${year}-(\\d{1,6})$`).exec(
      (ref ?? "").trim()
    );
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value > max) max = value;
  }
  return max + 1;
}

export function computeVacateDate(issueDate: string, noticeDays: number): string {
  const days = Number.isFinite(noticeDays) ? Math.max(0, Math.round(noticeDays)) : 0;
  return addDaysToISO(issueDate || getTodayISO(), days);
}

export function isShortResidentialNotice(noticeDays: number): boolean {
  return noticeDays < RESIDENTIAL_MIN_NOTICE_DAYS;
}

export interface NoticeCountdown {
  daysRemaining: number;
  overdue: boolean;
  label: string;
}

/** Live countdown used by the active-notices table. */
export function noticeCountdown(
  vacateDate: string,
  status: string,
  todayIso: string = getTodayISO()
): NoticeCountdown {
  if (status === "vacated") {
    return { daysRemaining: 0, overdue: false, label: "Vacated" };
  }
  if (status === "remedied") {
    return { daysRemaining: 0, overdue: false, label: "Remedied" };
  }
  const today = new Date(`${todayIso}T00:00:00`);
  const target = new Date(`${vacateDate}T00:00:00`);
  if (Number.isNaN(target.getTime()) || Number.isNaN(today.getTime())) {
    return { daysRemaining: 0, overdue: false, label: "—" };
  }
  const daysRemaining = Math.round(
    (target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)
  );
  if (daysRemaining < 0) {
    return {
      daysRemaining,
      overdue: true,
      label: `Overdue by ${Math.abs(daysRemaining)} day${Math.abs(daysRemaining) === 1 ? "" : "s"}`,
    };
  }
  if (daysRemaining === 0) {
    return { daysRemaining, overdue: false, label: "Vacate date is today" };
  }
  return {
    daysRemaining,
    overdue: false,
    label: `${daysRemaining} day${daysRemaining === 1 ? "" : "s"} remaining`,
  };
}

/** Template used when the 24-hour window has closed. */
export function evictionTemplateName(): string {
  return (
    process.env.WHATSAPP_TEMPLATE_BREACH_NOTICE?.trim() ||
    "tenancy_breach_notice"
  );
}

export interface EvictionNoticeInput {
  noticeRef: string;
  tenantName: string;
  unitNumber: string;
  plotName: string;
  breachCategory: BreachCategoryId | string;
  breachDetails: string;
  noticeDays: number;
  issueDate: string;
  vacateDate: string;
  rentArrears: number;
  waterArrears: number;
  agencyName?: string;
  /** Trading / display name of the issuing agency. */
  agencyDisplayName?: string;
  /** Name of the agency's managing agent (printed on the signature block). */
  managingAgentName?: string;
  agentPhone?: string;
}

export function unitAndPropertyLabel(
  unitNumber: string,
  plotName: string
): string {
  return `Unit ${unitNumber || "—"}, ${plotName || "—"}`;
}

function money(value: number): string {
  return formatKES(Math.max(0, Number(value) || 0));
}

/**
 * The formal notice. Rendered as plain text so it can be copied into WhatsApp,
 * printed, or saved as a PDF without any formatting loss.
 */
export function buildEvictionNoticeBody(input: EvictionNoticeInput): string {
  const category = getBreachCategory(input.breachCategory);
  const details = (input.breachDetails ?? "").trim();
  const agencyName = input.agencyName?.trim() || "";
  const agencyDisplayName = input.agencyDisplayName?.trim() || "";
  const managingAgentName = input.managingAgentName?.trim() || "";
  const agentPhone = input.agentPhone?.trim() || "";
  const lines: string[] = [];

  if (agencyName) lines.push(agencyName.toUpperCase());
  const tradingLine = [
    agencyDisplayName && agencyDisplayName !== agencyName ? agencyDisplayName : "",
    managingAgentName ? `Managing Agent: ${managingAgentName}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  if (tradingLine) lines.push(tradingLine);
  if (agentPhone) lines.push(`Tel: ${agentPhone}`);
  lines.push("");
  lines.push("NOTICE TO REMEDY BREACH AND/OR VACATE PREMISES");
  lines.push(`Ref: ${input.noticeRef}`);
  lines.push(`Date of Issue: ${input.issueDate}`);
  lines.push("");
  lines.push(`TO: ${input.tenantName}`);
  lines.push(`PREMISES: ${unitAndPropertyLabel(input.unitNumber, input.plotName)}`);
  lines.push("");
  lines.push("Dear Sir/Madam,");
  lines.push("");
  lines.push(
    `RE: NOTICE TO REMEDY BREACH OF TENANCY / NOTICE TO VACATE — ${input.noticeRef}`
  );
  lines.push("");
  lines.push(
    `The above premises were let to you by the Landlord under a tenancy agreement, and the same is managed by ${agencyName} as Managing Agent. We write on behalf of the Landlord in respect of the following:`
  );
  lines.push("");
  lines.push(`1. NATURE OF BREACH — ${category.label}`);
  lines.push(category.clause);
  lines.push("");
  lines.push("2. PARTICULARS");
  if (details) {
    for (const paragraph of details.split(/\n+/)) {
      const trimmed = paragraph.trim();
      if (trimmed) lines.push(trimmed);
    }
  } else {
    lines.push(
      "The particulars of the breach are as recorded in the Managing Agent's file and are available for inspection on request."
    );
  }
  lines.push("");
  lines.push("3. OUTSTANDING ACCOUNT AS AT DATE OF THIS NOTICE");
  lines.push(`   Rent arrears: ${money(input.rentArrears)}`);
  lines.push(`   Water / utility arrears: ${money(input.waterArrears)}`);
  lines.push(
    `   Total outstanding: ${money(
      (Number(input.rentArrears) || 0) + (Number(input.waterArrears) || 0)
    )}`
  );
  lines.push("");
  lines.push("4. NOTICE");
  lines.push(
    `TAKE NOTICE that you are hereby required, within ${input.noticeDays} day(s) from the date of this notice, to remedy the breach described above.`
  );
  lines.push(
    `TAKE FURTHER NOTICE that should you fail to remedy the said breach, the Landlord shall be at liberty to terminate the tenancy and to seek possession of the premises, and you shall be required to deliver up vacant possession of the premises on or before ${input.vacateDate}.`
  );
  lines.push("");
  lines.push(
    "This notice does not authorise, and the Landlord and Managing Agent expressly disclaim, any disconnection of water or electricity, any change of locks, any exclusion from the premises or any other self-help measure. Any recovery of possession shall be carried out strictly in accordance with the law, and any balance owing shall remain recoverable from you as a debt."
  );
  lines.push("");
  lines.push(
    `Should you wish to remedy the breach, settle the outstanding balance or discuss a payment arrangement, kindly contact the Managing Agent on ${agentPhone} before the expiry of the notice period.`
  );
  lines.push("");
  lines.push("Yours faithfully,");
  lines.push("");
  lines.push("______________________________");
  if (managingAgentName) lines.push(managingAgentName);
  if (agencyName) lines.push(`Managing Agent, ${agencyName}`);
  lines.push(`For and on behalf of the Landlord`);
  lines.push(`Tel: ${agentPhone}`);

  return lines.join("\n");
}

/**
 * Body parameters for the approved `tenancy_breach_notice` Utility template:
 * [tenant_name, unit_and_property, breach_category, notice_days, vacate_date].
 */
export function buildEvictionTemplateParameters(input: {
  tenantName: string;
  unitNumber: string;
  plotName: string;
  breachCategory: string;
  noticeDays: number;
  vacateDate: string;
}): string[] {
  // The template is shared by every breach category, so keep tenant-facing
  // labels short enough to read on a phone.
  const category =
    input.breachCategory === "custom"
      ? "Custom breach"
      : getBreachCategory(input.breachCategory).label;
  return [
    input.tenantName,
    unitAndPropertyLabel(input.unitNumber, input.plotName),
    category,
    String(input.noticeDays),
    input.vacateDate,
  ];
}

/** One-line summary for the WhatsApp list view. */
export function buildEvictionWhatsAppSummary(input: {
  noticeRef: string;
  breachCategory: string;
  noticeDays: number;
  vacateDate: string;
}): string {
  return `${input.noticeRef} · ${getBreachCategory(input.breachCategory).shortLabel} · ${input.noticeDays} days · vacate ${input.vacateDate}`;
}
