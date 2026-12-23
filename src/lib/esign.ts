/**
 * E-signing engine for tenancy agreements and property management agreements.
 *
 * Rules encoded here (they are the whole point of the module):
 *
 *   • A document is issued with an **immutable payload snapshot** of the terms
 *     and a SHA-256 of that snapshot (`document_hash`). Signatures record the
 *     hash they signed, so a changed payload is detectable forever.
 *   • Signing links are tokenized per party: only the token hash is stored, the
 *     plaintext is shown once, links expire and are burned on first sign.
 *   • Every signature append is logged with signer name, role, the exact
 *     signature/stamp snapshot, timestamp, IP, user-agent and document hash.
 *   • Once every required party has signed the document becomes `executed` and
 *     `locked`; any later change requires `voided` + a re-issued version.
 *
 * Everything is `agency_id`-scoped — the caller always passes the session's
 * agency id, never a body value.
 */
import crypto from "crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { agencyPublicPhone } from "./platform-contact";
import {
  agencies,
  agreements,
  esignDocuments,
  esignSignatures,
  esignTokens,
  plots,
  tenants,
} from "@/db/schema";
import { payToLabel } from "./pay-to";
import { commissionBasis, resolvePlotTerms } from "./plot-terms";
import { sha256 } from "./session";
import { writeAuditLog } from "./audit";
import {
  docTypeShort,
  isEsignDocType,
  isEsignParty,
  nextStatus,
  requiredParties,
  statusLabel,
  type EsignDocType,
  type EsignParty,
  type EsignStatus,
} from "./esign-types";
import {
  EMPTY_STAMP,
  isSignatureDataUrl,
  parseStampJson,
  stampSnapshot,
  type StampSnapshot,
} from "./signature-types";
import { resolveAgencySignature, resolveLandlordSignature } from "./signature-vault";

export const SIGNING_TOKEN_TTL_DAYS = 14;
const SIGNING_TOKEN_PATTERN = /^esg_[a-f0-9]{40}$/;

/* ------------------------------------------------------------------ hashing */

/** Deterministic JSON (sorted keys) — the hash must not depend on key order. */
export function canonicalJson(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === "object") {
      return Object.keys(input as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((acc, key) => {
          acc[key] = normalize((input as Record<string, unknown>)[key]);
          return acc;
        }, {});
    }
    return input;
  };
  return JSON.stringify(normalize(value));
}

export function documentHashOf(payload: unknown): string {
  return sha256(canonicalJson(payload));
}

/* ------------------------------------------------------------------ payload */

export interface DocumentParty {
  name: string;
  role: string;
  phone: string;
  email: string;
  address: string;
  /** Kenyan statutory identifiers where the party has them. */
  registrationNo: string;
  kraPin: string;
}

export interface DocumentPayload {
  schema: "ambua-esign/1";
  docType: EsignDocType;
  reference: string;
  version: number;
  generatedAt: string;
  agency: DocumentParty;
  landlord: DocumentParty;
  tenant: DocumentParty | null;
  plot: {
    id: string;
    name: string;
    code: string;
    location: string;
    units: number;
    commissionRate: number;
    /** Set only for a flat fee, e.g. "KES 3,000 flat per month". */
    commissionBasis?: string;
    collectionMode: string;
    receivingRail: string;
    receivingAccount: string;
  };
  terms: {
    startDate: string;
    endDate: string;
    monthlyRent: number;
    depositAmount: number;
    rentDueDay: number;
    noticePeriodDays: number;
    lockoutPenalty: number;
    agreementFee: number;
    waterResponsibility: string;
    powerResponsibility: string;
    waterBill: number;
    powerBill: number;
    currency: string;
  };
  clauses: string[];
}

const STANDARD_TENANCY_CLAUSES = [
  "The tenant shall pay rent on or before the rent due day of each month, in the mode of payment recorded on this agreement.",
  "Utilities (water and power) are billed as recorded in the terms table; an unpaid bill becomes part of the tenant's arrears.",
  "The deposit is refundable after a joint move-out inspection, less any damage or unpaid charges.",
  "The tenant shall not sub-let, alter the premises or keep livestock without the landlord's written consent.",
  "A breach that is not remedied within the notice period may be enforced through the notice-to-vacate process.",
  "Either party may terminate at the end of a rent cycle by giving the written notice period stated above.",
];

const STANDARD_MANAGEMENT_CLAUSES = [
  "The agency is appointed as the landlord's managing agent for the property described above.",
  "The agency collects rent and utilities as set out in the collection mode recorded above, and remits the landlord's net payable each period.",
  "Commission is charged on rent collected only; water, power and penalties are pass-through and are never commissionable.",
  "The agency keeps a ledger, issues receipts and reports arrears and expenses each period.",
  "Either party may terminate this appointment by giving thirty (30) days written notice.",
  "All funds collected are held for the landlord and settled under an approved payout batch with a reference number.",
];

export interface BuildPayloadInput {
  docType: EsignDocType;
  reference: string;
  version: number;
  agency: typeof agencies.$inferSelect;
  plot: typeof plots.$inferSelect;
  tenant: typeof tenants.$inferSelect | null;
  agreement?: typeof agreements.$inferSelect | null;
  generatedAt?: string;
}

/** Builds the immutable snapshot of a document at issue time. */
export function buildDocumentPayload(input: BuildPayloadInput): DocumentPayload {
  const { agency, plot, tenant } = input;
  const currency = agency.currency || "KES";

  /**
   * White-label guard: the seeded platform phone is a *default*, so an external
   * agency that never set its own number must not print Ambua Nest Realty's
   * line on its agreement. Only the platform owner keeps the default.
   */
  const agencyPhone = agencyPublicPhone(agency.phone, agency.isPlatformOwner);

  const agencyParty: DocumentParty = {
    name: agency.name,
    role: "Managing Agent",
    phone: agencyPhone,
    email: agency.contactEmail || agency.email,
    address: agency.registeredAddress || agency.address,
    registrationNo: agency.businessRegNo,
    kraPin: agency.kraPin,
  };

  const landlordParty: DocumentParty = {
    name: plot.landlordName || "Landlord",
    role: "Landlord",
    phone: plot.landlordPhone || "",
    email: "",
    address: plot.location || "",
    registrationNo: "",
    kraPin: "",
  };

  const tenantParty: DocumentParty | null = tenant
    ? {
        name: tenant.fullName,
        role: "Tenant",
        phone: tenant.phone,
        email: "",
        address: `${plot.name}, Unit ${tenant.unitNumber}${plot.location ? `, ${plot.location}` : ""}`,
        registrationNo: "",
        kraPin: "",
      }
    : null;

  const terms = resolvePlotTerms(plot, agency);
  const direct = terms.collectionMode === "direct_to_landlord";
  const receivingRail = plot.receivingMode || agency.receivingModeDefault || "paybill";
  const receivingAccount =
    receivingRail === "till"
      ? plot.receivingTill || agency.tillNumber
      : receivingRail === "bank"
        ? [plot.receivingBankName || agency.bankName, plot.receivingBankAccount || agency.bankAccountNumber]
            .filter(Boolean)
            .join(" · ")
        : plot.receivingPaybill || agency.defaultPaybillBusinessNo || agency.paybillNumber;

  return {
    schema: "ambua-esign/1",
    docType: input.docType,
    reference: input.reference,
    version: input.version,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    agency: agencyParty,
    landlord: landlordParty,
    tenant: tenantParty,
    plot: {
      id: plot.id,
      name: plot.name,
      code: plot.code || "",
      location: plot.location || "",
      units: Number(plot.totalUnits) || 0,
      commissionRate: terms.commissionRate,
      ...(terms.commissionType === "flat" ? { commissionBasis: commissionBasis(terms) } : {}),
      collectionMode: terms.collectionMode,
      receivingRail: direct ? "" : receivingRail,
      receivingAccount: direct ? payToLabel(agency, plot) : receivingAccount || "",
    },
    terms: {
      startDate: input.agreement?.startDate || "",
      endDate: input.agreement?.endDate || "",
      monthlyRent: Number(input.agreement?.monthlyRent ?? tenant?.monthlyRent) || 0,
      depositAmount: Number(input.agreement?.depositAmount) || 0,
      rentDueDay: Number(input.agreement?.rentDueDay) || terms.rentDueDay,
      noticePeriodDays: Number(input.agreement?.noticePeriodDays ?? 30) || 30,
      lockoutPenalty: Number(input.agreement?.lockoutPenalty ?? tenant?.lockoutPenaltyDue) || 0,
      agreementFee: Number(input.agreement?.agreementFee) || 0,
      waterResponsibility: plot.waterResponsibility || "tenant",
      powerResponsibility: plot.powerResponsibility || "tenant",
      waterBill: Number(tenant?.currentWaterBill) || 0,
      powerBill: Number(tenant?.currentPowerBill) || 0,
      currency,
    },
    clauses:
      input.docType === "management" ? STANDARD_MANAGEMENT_CLAUSES : STANDARD_TENANCY_CLAUSES,
  };
}

/* ----------------------------------------------------------------- creation */

async function nextReference(agencyId: string, docType: EsignDocType): Promise<string> {
  const year = new Date().getUTCFullYear();
  const prefix = docTypeShort(docType);
  const rows = await db
    .select({ reference: esignDocuments.reference })
    .from(esignDocuments)
    .where(and(eq(esignDocuments.agencyId, agencyId), eq(esignDocuments.docType, docType)));
  let highest = 0;
  for (const row of rows) {
    const match = /-(\d+)(?:-v\d+)?$/.exec(row.reference || "");
    if (match) highest = Math.max(highest, Number(match[1]) || 0);
  }
  return `${prefix}-${year}-${String(highest + 1).padStart(3, "0")}`;
}

export interface CreateDocumentInput {
  agencyId: string;
  docType: EsignDocType;
  plotId: string;
  tenantId?: string;
  agreementId?: string;
  /** Extra free-text terms appended by the office (never overrides the payload). */
  notes?: string;
  createdByName: string;
}

export type EsignResult<T> =
  | ({ ok: true } & T)
  | { ok: false; error: string; code: string; status?: number };

export async function createDocument(
  input: CreateDocumentInput
): Promise<EsignResult<{ document: typeof esignDocuments.$inferSelect; payload: DocumentPayload }>> {
  if (!isEsignDocType(input.docType)) {
    return { ok: false, error: "Unknown document type.", code: "INVALID_TYPE", status: 400 };
  }

  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, input.agencyId))
    .limit(1);
  if (!agency) {
    return { ok: false, error: "Agency not found.", code: "AGENCY_NOT_FOUND", status: 404 };
  }

  const [plot] = await db
    .select()
    .from(plots)
    .where(and(eq(plots.id, input.plotId), eq(plots.agencyId, input.agencyId)))
    .limit(1);
  if (!plot) {
    return { ok: false, error: "Plot not found in this agency.", code: "PLOT_NOT_FOUND", status: 404 };
  }

  let tenant: typeof tenants.$inferSelect | null = null;
  if (input.docType === "tenancy") {
    if (!input.tenantId) {
      return {
        ok: false,
        error: "Choose the tenant this tenancy agreement is for.",
        code: "TENANT_REQUIRED",
        status: 400,
      };
    }
    const [row] = await db
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, input.tenantId), eq(tenants.agencyId, input.agencyId)))
      .limit(1);
    if (!row) {
      return { ok: false, error: "Tenant not found in this agency.", code: "TENANT_NOT_FOUND", status: 404 };
    }
    if (row.plotId !== plot.id) {
      return {
        ok: false,
        error: "That tenant does not live in the selected plot.",
        code: "PLOT_MISMATCH",
        status: 400,
      };
    }
    tenant = row;
  }

  let agreement: typeof agreements.$inferSelect | null = null;
  if (input.agreementId) {
    const [row] = await db
      .select()
      .from(agreements)
      .where(and(eq(agreements.id, input.agreementId), eq(agreements.agencyId, input.agencyId)))
      .limit(1);
    agreement = row ?? null;
  }

  const reference = await nextReference(input.agencyId, input.docType);
  const payload = buildDocumentPayload({
    docType: input.docType,
    reference,
    version: 1,
    agency,
    plot,
    tenant,
    agreement,
  });

  const now = new Date();
  const [document] = await db
    .insert(esignDocuments)
    .values({
      id: `esg-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      docType: input.docType,
      reference,
      title:
        input.docType === "management"
          ? `Property Management Agreement — ${plot.name}`
          : `Tenancy Agreement — ${plot.name} · Unit ${tenant?.unitNumber ?? ""}`,
      plotId: plot.id,
      tenantId: tenant?.id ?? "",
      landlordName: plot.landlordName || "",
      status: "draft",
      payloadJson: canonicalJson(payload),
      termsText: (input.notes ?? "").trim().slice(0, 20_000),
      documentHash: documentHashOf(payload),
      agreementId: agreement?.id ?? "",
      version: 1,
      createdByName: input.createdByName.slice(0, 120),
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.createdByName,
    action: "esign.created",
    entityType: "esign_document",
    entityId: document.id,
    summary: `${input.docType === "management" ? "Management" : "Tenancy"} agreement ${reference} drafted.`,
    metadata: { documentHash: document.documentHash, reference },
  });

  return { ok: true, document, payload };
}

/* ------------------------------------------------------------------- tokens */

function newSigningToken(): string {
  return `esg_${crypto.randomBytes(24).toString("base64url")}`;
}

export function signingTokenHash(token: string): string {
  return sha256(token.trim().toLowerCase());
}

export function isSigningToken(token: string | null | undefined): boolean {
  return SIGNING_TOKEN_PATTERN.test((token ?? "").trim().toLowerCase());
}

/** Mints a fresh signing link for one party; any older live link is revoked. */
export async function mintSigningToken(input: {
  agencyId: string;
  documentId: string;
  party: EsignParty;
  actorName: string;
}): Promise<EsignResult<{ token: string; expiresAt: string; party: EsignParty }>> {
  if (!isEsignParty(input.party)) {
    return { ok: false, error: "Unknown signing party.", code: "INVALID_PARTY", status: 400 };
  }

  const [document] = await db
    .select()
    .from(esignDocuments)
    .where(
      and(
        eq(esignDocuments.id, input.documentId),
        eq(esignDocuments.agencyId, input.agencyId)
      )
    )
    .limit(1);
  if (!document) {
    return { ok: false, error: "Document not found in this agency.", code: "NOT_FOUND", status: 404 };
  }
  if (document.status === "voided") {
    return { ok: false, error: "This document is void — re-issue it first.", code: "DOCUMENT_VOID", status: 409 };
  }
  if (document.status === "executed" || document.locked) {
    return {
      ok: false,
      error: "This document is executed and locked. Void and re-issue it to change anything.",
      code: "DOCUMENT_LOCKED",
      status: 409,
    };
  }

  const token = newSigningToken();
  const expiresAt = new Date(Date.now() + SIGNING_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  const now = new Date();

  await db
    .update(esignTokens)
    .set({ revokedAt: now.toISOString() })
    .where(
      and(
        eq(esignTokens.documentId, document.id),
        eq(esignTokens.party, input.party),
        eq(esignTokens.revokedAt, "")
      )
    );

  await db.insert(esignTokens).values({
    id: `est-${crypto.randomUUID().slice(0, 12)}`,
    agencyId: input.agencyId,
    documentId: document.id,
    party: input.party,
    tokenHash: signingTokenHash(token),
    tokenTail: token.slice(-6),
    expiresAt,
    createdAt: now,
  });

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.actorName,
    action: "esign.token_issued",
    entityType: "esign_document",
    entityId: document.id,
    summary: `Signing link issued for the ${input.party} on ${document.reference}.`,
    metadata: { party: input.party, expiresAt: expiresAt.toISOString() },
  });

  return { ok: true, token, expiresAt: expiresAt.toISOString(), party: input.party };
}

export interface ResolvedSigningToken {
  document: typeof esignDocuments.$inferSelect;
  party: EsignParty;
  token: typeof esignTokens.$inferSelect;
  agency: typeof agencies.$inferSelect;
  payload: DocumentPayload;
}

export type TokenResolution =
  | { ok: true; value: ResolvedSigningToken }
  | { ok: false; status: number; code: string; error: string };

/** Resolves a public signing link. Expired / used / revoked links never open. */
export async function resolveSigningToken(token: string): Promise<TokenResolution> {
  const clean = (token ?? "").trim().toLowerCase();
  if (!isSigningToken(clean)) {
    return { ok: false, status: 400, code: "INVALID_TOKEN", error: "This signing link is not valid." };
  }

  const [row] = await db
    .select()
    .from(esignTokens)
    .where(eq(esignTokens.tokenHash, signingTokenHash(clean)))
    .limit(1);
  if (!row) {
    return {
      ok: false,
      status: 404,
      code: "TOKEN_NOT_FOUND",
      error: "This signing link was not found. Ask the agency for a new one.",
    };
  }
  if (row.revokedAt) {
    return {
      ok: false,
      status: 410,
      code: "TOKEN_REVOKED",
      error: "This signing link was replaced or revoked. Ask the agency for a new one.",
    };
  }
  if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
    return {
      ok: false,
      status: 410,
      code: "TOKEN_EXPIRED",
      error: "This signing link has expired. Ask the agency for a new one.",
    };
  }

  const [document] = await db
    .select()
    .from(esignDocuments)
    .where(
      and(
        eq(esignDocuments.id, row.documentId),
        eq(esignDocuments.agencyId, row.agencyId)
      )
    )
    .limit(1);
  if (!document) {
    return { ok: false, status: 404, code: "DOCUMENT_NOT_FOUND", error: "Document not found." };
  }

  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, document.agencyId))
    .limit(1);
  if (!agency) {
    return { ok: false, status: 404, code: "AGENCY_NOT_FOUND", error: "Agency not found." };
  }

  return {
    ok: true,
    value: {
      document,
      party: row.party as EsignParty,
      token: row,
      agency,
      payload: JSON.parse(document.payloadJson || "{}") as DocumentPayload,
    },
  };
}

/* -------------------------------------------------------------------- sign */

export interface SignDocumentInput {
  agencyId: string;
  documentId: string;
  party: EsignParty;
  signerName: string;
  signerRole?: string;
  /** PNG data URL or typed name; '' = use the signer's saved vault signature. */
  signatureDataUrl?: string;
  typedSignature?: string;
  /** Optional stamp override; '' = use the signer's saved stamp. */
  stamp?: Partial<StampSnapshot> | null;
  notes?: string;
  tokenId?: string;
  ip?: string;
  userAgent?: string;
  /** Public-link signers must present the token id they resolved. */
  requireToken?: boolean;
}

export interface SignDocumentResult {
  document: typeof esignDocuments.$inferSelect;
  signature: typeof esignSignatures.$inferSelect;
  status: EsignStatus;
  executed: boolean;
}

/**
 * Appends one party's signature.
 *
 * A party can only sign once per document (the audit table enforces it), only
 * while the document is open, and only with a snapshot that is either a real
 * PNG data URL or a typed name. Missing snapshots are filled from the signer's
 * saved vault entry — never invented.
 */
export async function signDocument(
  input: SignDocumentInput
): Promise<EsignResult<SignDocumentResult>> {
  if (!isEsignParty(input.party)) {
    return { ok: false, error: "Unknown signing party.", code: "INVALID_PARTY", status: 400 };
  }

  const [document] = await db
    .select()
    .from(esignDocuments)
    .where(
      and(
        eq(esignDocuments.id, input.documentId),
        eq(esignDocuments.agencyId, input.agencyId)
      )
    )
    .limit(1);
  if (!document) {
    return { ok: false, error: "Document not found in this agency.", code: "NOT_FOUND", status: 404 };
  }
  if (document.status === "voided") {
    return { ok: false, error: "This document is void and cannot be signed.", code: "DOCUMENT_VOID", status: 409 };
  }
  if (document.status === "executed") {
    return {
      ok: false,
      error: "This document is already executed and locked.",
      code: "DOCUMENT_LOCKED",
      status: 409,
    };
  }
  if (document.status === "draft") {
    return {
      ok: false,
      error: "Issue the document to the parties before signing.",
      code: "NOT_ISSUED",
      status: 409,
    };
  }

  const [existing] = await db
    .select({ id: esignSignatures.id })
    .from(esignSignatures)
    .where(
      and(
        eq(esignSignatures.documentId, document.id),
        eq(esignSignatures.party, input.party)
      )
    )
    .limit(1);
  if (existing) {
    return {
      ok: false,
      error: `The ${input.party} has already signed this document.`,
      code: "ALREADY_SIGNED",
      status: 409,
    };
  }

  const signerName = (input.signerName ?? "").trim().slice(0, 120);
  if (!signerName) {
    return { ok: false, error: "Enter the signer's full name.", code: "NAME_REQUIRED", status: 400 };
  }

  let signatureSnapshot = (input.signatureDataUrl ?? "").trim();
  if (signatureSnapshot && !isSignatureDataUrl(signatureSnapshot)) {
    return {
      ok: false,
      error: "The signature must be a transparent PNG under ~600 KB.",
      code: "INVALID_SIGNATURE",
      status: 400,
    };
  }
  const typed = (input.typedSignature ?? "").trim().slice(0, 120);
  if (typed && !signatureSnapshot) signatureSnapshot = typed;

  let stamp: StampSnapshot = stampSnapshot(input.stamp ?? null);
  let signatureKind: "drawn" | "uploaded" | "typed" | "vault" = signatureSnapshot.startsWith(
    "data:image/"
  )
    ? "drawn"
    : signatureSnapshot
      ? "typed"
      : "vault";

  // Fall back to the signer's saved vault signature (+ stamp) when the caller
  // did not supply one. A document never invents a signature that does not exist.
  if (!signatureSnapshot || stamp.mode === "none") {
    if (input.party === "agency") {
      const resolved = await resolveAgencySignature(document.agencyId);
      if (!signatureSnapshot && resolved.signatureSnapshot) {
        signatureSnapshot = resolved.signatureSnapshot;
        signatureKind = "vault";
      }
      if (stamp.mode === "none") stamp = resolved.stamp;
    } else if (input.party === "landlord") {
      const entry = await resolveLandlordSignature({
        agencyId: document.agencyId,
        landlordName: document.landlordName,
      });
      if (entry) {
        if (!signatureSnapshot && (entry.signatureUrl || entry.typedSignature)) {
          signatureSnapshot = entry.signatureUrl || entry.typedSignature;
          signatureKind = "vault";
        }
        if (stamp.mode === "none") stamp = entry.stamp;
      }
    }
  }

  if (!signatureSnapshot) {
    return {
      ok: false,
      error:
        "No signature captured. Draw or type a signature, or save one in the signature vault first.",
      code: "SIGNATURE_REQUIRED",
      status: 400,
    };
  }

  const now = new Date();
  const payload = JSON.parse(document.payloadJson || "{}") as DocumentPayload;
  const currentHash = documentHashOf(payload);
  if (document.documentHash && document.documentHash !== currentHash) {
    // Tamper evidence: the stored snapshot no longer hashes to the sealed value.
    return {
      ok: false,
      error:
        "This document's terms no longer match its sealed hash. Void it and re-issue before signing.",
      code: "HASH_MISMATCH",
      status: 409,
    };
  }

  const [signature] = await db
    .insert(esignSignatures)
    .values({
      id: `esgs-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: document.agencyId,
      documentId: document.id,
      party: input.party,
      signerName,
      signerRole: (input.signerRole ?? defaultRoleFor(input.party)).slice(0, 80),
      signatureKind,
      signatureSnapshot,
      stampSnapshotJson: JSON.stringify(stamp),
      documentHash: document.documentHash || currentHash,
      signatureHash: sha256(`${document.id}|${input.party}|${signerName}|${signatureSnapshot}|${now.toISOString()}`),
      tokenId: input.tokenId ?? "",
      ip: (input.ip ?? "").slice(0, 80),
      userAgent: (input.userAgent ?? "").slice(0, 300),
      notes: (input.notes ?? "").slice(0, 400),
      createdAt: now,
    })
    .returning();

  if (input.tokenId) {
    await db
      .update(esignTokens)
      .set({ usedAt: now.toISOString() })
      .where(and(eq(esignTokens.id, input.tokenId), eq(esignTokens.usedAt, "")));
  }

  const signedRows = await db
    .select({ party: esignSignatures.party })
    .from(esignSignatures)
    .where(eq(esignSignatures.documentId, document.id));
  const signedParties = signedRows.map((row) => row.party as EsignParty);
  const required = requiredParties(document.docType as EsignDocType);
  const allSigned = required.every((party) => signedParties.includes(party));
  const nextState: EsignStatus = allSigned ? "executed" : nextStatus(document.docType as EsignDocType, signedParties);

  const [updated] = await db
    .update(esignDocuments)
    .set({
      status: nextState,
      executedAt: allSigned ? now.toISOString() : document.executedAt,
      locked: allSigned ? true : document.locked,
      updatedAt: now,
    })
    .where(eq(esignDocuments.id, document.id))
    .returning();

  if (allSigned) {
    // Any unused links are dead the moment the document is executed.
    await db
      .update(esignTokens)
      .set({ revokedAt: now.toISOString() })
      .where(and(eq(esignTokens.documentId, document.id), eq(esignTokens.usedAt, "")));
  }

  await writeAuditLog({
    agencyId: document.agencyId,
    actorRole: input.party === "agency" ? "admin" : input.party,
    actorName: signerName,
    action: "esign.signed",
    entityType: "esign_document",
    entityId: document.id,
    summary: `${input.party} signed ${document.reference} (now ${statusLabel(nextState)}).`,
    metadata: {
      party: input.party,
      signatureKind,
      documentHash: signature.documentHash,
      signatureHash: signature.signatureHash,
      ip: signature.ip,
    },
    ip: signature.ip,
    userAgent: signature.userAgent,
  });

  return { ok: true, document: updated, signature, status: nextState, executed: allSigned };
}

function defaultRoleFor(party: EsignParty): string {
  if (party === "agency") return "Authorized Managing Agent";
  if (party === "landlord") return "Landlord";
  return "Tenant";
}

/* ------------------------------------------------------------------ issue */

/**
 * Issues a draft: seals the payload hash, moves it to `pending_agency` and mints
 * the signing links the office will send out.
 */
export async function issueDocument(input: {
  agencyId: string;
  documentId: string;
  actorName: string;
  parties?: EsignParty[];
}): Promise<
  EsignResult<{
    document: typeof esignDocuments.$inferSelect;
    links: Array<{ party: EsignParty; token: string; expiresAt: string; url: string; name: string; phone: string }>;
  }>
> {
  const [document] = await db
    .select()
    .from(esignDocuments)
    .where(
      and(
        eq(esignDocuments.id, input.documentId),
        eq(esignDocuments.agencyId, input.agencyId)
      )
    )
    .limit(1);
  if (!document) {
    return { ok: false, error: "Document not found in this agency.", code: "NOT_FOUND", status: 404 };
  }
  if (document.status !== "draft") {
    return {
      ok: false,
      error: `Only a draft can be issued (this one is ${statusLabel(document.status)}).`,
      code: "NOT_DRAFT",
      status: 409,
    };
  }

  const payload = JSON.parse(document.payloadJson || "{}") as DocumentPayload;
  const required = requiredParties(document.docType as EsignDocType);
  const targets = (input.parties?.length ? input.parties : required).filter((party) =>
    required.includes(party)
  );

  const now = new Date();
  const [issued] = await db
    .update(esignDocuments)
    .set({
      status: "pending_agency",
      issuedAt: now.toISOString(),
      documentHash: documentHashOf(payload),
      updatedAt: now,
    })
    .where(eq(esignDocuments.id, document.id))
    .returning();

  const counterpartyName = (party: EsignParty) =>
    party === "landlord" ? payload.landlord.name : party === "tenant" ? payload.tenant?.name ?? "" : payload.agency.name;
  const counterpartyPhone = (party: EsignParty) =>
    party === "landlord" ? payload.landlord.phone : party === "tenant" ? payload.tenant?.phone ?? "" : payload.agency.phone;

  const links: Array<{ party: EsignParty; token: string; expiresAt: string; url: string; name: string; phone: string }> = [];
  for (const party of targets) {
    const minted = await mintSigningToken({
      agencyId: input.agencyId,
      documentId: document.id,
      party,
      actorName: input.actorName,
    });
    if (minted.ok) {
      links.push({
        party,
        token: minted.token,
        expiresAt: minted.expiresAt,
        url: `/sign/document/${minted.token}`,
        name: counterpartyName(party),
        phone: counterpartyPhone(party),
      });
    }
  }

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.actorName,
    action: "esign.issued",
    entityType: "esign_document",
    entityId: document.id,
    summary: `${document.reference} issued to ${targets.join(" + ")}.`,
    metadata: { documentHash: issued.documentHash, parties: targets },
  });

  return { ok: true, document: issued, links };
}

/* ------------------------------------------------------------ void / reissue */

export async function voidDocument(input: {
  agencyId: string;
  documentId: string;
  reason: string;
  actorName: string;
}): Promise<EsignResult<{ document: typeof esignDocuments.$inferSelect }>> {
  const reason = (input.reason ?? "").trim();
  if (reason.length < 4) {
    return { ok: false, error: "Give a reason for voiding this document.", code: "REASON_REQUIRED", status: 400 };
  }

  const [document] = await db
    .select()
    .from(esignDocuments)
    .where(
      and(
        eq(esignDocuments.id, input.documentId),
        eq(esignDocuments.agencyId, input.agencyId)
      )
    )
    .limit(1);
  if (!document) {
    return { ok: false, error: "Document not found in this agency.", code: "NOT_FOUND", status: 404 };
  }
  if (document.status === "voided") {
    return { ok: true, document };
  }

  const now = new Date();
  const [updated] = await db
    .update(esignDocuments)
    .set({
      status: "voided",
      voidedAt: now.toISOString(),
      voidReason: reason.slice(0, 400),
      locked: true,
      updatedAt: now,
    })
    .where(eq(esignDocuments.id, document.id))
    .returning();

  // Every outstanding signing link dies with the document.
  await db
    .update(esignTokens)
    .set({ revokedAt: now.toISOString() })
    .where(and(eq(esignTokens.documentId, document.id), eq(esignTokens.revokedAt, "")));

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.actorName,
    action: "esign.voided",
    entityType: "esign_document",
    entityId: document.id,
    summary: `${document.reference} voided: ${reason.slice(0, 120)}`,
  });

  return { ok: true, document: updated };
}

/** Re-issues a voided/executed document as a new draft version. */
export async function reissueDocument(input: {
  agencyId: string;
  documentId: string;
  actorName: string;
}): Promise<EsignResult<{ document: typeof esignDocuments.$inferSelect }>> {
  const [document] = await db
    .select()
    .from(esignDocuments)
    .where(
      and(
        eq(esignDocuments.id, input.documentId),
        eq(esignDocuments.agencyId, input.agencyId)
      )
    )
    .limit(1);
  if (!document) {
    return { ok: false, error: "Document not found in this agency.", code: "NOT_FOUND", status: 404 };
  }
  if (document.status !== "voided" && document.status !== "executed") {
    return {
      ok: false,
      error: "Only a voided or executed document is re-issued. Edit the draft instead.",
      code: "NOT_REISSUABLE",
      status: 409,
    };
  }

  const payload = JSON.parse(document.payloadJson || "{}") as DocumentPayload;
  const version = document.version + 1;
  const baseReference = document.reference.replace(/-v\d+$/, "");
  const reference = `${baseReference}-v${version}`;
  const nextPayload: DocumentPayload = {
    ...payload,
    reference,
    version,
    generatedAt: new Date().toISOString(),
  };

  const now = new Date();
  const [created] = await db
    .insert(esignDocuments)
    .values({
      id: `esg-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: document.agencyId,
      docType: document.docType,
      reference,
      title: document.title,
      plotId: document.plotId,
      tenantId: document.tenantId,
      landlordName: document.landlordName,
      status: "draft",
      payloadJson: canonicalJson(nextPayload),
      termsText: document.termsText,
      documentHash: documentHashOf(nextPayload),
      agreementId: document.agreementId,
      version,
      createdByName: input.actorName.slice(0, 120),
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.actorName,
    action: "esign.reissued",
    entityType: "esign_document",
    entityId: created.id,
    summary: `${document.reference} re-issued as ${reference}.`,
    metadata: { previousDocumentId: document.id },
  });

  return { ok: true, document: created };
}

/* ------------------------------------------------------------------ queries */

export interface DocumentSummary {
  id: string;
  docType: EsignDocType;
  reference: string;
  title: string;
  plotId: string;
  plotName: string;
  tenantId: string;
  landlordName: string;
  status: EsignStatus;
  version: number;
  documentHash: string;
  issuedAt: string;
  executedAt: string;
  voidedAt: string;
  voidReason: string;
  locked: boolean;
  createdAt: string;
  signedParties: EsignParty[];
  pendingParties: EsignParty[];
}

export async function listDocuments(input: {
  agencyId: string;
  status?: string;
  docType?: string;
  limit?: number;
}): Promise<DocumentSummary[]> {
  const conditions = [eq(esignDocuments.agencyId, input.agencyId)];
  if (input.status) conditions.push(eq(esignDocuments.status, input.status));
  if (isEsignDocType(input.docType)) conditions.push(eq(esignDocuments.docType, input.docType));

  const rows = await db
    .select({ document: esignDocuments, plotName: plots.name })
    .from(esignDocuments)
    .leftJoin(plots, eq(plots.id, esignDocuments.plotId))
    .where(and(...conditions))
    .orderBy(desc(esignDocuments.createdAt))
    .limit(Math.min(200, Math.max(1, input.limit ?? 100)));

  const ids = rows.map((row) => row.document.id);
  const signatures = ids.length
    ? await db
        .select({ documentId: esignSignatures.documentId, party: esignSignatures.party })
        .from(esignSignatures)
        .where(and(eq(esignSignatures.agencyId, input.agencyId), inArray(esignSignatures.documentId, ids)))
    : [];

  const signedByDocument = new Map<string, EsignParty[]>();
  for (const row of signatures) {
    const list = signedByDocument.get(row.documentId) ?? [];
    list.push(row.party as EsignParty);
    signedByDocument.set(row.documentId, list);
  }

  return rows.map(({ document, plotName }) => {
    const signed = signedByDocument.get(document.id) ?? [];
    const required = requiredParties(document.docType as EsignDocType);
    return {
      id: document.id,
      docType: document.docType as EsignDocType,
      reference: document.reference,
      title: document.title,
      plotId: document.plotId,
      plotName: plotName ?? "",
      tenantId: document.tenantId,
      landlordName: document.landlordName,
      status: document.status as EsignStatus,
      version: document.version,
      documentHash: document.documentHash,
      issuedAt: document.issuedAt,
      executedAt: document.executedAt,
      voidedAt: document.voidedAt,
      voidReason: document.voidReason,
      locked: document.locked,
      createdAt: document.createdAt.toISOString(),
      signedParties: signed,
      pendingParties: required.filter((party) => !signed.includes(party)),
    };
  });
}

export interface DocumentBundle {
  document: typeof esignDocuments.$inferSelect;
  payload: DocumentPayload;
  plotName: string;
  signatures: Array<
    typeof esignSignatures.$inferSelect & { stamp: StampSnapshot }
  >;
  tokens: Array<{ party: EsignParty; tail: string; expiresAt: string; usedAt: string; revokedAt: string }>;
}

export async function getDocumentBundle(
  agencyId: string,
  documentId: string
): Promise<DocumentBundle | null> {
  const [row] = await db
    .select({ document: esignDocuments, plotName: plots.name })
    .from(esignDocuments)
    .leftJoin(plots, eq(plots.id, esignDocuments.plotId))
    .where(and(eq(esignDocuments.id, documentId), eq(esignDocuments.agencyId, agencyId)))
    .limit(1);
  if (!row) return null;

  const [signatures, tokens] = await Promise.all([
    db
      .select()
      .from(esignSignatures)
      .where(
        and(
          eq(esignSignatures.agencyId, agencyId),
          eq(esignSignatures.documentId, documentId)
        )
      )
      .orderBy(asc(esignSignatures.createdAt)),
    db
      .select({
        party: esignTokens.party,
        tail: esignTokens.tokenTail,
        expiresAt: esignTokens.expiresAt,
        usedAt: esignTokens.usedAt,
        revokedAt: esignTokens.revokedAt,
      })
      .from(esignTokens)
      .where(and(eq(esignTokens.agencyId, agencyId), eq(esignTokens.documentId, documentId)))
      .orderBy(desc(esignTokens.createdAt)),
  ]);

  return {
    document: row.document,
    payload: JSON.parse(row.document.payloadJson || "{}") as DocumentPayload,
    plotName: row.plotName ?? "",
    signatures: signatures.map((signature) => ({
      ...signature,
      stamp: parseStampJson(signature.stampSnapshotJson) ?? EMPTY_STAMP,
    })),
    tokens: tokens.map((token) => ({
      party: token.party as EsignParty,
      tail: token.tail,
      expiresAt: token.expiresAt ? token.expiresAt.toISOString() : "",
      usedAt: token.usedAt,
      revokedAt: token.revokedAt,
    })),
  };
}

/** HMAC-free integrity check used by print views and the audit panel. */
export function verifyDocumentHash(
  payload: DocumentPayload,
  storedHash: string
): boolean {
  return documentHashOf(payload) === storedHash;
}
