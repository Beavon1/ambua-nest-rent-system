/**
 * Scoped, revocable receipt-verification links.
 *
 * A token resolves to exactly ONE payment. The verification page shows the
 * tenant name, unit, plot, amount, M-Pesa code, stage and verification code —
 * and nothing else. No other unit, tenant, balance or statement is reachable
 * through the token, so a tenant can prove a receipt without seeing the plot.
 */
import crypto from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies, payments, plots, receiptVerifications, tenants } from "@/db/schema";
import { formatKES, formatPeriodLabel } from "./format";
import { formatEAT } from "./time-eat";
import { stageDefinition, stageOf, type ApprovalStage } from "./receipt-stages";
import { writeAuditLog } from "./audit";

export interface IssueVerificationInput {
  agencyId: string;
  paymentId: string;
  issuedBy: string;
  expiresInDays?: number;
  ip?: string;
}

export interface IssueVerificationResult {
  ok: boolean;
  error?: string;
  token?: string;
  path?: string;
  expiresAt?: string;
}

export async function issueReceiptVerification(
  input: IssueVerificationInput
): Promise<IssueVerificationResult> {
  const [payment] = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.id, input.paymentId), eq(payments.agencyId, input.agencyId)))
    .limit(1);

  if (!payment) return { ok: false, error: "Payment not found in this agency." };

  const days = Math.min(Math.max(input.expiresInDays ?? 180, 1), 3650);
  const token = crypto.randomBytes(24).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();

  await db.insert(receiptVerifications).values({
    id: `rvt-${crypto.randomUUID().slice(0, 12)}`,
    agencyId: input.agencyId,
    paymentId: input.paymentId,
    tokenHash,
    scope: "receipt",
    issuedBy: input.issuedBy,
    expiresAt,
    revokedAt: "",
    viewCount: 0,
    lastViewedAt: "",
    createdAt: new Date(),
  });

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.issuedBy,
    actorPortal: "admin",
    actorScope: "",
    action: "receipt.verification_issued",
    entityType: "payment",
    entityId: input.paymentId,
    summary: `Issued a read-only receipt verification link (${days} days)`,
    after: { expiresAt },
    metadata: {},
    ip: input.ip ?? "",
    userAgent: "",
  });

  return { ok: true, token, path: `/verify/${token}`, expiresAt };
}

export interface VerifiedReceipt {
  agencyName: string;
  plotName: string;
  unitNumber: string;
  tenantName: string;
  amount: number;
  creditApplied: number;
  mpesaCode: string;
  paymentMethod: string;
  paymentDate: string;
  billingPeriod: string;
  billingPeriodLabel: string;
  stage: ApprovalStage;
  stageLabel: string;
  watermark: string;
  verificationCode: string;
  recordedAt: string;
  caretakerStampName: string;
  approvalTrail: { label: string; by: string; at: string }[];
}

export type ResolveVerificationResult =
  | { ok: true; receipt: VerifiedReceipt; views: number; expiresAt: string }
  | { ok: false; error: string; code: "NOT_FOUND" | "REVOKED" | "EXPIRED" };

/** Resolves a verification token to its single receipt (read-only). */
export async function resolveReceiptVerification(
  token: string
): Promise<ResolveVerificationResult> {
  if (!token || token.length < 10) {
    return { ok: false, error: "This verification link is not valid.", code: "NOT_FOUND" };
  }
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const [row] = await db
    .select()
    .from(receiptVerifications)
    .where(eq(receiptVerifications.tokenHash, tokenHash))
    .limit(1);

  if (!row) {
    return { ok: false, error: "This verification link is not valid.", code: "NOT_FOUND" };
  }
  if (row.revokedAt) {
    return { ok: false, error: "This verification link was revoked by the agency.", code: "REVOKED" };
  }
  if (row.expiresAt && row.expiresAt < new Date().toISOString()) {
    return { ok: false, error: "This verification link has expired.", code: "EXPIRED" };
  }

  const [joined] = await db
    .select({ payment: payments, tenant: tenants, plot: plots, agency: agencies })
    .from(payments)
    .leftJoin(tenants, eq(payments.tenantId, tenants.id))
    .leftJoin(plots, eq(payments.plotId, plots.id))
    .leftJoin(agencies, eq(payments.agencyId, agencies.id))
    .where(and(eq(payments.id, row.paymentId), eq(payments.agencyId, row.agencyId)))
    .limit(1);

  if (!joined) {
    return { ok: false, error: "The receipt behind this link no longer exists.", code: "NOT_FOUND" };
  }

  const stage = stageOf(joined.payment.approvalStage);
  const agencyName = (joined.agency?.name ?? "").trim();
  const definition = stageDefinition(stage, agencyName);
  const views = (row.viewCount ?? 0) + 1;

  await db
    .update(receiptVerifications)
    .set({ viewCount: views, lastViewedAt: new Date().toISOString() })
    .where(eq(receiptVerifications.id, row.id))
    .catch(() => undefined);

  return {
    ok: true,
    views,
    expiresAt: row.expiresAt,
    receipt: {
      agencyName: agencyName || "Property agency",
      plotName: joined.plot?.name || "Property",
      unitNumber: joined.tenant?.unitNumber || "",
      tenantName: joined.tenant?.fullName || "Tenant",
      amount: Number(joined.payment.amount) || 0,
      creditApplied: Number(joined.payment.creditApplied) || 0,
      mpesaCode: joined.payment.mpesaCode || "",
      paymentMethod: joined.payment.paymentMethod || "M-Pesa",
      paymentDate: joined.payment.paymentDate || "",
      billingPeriod: joined.payment.billingPeriod || "",
      billingPeriodLabel: joined.payment.billingPeriod
        ? formatPeriodLabel(joined.payment.billingPeriod)
        : "",
      stage,
      stageLabel: definition.label,
      watermark: definition.watermark,
      verificationCode: joined.payment.verificationCode || "",
      recordedAt: formatEAT(joined.payment.createdAt),
      caretakerStampName: joined.plot?.caretakerStampName || joined.plot?.caretakerName || "",
      approvalTrail: [
        { label: definition.shortLabel, by: joined.payment.stage1By, at: joined.payment.stage1At },
      ]
        .filter((entry) => entry.at)
        .map((entry) => ({ ...entry, at: formatEAT(entry.at) })),
    },
  };
}

/** `formatKES` is re-exported so verification pages share one formatter. */
export { formatKES };
