/**
 * E-signing vocabulary — pure, client-safe (no database imports).
 */

export type EsignDocType = "tenancy" | "management";
export type EsignStatus =
  | "draft"
  | "pending_agency"
  | "pending_landlord"
  | "pending_tenant"
  | "executed"
  | "voided";
export type EsignParty = "agency" | "landlord" | "tenant";

export const ESIGN_DOC_TYPES: Array<{
  id: EsignDocType;
  label: string;
  short: string;
  blurb: string;
}> = [
  {
    id: "management",
    label: "Property Management Agreement",
    short: "PMA",
    blurb: "Agency ↔ Landlord: plot details, commission, collection & remittance mode.",
  },
  {
    id: "tenancy",
    label: "Tenancy Agreement",
    short: "TA",
    blurb: "Agency/Landlord ↔ Tenant: unit, rent, deposit, utility terms, standard clauses.",
  },
];

export const ESIGN_STATUSES: Array<{ id: EsignStatus; label: string }> = [
  { id: "draft", label: "Draft" },
  { id: "pending_agency", label: "Awaiting agency" },
  { id: "pending_landlord", label: "Awaiting landlord" },
  { id: "pending_tenant", label: "Awaiting tenant" },
  { id: "executed", label: "Executed" },
  { id: "voided", label: "Voided" },
];

export function isEsignDocType(value: unknown): value is EsignDocType {
  return value === "tenancy" || value === "management";
}

export function isEsignParty(value: unknown): value is EsignParty {
  return value === "agency" || value === "landlord" || value === "tenant";
}

export function docTypeLabel(value: string): string {
  return ESIGN_DOC_TYPES.find((type) => type.id === value)?.label ?? "Agreement";
}

export function docTypeShort(value: string): string {
  return ESIGN_DOC_TYPES.find((type) => type.id === value)?.short ?? "DOC";
}

export function statusLabel(value: string): string {
  return ESIGN_STATUSES.find((status) => status.id === value)?.label ?? value;
}

export function partyLabel(value: string): string {
  if (value === "agency") return "Managing Agent";
  if (value === "landlord") return "Landlord";
  if (value === "tenant") return "Tenant";
  return value;
}

/** Who must sign before a document is executed. */
export function requiredParties(docType: EsignDocType): EsignParty[] {
  return docType === "management" ? ["agency", "landlord"] : ["agency", "tenant"];
}

/** The waiting status that corresponds to a party. */
export function pendingStatusFor(party: EsignParty): EsignStatus {
  if (party === "landlord") return "pending_landlord";
  if (party === "tenant") return "pending_tenant";
  return "pending_agency";
}

/** Mirrors the server state machine — used to preview the next step in the UI. */
export function nextStatus(
  docType: EsignDocType,
  signedParties: EsignParty[]
): EsignStatus {
  const required = requiredParties(docType);
  const missing = required.filter((party) => !signedParties.includes(party));
  if (!missing.length) return "executed";
  return pendingStatusFor(missing[0]);
}

export function statusTone(value: string): "neutral" | "warn" | "good" | "bad" {
  if (value === "executed") return "good";
  if (value === "voided") return "bad";
  if (value === "draft") return "neutral";
  return "warn";
}
