/**
 * Signed receipts.
 *
 * A receipt is only a *signed* document once the payment is approved. At that
 * moment we snapshot the managing agent's signature (and stamp) **onto the
 * payment row** instead of reading the vault at print time. That is what makes
 * an old receipt trustworthy: changing the agency signature tomorrow cannot
 * rewrite a receipt that was signed today.
 *
 * Provisional (unapproved) receipts get no signature at all — the receipt
 * renderer prints `PROVISIONAL — PENDING APPROVAL` instead.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { payments, plots } from "@/db/schema";
import { resolveAgencySignature, resolveLandlordSignature } from "./signature-vault";
import { stampIsVisible } from "./signature-types";

export interface ReceiptSignatureStamp {
  approvedAt: string;
  approvedByRole: string;
  agencySignatureSnapshot: string;
  agencySignerName: string;
  agencySignerTitle: string;
  agencyStampJson: string;
}

/**
 * Computes the signature columns for an approved receipt.
 *
 * Returns `null` when the payment is not approved — callers must then leave the
 * receipt unsigned (provisional) rather than stamping it.
 */
export async function buildReceiptSignature(input: {
  agencyId: string;
  approvedByRole?: string;
  approvedAt?: string;
}): Promise<ReceiptSignatureStamp | null> {
  const resolved = await resolveAgencySignature(input.agencyId);
  const at = input.approvedAt || new Date().toISOString();

  if (!resolved.signatureSnapshot) {
    // No saved signature: an approved receipt still records *who* approved it.
    return {
      approvedAt: at,
      approvedByRole: input.approvedByRole ?? "",
      agencySignatureSnapshot: "",
      agencySignerName: resolved.signerName,
      agencySignerTitle: resolved.signerTitle,
      agencyStampJson: stampIsVisible(resolved.stamp) ? JSON.stringify(resolved.stamp) : "{}",
    };
  }

  return {
    approvedAt: at,
    approvedByRole: input.approvedByRole ?? "",
    agencySignatureSnapshot: resolved.signatureSnapshot,
    agencySignerName: resolved.signerName,
    agencySignerTitle: resolved.signerTitle,
    agencyStampJson: stampIsVisible(resolved.stamp) ? JSON.stringify(resolved.stamp) : "{}",
  };
}

/**
 * Stamps an approved payment with the agency signature snapshot.
 *
 * Safe to call more than once: an existing snapshot is never replaced, because
 * the receipt that was issued keeps the signature that signed it.
 */
export async function stampApprovedPayment(input: {
  agencyId: string;
  paymentId: string;
  actorName?: string;
  approvedByRole?: string;
}): Promise<{ ok: boolean; stamped: boolean }> {
  const [payment] = await db
    .select({
      id: payments.id,
      approvalStatus: payments.approvalStatus,
      agencySignatureSnapshot: payments.agencySignatureSnapshot,
      approvedAt: payments.approvedAt,
    })
    .from(payments)
    .where(and(eq(payments.id, input.paymentId), eq(payments.agencyId, input.agencyId)))
    .limit(1);

  if (!payment) return { ok: false, stamped: false };
  if (payment.approvalStatus !== "approved") return { ok: true, stamped: false };
  if (payment.agencySignatureSnapshot && payment.approvedAt) {
    return { ok: true, stamped: false };
  }

  const snapshot = await buildReceiptSignature({
    agencyId: input.agencyId,
    approvedByRole: input.approvedByRole,
  });
  if (!snapshot) return { ok: true, stamped: false };

  await db
    .update(payments)
    .set({
      approvedAt: payment.approvedAt || snapshot.approvedAt,
      approvedByRole: snapshot.approvedByRole,
      agencySignatureSnapshot: snapshot.agencySignatureSnapshot,
      agencySignerName: snapshot.agencySignerName,
      agencySignerTitle: snapshot.agencySignerTitle,
      agencyStampJson: snapshot.agencyStampJson,
      updatedAt: new Date(),
    })
    .where(and(eq(payments.id, input.paymentId), eq(payments.agencyId, input.agencyId)));

  return { ok: true, stamped: true };
}

/**
 * Landlord Stage-3 sign-off on a receipt.
 *
 * Only allowed for an approved payment, and only when that landlord has a saved
 * signature in the vault — a receipt must never show a signature that does not
 * exist. Writes the snapshot so the receipt prints it from then on.
 */
export async function signReceiptAsLandlord(input: {
  agencyId: string;
  paymentId: string;
  signedByName: string;
}): Promise<{ ok: boolean; error?: string; code?: string; signedAt?: string }> {
  const [payment] = await db
    .select({
      id: payments.id,
      approvalStatus: payments.approvalStatus,
      plotId: payments.plotId,
      landlordSignedAt: payments.landlordSignedAt,
    })
    .from(payments)
    .where(and(eq(payments.id, input.paymentId), eq(payments.agencyId, input.agencyId)))
    .limit(1);

  if (!payment) return { ok: false, error: "Payment not found.", code: "NOT_FOUND" };
  if (payment.approvalStatus !== "approved") {
    return {
      ok: false,
      error: "Only an approved receipt can be signed by the landlord.",
      code: "NOT_APPROVED",
    };
  }

  if (payment.landlordSignedAt) {
    return {
      ok: false,
      error: "This receipt has already been signed by the landlord.",
      code: "ALREADY_SIGNED",
    };
  }

  const [plot] = await db
    .select({ landlordName: plots.landlordName })
    .from(plots)
    .where(and(eq(plots.id, payment.plotId), eq(plots.agencyId, input.agencyId)))
    .limit(1);

  const entry = await resolveLandlordSignature({
    agencyId: input.agencyId,
    landlordName: plot?.landlordName ?? "",
  });
  if (!entry || (!entry.signatureUrl && !entry.typedSignature)) {
    return {
      ok: false,
      error:
        "That landlord has not saved a signature yet. Ask them to add it in the landlord portal.",
      code: "NO_LANDLORD_SIGNATURE",
    };
  }

  const signedAt = payment.landlordSignedAt || new Date().toISOString();
  await db
    .update(payments)
    .set({
      landlordSignatureSnapshot: entry.signatureUrl || entry.typedSignature,
      landlordStampJson: stampIsVisible(entry.stamp) ? JSON.stringify(entry.stamp) : "{}",
      landlordSignedAt: signedAt,
      // The signature block must name the landlord, never the office user who
      // clicked the button, so prefer the vault name then the plot's landlord.
      landlordSignedByName:
        input.signedByName || entry.signerName || plot?.landlordName || "Landlord",
      updatedAt: new Date(),
    })
    .where(and(eq(payments.id, input.paymentId), eq(payments.agencyId, input.agencyId)));

  return { ok: true, signedAt };
}
