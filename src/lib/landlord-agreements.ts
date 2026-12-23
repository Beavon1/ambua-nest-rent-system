/**
 * Digital Landlord Management Agreement with e-signature.
 *
 * The agency drafts an agreement for one landlord covering one or more plots,
 * with the plots' own commission, settlement window and collection mode. The landlord signs it through a
 * scoped link; the signed document is fingerprinted with a SHA-256 hash that is
 * printed on both A4 copies, which is what makes the PDF verifiable later.
 */
import crypto from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { agencies, landlordAgreements, plots } from "@/db/schema";
import {
  commissionBasis,
  ordinal,
  resolvePlotTerms,
  settlementLabel,
  type PlotTerms,
} from "./plot-terms";
import { eatDateISO, formatEAT } from "./time-eat";
import { writeAuditLog } from "./audit";

export const AGREEMENT_STATUS = {
  pending: "pending_signature",
  signed: "signed",
  revoked: "revoked",
} as const;

export type AgreementStatus =
  (typeof AGREEMENT_STATUS)[keyof typeof AGREEMENT_STATUS];

export interface CreateAgreementInput {
  agencyId: string;
  landlordName: string;
  landlordPhone: string;
  landlordIdRef?: string;
  plotIds: string[];
  /** Override the plots' own commission or settlement day. */
  managementFeeRate?: number;
  payoutDay?: number;
  payoutRules?: string;
  createdBy: string;
}

export interface CreateAgreementResult {
  ok: boolean;
  error?: string;
  agreementId?: string;
  signToken?: string;
  signPath?: string;
  fee?: string;
  settlement?: string;
  plotNames?: string[];
}

/** Default rules printed into the agreement body, for the plots' collection mode. */
export function defaultPayoutRules(agencyName: string, terms: PlotTerms): string {
  const when = settlementLabel(terms);
  const basis = commissionBasis(terms);
  return [
    ...(terms.collectionMode === "direct_to_landlord"
      ? [
          `Tenants pay rent and deposits straight to the landlord's account.`,
          `The landlord pays ${agencyName} a management commission of ${basis}, plus approved plot expenses the agency has paid.`,
          `The commission is due on the ${when}.`,
        ]
      : [
          `${agencyName} collects rent, water and utility payments on the landlord's behalf.`,
          `A management commission of ${basis} and approved plot expenses are deducted each month.`,
          `The net remittance is paid to the landlord on the ${when}.`,
          `Tenant security deposits are held in trust and are never part of a remittance.`,
        ]),
    `Rent is due from tenants on the ${ordinal(terms.rentDueDay)} of each month.`,
    `A payment reference is recorded for every settlement and is available on the landlord portal.`,
    `Either party may terminate with 30 days' written notice; signed copies stay downloadable.`,
  ].join("\n");
}

/** "7.5% of rent collected" or "KES 3,000 flat per month". */
export function agreementFee(agreement: { managementFeeRate: number; managementFeeFlat: number }): string {
  return commissionBasis({
    commissionType: agreement.managementFeeFlat > 0 ? "flat" : "percent",
    commissionRate: agreement.managementFeeRate,
    commissionFlat: agreement.managementFeeFlat,
  });
}

/** "15th–16th of the following month". */
export function agreementSettlement(agreement: { settlementLabel: string; payoutDay: number }): string {
  return agreement.settlementLabel || `${ordinal(agreement.payoutDay)} of the following month`;
}

/**
 * Immutable fingerprint of the agreement's substance.
 * Recomputed at signing and printed on both A4 copies.
 */
export function agreementDocumentHash(input: {
  id: string;
  agencyId: string;
  landlordName: string;
  landlordPhone: string;
  landlordIdRef: string;
  plotIds: string[];
  managementFeeRate: number;
  payoutDay: number;
  payoutRules: string;
  signerName: string;
  signerPhone: string;
  signatureMethod: string;
  signedAt: string;
}): string {
  const canonical = [
    input.id,
    input.agencyId,
    input.landlordName.trim().toUpperCase(),
    input.landlordPhone.trim(),
    input.landlordIdRef.trim().toUpperCase(),
    [...input.plotIds].sort().join(","),
    input.managementFeeRate.toFixed(2),
    String(input.payoutDay),
    input.payoutRules.trim(),
    input.signerName.trim().toUpperCase(),
    input.signerPhone.trim(),
    input.signatureMethod.trim(),
    input.signedAt,
  ].join("\n");
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

export async function createLandlordAgreement(
  input: CreateAgreementInput
): Promise<CreateAgreementResult> {
  if (input.plotIds.length === 0) {
    return { ok: false, error: "Choose at least one property for this agreement." };
  }

  const plotRows = await db
    .select()
    .from(plots)
    .where(and(eq(plots.agencyId, input.agencyId), inArray(plots.id, input.plotIds)));

  if (plotRows.length !== input.plotIds.length) {
    return { ok: false, error: "One or more properties do not belong to this agency." };
  }

  const [agency] = await db.select().from(agencies).where(eq(agencies.id, input.agencyId)).limit(1);
  const [terms, ...others] = plotRows.map((plot): PlotTerms => {
    const resolved = resolvePlotTerms(plot, agency);
    if (input.managementFeeRate !== undefined) {
      resolved.commissionType = "percent";
      resolved.commissionRate = input.managementFeeRate;
      resolved.commissionFlat = 0;
    }
    if (input.payoutDay !== undefined) {
      resolved.settlementStartDay = input.payoutDay;
      resolved.settlementEndDay = input.payoutDay;
    }
    return resolved;
  });
  const summaryOf = (item: PlotTerms) =>
    [item.collectionMode, commissionBasis(item), settlementLabel(item), item.rentDueDay].join("|");
  if (others.some((item) => summaryOf(item) !== summaryOf(terms))) {
    return {
      ok: false,
      error: "These properties have different commission, due-day or collection settings. Draft one agreement for each.",
    };
  }
  const feeRate = terms.commissionRate;
  const payoutDay = terms.settlementStartDay;
  const payoutRules =
    input.payoutRules?.trim() || defaultPayoutRules(agency?.displayName || agency?.name || "The agency", terms);

  const token = crypto.randomBytes(24).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const now = new Date();

  const [agreement] = await db
    .insert(landlordAgreements)
    .values({
      id: `lag-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      landlordName: input.landlordName.trim(),
      landlordPhone: input.landlordPhone.trim(),
      landlordIdRef: input.landlordIdRef?.trim() ?? "",
      plotIdsJson: JSON.stringify(input.plotIds),
      plotNamesJson: JSON.stringify(plotRows.map((plot) => plot.name)),
      managementFeeRate: feeRate,
      managementFeeFlat: terms.commissionFlat,
      collectionMode: terms.collectionMode,
      settlementLabel: settlementLabel(terms),
      payoutDay,
      payoutRules,
      status: AGREEMENT_STATUS.pending,
      signToken: token,
      signTokenHash: tokenHash,
      effectiveFrom: eatDateISO(now),
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.createdBy,
    actorPortal: "admin",
    actorScope: "",
    action: "landlord_agreement.created",
    entityType: "landlord_agreement",
    entityId: agreement.id,
    summary: `Management agreement drafted for ${agreement.landlordName} (${plotRows.length} property/ies, ${commissionBasis(terms)})`,
    after: { feeRate, payoutDay, plotIds: input.plotIds },
    metadata: {},
    ip: "",
    userAgent: "",
  });

  return {
    ok: true,
    agreementId: agreement.id,
    signToken: token,
    signPath: `/agreement/${token}`,
    fee: agreementFee(agreement),
    settlement: agreementSettlement(agreement),
    plotNames: plotRows.map((plot) => plot.name),
  };
}

export interface SignAgreementInput {
  token: string;
  signerName: string;
  signerPhone: string;
  signatureData: string;
  signatureMethod: "typed" | "drawn";
  ip?: string;
  userAgent?: string;
}

export interface SignAgreementResult {
  ok: boolean;
  error?: string;
  code?: "NOT_FOUND" | "ALREADY_SIGNED" | "INVALID_SIGNATURE";
  agreementId?: string;
  documentHash?: string;
  signedAt?: string;
}

export async function signLandlordAgreement(
  input: SignAgreementInput
): Promise<SignAgreementResult> {
  const tokenHash = crypto.createHash("sha256").update(input.token).digest("hex");
  const [agreement] = await db
    .select()
    .from(landlordAgreements)
    .where(eq(landlordAgreements.signTokenHash, tokenHash))
    .limit(1);

  if (!agreement) return { ok: false, error: "This agreement link is invalid.", code: "NOT_FOUND" };
  if (agreement.status === AGREEMENT_STATUS.signed) {
    return {
      ok: false,
      error: "This agreement has already been signed.",
      code: "ALREADY_SIGNED",
      agreementId: agreement.id,
      documentHash: agreement.documentHash,
    };
  }
  if (input.signerName.trim().length < 3) {
    return { ok: false, error: "Enter the signer's full name.", code: "INVALID_SIGNATURE" };
  }
  if (
    input.signatureMethod === "drawn"
      ? input.signatureData.trim().length < 20
      : input.signatureData.trim().length < 3
  ) {
    return { ok: false, error: "Add a signature (draw or type your name).", code: "INVALID_SIGNATURE" };
  }

  const signedAt = new Date().toISOString();
  const plotIds = safeArray(agreement.plotIdsJson);
  const documentHash = agreementDocumentHash({
    id: agreement.id,
    agencyId: agreement.agencyId,
    landlordName: agreement.landlordName,
    landlordPhone: agreement.landlordPhone,
    landlordIdRef: agreement.landlordIdRef,
    plotIds,
    managementFeeRate: agreement.managementFeeRate,
    payoutDay: agreement.payoutDay,
    payoutRules: agreement.payoutRules,
    signerName: input.signerName,
    signerPhone: input.signerPhone,
    signatureMethod: input.signatureMethod,
    signedAt,
  });

  const ipHash = input.ip
    ? crypto.createHash("sha256").update(input.ip).digest("hex").slice(0, 32)
    : "";

  await db
    .update(landlordAgreements)
    .set({
      status: AGREEMENT_STATUS.signed,
      signerName: input.signerName.trim(),
      signerPhone: input.signerPhone.trim(),
      signatureData: input.signatureData.slice(0, 200_000),
      signatureMethod: input.signatureMethod,
      signedAt,
      documentHash,
      signedIpHash: ipHash,
      // The signing token stays valid as a READ-ONLY view link: the landlord
      // must be able to reopen and print the signed copy. Re-signing is blocked
      // by `status = signed` (ALREADY_SIGNED), which is the replay guard.
      updatedAt: new Date(),
    })
    .where(eq(landlordAgreements.id, agreement.id));

  await writeAuditLog({
    agencyId: agreement.agencyId,
    actorRole: "landlord",
    actorName: input.signerName.trim(),
    actorPortal: "landlord",
    actorScope: `landlord_agreement:${agreement.id}`,
    action: "landlord_agreement.signed",
    entityType: "landlord_agreement",
    entityId: agreement.id,
    summary: `${input.signerName.trim()} signed the management agreement (${agreementFee(agreement)}, settled ${agreementSettlement(agreement)})`,
    after: { documentHash, signedAt, signatureMethod: input.signatureMethod },
    metadata: { ipHash },
    ip: input.ip ?? "",
    userAgent: input.userAgent ?? "",
  });

  return { ok: true, agreementId: agreement.id, documentHash, signedAt };
}

export function agreementWhatsAppMessage(input: {
  landlordName: string;
  plotNames: string[];
  fee: string;
  settlement: string;
  signUrl: string;
}): string {
  return [
    "AMBUA NEST REALTY · LANDLORD MANAGEMENT AGREEMENT",
    `Dear ${input.landlordName},`,
    `We manage: ${input.plotNames.join(", ")}.`,
    `Management fee: ${input.fee}.`,
    `Settlement: ${input.settlement}.`,
    "Review and sign digitally here:",
    input.signUrl,
    "The signed copy carries an immutable hash and is downloadable as a stamped A4 PDF.",
  ].join("\n");
}

export function formatAgreementDate(iso: string): string {
  return iso ? formatEAT(iso) : "—";
}

function safeArray(json: string): string[] {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}
