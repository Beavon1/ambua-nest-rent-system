/**
 * 3-stage stamped receipt lifecycle.
 *
 *   Stage 1  UNDER REVIEW              — caretaker stamp (only when the plot has
 *                                        has_caretaker = true)
 *   Stage 2  AGENCY REVIEWED           — Ambua Nest Realty stamp, awaiting the
 *                                        landlord's confirmation
 *   Stage 3  FINAL APPROVED            — final stamp + thank-you note
 *
 * Plus two non-linear states: `voided` (receipt cancelled) and the CREDIT
 * APPLIED watermark when part of a payment was carried forward as credit.
 *
 * Every stage transition is idempotent: the stage timestamp is only written
 * once, the verification code is stable for a given payment+stage, and the
 * WhatsApp update is dispatched through `dispatchWhatsApp()` with a
 * `payment:<id>:stage<n>` idempotency key — so a retried request (or two admins
 * clicking at once) can never double-send or double-stamp.
 */
import crypto from "crypto";
import { stampApprovedPayment } from "./receipt-signing";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { agencies, payments, plots, receiptStageEvents, tenants } from "@/db/schema";
import { formatKES, formatPeriodLabel } from "./format";
import { eatDateISO, formatEAT } from "./time-eat";
import { dispatchWhatsApp } from "./whatsapp-dispatch";
import { writeAuditLog } from "./audit";

export type ApprovalStage =
  | "under_review"
  | "agency_reviewed"
  | "final_approved"
  | "voided";

export const STAGE_ORDER: ApprovalStage[] = [
  "under_review",
  "agency_reviewed",
  "final_approved",
];

export interface StageDefinition {
  stage: ApprovalStage;
  /** 1-based index for display; voided is 0. */
  index: number;
  label: string;
  shortLabel: string;
  /** Big diagonal watermark on the A4 receipt. */
  watermark: string;
  /** Stamp ring text. */
  stamp: string;
  /** Tailwind classes for badges in the portals. */
  className: string;
  /** Who may move a payment INTO this stage. */
  allowedRoles: ("caretaker" | "admin" | "landlord")[];
}

export const STAGES: Record<ApprovalStage, StageDefinition> = {
  under_review: {
    stage: "under_review",
    index: 1,
    label: "Under Review — Caretaker Stamped",
    shortLabel: "Under Review",
    watermark: "UNDER REVIEW",
    stamp: "CARETAKER STAMP · UNDER REVIEW",
    className: "bg-amber-50 text-amber-900 ring-amber-300",
    allowedRoles: ["caretaker", "admin"],
  },
  agency_reviewed: {
    stage: "agency_reviewed",
    index: 2,
    label: "Agency Reviewed — Awaiting Landlord Confirmation",
    shortLabel: "Agency Reviewed",
    watermark: "AGENCY REVIEWED",
    stamp: "AMBUA NEST REALTY · AGENCY REVIEWED",
    className: "bg-sky-50 text-sky-900 ring-sky-300",
    allowedRoles: ["admin"],
  },
  final_approved: {
    stage: "final_approved",
    index: 3,
    label: "Final Approved — Ambua Nest Realty",
    shortLabel: "Final Approved",
    watermark: "FINAL APPROVED",
    stamp: "AMBUA NEST REALTY · FINAL STAMP",
    className: "bg-emerald-50 text-emerald-900 ring-emerald-300",
    allowedRoles: ["landlord", "admin"],
  },
  voided: {
    stage: "voided",
    index: 0,
    label: "Voided",
    shortLabel: "Voided",
    watermark: "VOIDED",
    stamp: "VOID · AMBUA NEST REALTY",
    className: "bg-rose-50 text-rose-900 ring-rose-300",
    allowedRoles: ["admin"],
  },
};

export function stageOf(value: string | null | undefined): ApprovalStage {
  return value === "under_review" ||
    value === "agency_reviewed" ||
    value === "final_approved" ||
    value === "voided"
    ? value
    : "final_approved";
}

/**
 * White-label stage copy.
 *
 * The stage stamps are printed on a partner agency's receipt, so the agency's
 * own name is substituted for the platform's. Ambua Nest Realty's record simply
 * passes its own name and comes out unchanged.
 */
export function stageDefinition(
  value: string | null | undefined,
  agencyName?: string | null
): StageDefinition {
  const definition = STAGES[stageOf(value)];
  const name = (agencyName ?? "").trim();
  if (!name) return definition;
  const upper = name.toUpperCase();
  return {
    ...definition,
    label: definition.label.replaceAll("Ambua Nest Realty", name),
    stamp: definition.stamp.replaceAll("AMBUA NEST REALTY", upper),
  };
}

/**
 * Stable, human-quotable verification code.
 *
 * `ANR-<stage><checksum6>` — deterministic from the payment id, amount and
 * stage, so the same receipt always shows the same code (and a forged code is
 * detectable by recomputing it).
 */
export function buildVerificationCode(input: {
  paymentId: string;
  amount: number;
  stage: ApprovalStage;
}): string {
  const digest = crypto
    .createHash("sha256")
    .update(`${input.paymentId}|${input.amount.toFixed(2)}|${input.stage}`)
    .digest("hex")
    .toUpperCase();
  return `ANR-${STAGES[input.stage].index}${digest.slice(0, 6)}`;
}

export interface StageReceiptContext {
  paymentId: string;
  agencyName: string;
  plotName: string;
  unitNumber: string;
  tenantName: string;
  tenantPhone: string;
  amount: number;
  creditApplied: number;
  mpesaCode: string;
  paymentDate: string;
  billingPeriod: string;
  caretakerName: string;
  verificationCode: string;
  stage: ApprovalStage;
}

/** Context needed to render/send a stage receipt, loaded in one query. */
export async function loadStageContext(
  paymentId: string,
  agencyId: string
): Promise<StageReceiptContext | null> {
  const [row] = await db
    .select({
      payment: payments,
      tenant: tenants,
      plot: plots,
      agency: agencies,
    })
    .from(payments)
    .leftJoin(tenants, eq(payments.tenantId, tenants.id))
    .leftJoin(plots, eq(payments.plotId, plots.id))
    .leftJoin(agencies, eq(payments.agencyId, agencies.id))
    .where(and(eq(payments.id, paymentId), eq(payments.agencyId, agencyId)))
    .limit(1);

  if (!row) return null;
  const stage = stageOf(row.payment.approvalStage);
  return {
    paymentId: row.payment.id,
    agencyName: row.agency?.name || "",
    plotName: row.plot?.name || "Property",
    unitNumber: row.tenant?.unitNumber || "",
    tenantName: row.tenant?.fullName || "Tenant",
    tenantPhone: row.tenant?.phone || "",
    amount: Number(row.payment.amount) || 0,
    creditApplied: Number(row.payment.creditApplied) || 0,
    mpesaCode: row.payment.mpesaCode || "",
    paymentDate: row.payment.paymentDate || "",
    billingPeriod: row.payment.billingPeriod || "",
    caretakerName: row.plot?.caretakerName || "",
    verificationCode:
      row.payment.verificationCode ||
      buildVerificationCode({
        paymentId: row.payment.id,
        amount: Number(row.payment.amount) || 0,
        stage,
      }),
    stage,
  };
}

/** WhatsApp body for a stage transition. */
export function buildStageWhatsAppBody(
  context: StageReceiptContext,
  stage: ApprovalStage
): string {
  const header = `${context.agencyName.toUpperCase()} · RENT RECEIPT`;
  const money = formatKES(context.amount);
  const period = context.billingPeriod
    ? formatPeriodLabel(context.billingPeriod)
    : "current period";
  const base = [
    header,
    `Plot: ${context.plotName}`,
    `Unit: ${context.unitNumber} · ${context.tenantName}`,
    `Amount: ${money}`,
    context.mpesaCode ? `M-Pesa: ${context.mpesaCode}` : "",
    `Period: ${period}`,
    `Verification: ${context.verificationCode}`,
  ]
    .filter(Boolean)
    .join("\n");

  if (stage === "under_review") {
    return [
      base,
      "",
      "STAGE 1 — UNDER REVIEW (caretaker stamped).",
      `Caretaker ${context.caretakerName || "on site"} has logged this M-Pesa code. The agency is verifying it.`,
      "Please keep this message — it is not yet the final receipt.",
    ].join("\n");
  }
  if (stage === "agency_reviewed") {
    return [
      base,
      "",
      `STAGE 2 — AGENCY REVIEWED (${context.agencyName || "agency"} stamped).`,
      "The agency has verified the payment and it is now awaiting landlord confirmation.",
      "Your final receipt follows after confirmation.",
    ].join("\n");
  }
  return [
    base,
    "",
    "STAGE 3 — FINAL APPROVED (final stamp).",
    context.creditApplied > 0
      ? `Credit applied: ${formatKES(context.creditApplied)} (carried to your next bill).`
      : "",
    "Thank you for your patience while we confirmed this payment. We sincerely appreciate you waiting until final confirmation — this is your official rent receipt.",
    `Issued ${formatEAT(new Date())}${context.agencyName ? ` · ${context.agencyName}` : ""} · Powered by Ambua Nest Realty`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** A void always covers the whole transaction, so split lines go together. */
async function voidSplitSiblings(
  payment: { id: string; splitGroupId: string },
  agencyId: string,
  reason: string,
  actorName: string,
  now: Date
): Promise<void> {
  if (!payment.splitGroupId) return;
  await db
    .update(payments)
    .set({
      approvalStage: "voided",
      voidedAt: now.toISOString(),
      voidReason: reason.slice(0, 400),
      voidedByName: actorName.slice(0, 160),
      updatedAt: now,
    })
    .where(
      and(
        eq(payments.agencyId, agencyId),
        eq(payments.splitGroupId, payment.splitGroupId),
        ne(payments.approvalStage, "voided")
      )
    );
}

export interface AdvanceStageInput {
  paymentId: string;
  agencyId: string;
  toStage: ApprovalStage;
  /** Caretaker submission id — part of the idempotency key, when known. */
  submissionId?: string;
  actorRole: "caretaker" | "admin" | "landlord";
  actorName: string;
  actorScope?: string;
  note?: string;
  /** Send the stage WhatsApp receipt (default true). */
  notify?: boolean;
  ip?: string;
  userAgent?: string;
}

export interface AdvanceStageResult {
  ok: boolean;
  error?: string;
  code?: "NOT_FOUND" | "FORBIDDEN" | "ALREADY_AT_STAGE" | "STAGE_SKIPPED";
  stage?: ApprovalStage;
  previousStage?: ApprovalStage;
  verificationCode?: string;
  whatsappOutcome?: string;
  /** True when Stage 1 was skipped because the plot has no caretaker. */
  caretakerStageSkipped?: boolean;
  /** True when this exact (submission, stage) pair was already processed. */
  duplicate?: boolean;
}

/**
 * Moves a payment to `toStage`, stamps it, and (optionally) sends the WhatsApp
 * update. Idempotent: re-requesting the current stage returns ALREADY_AT_STAGE
 * without writing or messaging again.
 */
export async function advancePaymentStage(
  input: AdvanceStageInput
): Promise<AdvanceStageResult> {
  const [payment] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.id, input.paymentId), eq(payments.agencyId, input.agencyId)))
    .limit(1);

  if (!payment) return { ok: false, error: "Payment not found.", code: "NOT_FOUND" };

  const previousStage = stageOf(payment.approvalStage);
  if (previousStage === input.toStage) {
    return {
      ok: false,
      error: `This receipt is already ${STAGES[input.toStage].shortLabel}.`,
      code: "ALREADY_AT_STAGE",
      stage: previousStage,
    };
  }

  if (previousStage === "voided") {
    return {
      ok: false,
      error: "This payment was voided and can no longer be approved.",
      code: "FORBIDDEN",
      stage: previousStage,
    };
  }

  if (!STAGES[input.toStage].allowedRoles.includes(input.actorRole)) {
    return {
      ok: false,
      error: `A ${input.actorRole} cannot move a receipt to ${STAGES[input.toStage].shortLabel}.`,
      code: "FORBIDDEN",
      stage: previousStage,
    };
  }

  // Stage 1 is only meaningful on plots that actually have a caretaker.
  const [plot] = await db
    .select({ hasCaretaker: plots.hasCaretaker, caretakerName: plots.caretakerName })
    .from(plots)
    .where(eq(plots.id, payment.plotId))
    .limit(1);

  if (input.toStage === "under_review" && plot && !plot.hasCaretaker) {
    return {
      ok: false,
      error: "This property has no caretaker — start at the agency stage instead.",
      code: "STAGE_SKIPPED",
      stage: previousStage,
      caretakerStageSkipped: true,
    };
  }

  const now = new Date();
  const verificationCode = buildVerificationCode({
    paymentId: payment.id,
    amount: Number(payment.amount) || 0,
    stage: input.toStage,
  });

  /**
   * Dedupe on `(submission_id, stage)`: a caretaker retry or a double approver
   * click re-enters here with the same pair and is answered without stamping a
   * second receipt or sending a second WhatsApp message.
   */
  const submissionId = (input.submissionId ?? payment.submissionId ?? "").slice(0, 80);
  const stageEvent = await recordStageEvent({
    agencyId: input.agencyId,
    paymentId: payment.id,
    submissionId,
    stage: input.toStage,
    previousStage,
    actorRole: input.actorRole,
    actorName: input.actorName,
    note: input.note ?? "",
    verificationCode,
  });
  if (!stageEvent.recorded) {
    return {
      ok: true,
      stage: input.toStage,
      previousStage,
      verificationCode,
      whatsappOutcome: "already_sent",
      duplicate: true,
    };
  }

  const patch: Record<string, unknown> = {
    approvalStage: input.toStage,
    verificationCode,
    updatedAt: now,
  };
  if (submissionId && !payment.submissionId) patch.submissionId = submissionId;
  if (input.toStage === "under_review") {
    if (!payment.stage1At) {
      patch.stage1At = now.toISOString();
      patch.stage1By = input.actorName;
    }
  }
  if (input.toStage === "agency_reviewed") {
    if (!payment.stage2At) {
      patch.stage2At = now.toISOString();
      patch.stage2By = input.actorName;
    }
  }
  if (input.toStage === "final_approved") {
    if (!payment.stage3At) {
      patch.stage3At = now.toISOString();
      patch.stage3By = input.actorName;
    }
    /**
     * Final approval IS approval: keep the approval state in step with the
     * receipt stage so the printed slip stops saying "PROVISIONAL" and the
     * managing agent's signature can be stamped onto it. A rejected or voided
     * payment is never flipped back to approved.
     */
    if (payment.approvalStatus !== "approved" && payment.approvalStatus !== "rejected") {
      patch.approvalStatus = "approved";
    }
  }
  if (input.toStage === "voided") {
    patch.voidedAt = now.toISOString();
    patch.voidReason = (input.note ?? "").slice(0, 400);
    patch.voidedByName = input.actorName.slice(0, 160);
  }

  await db
    .update(payments)
    .set(patch)
    .where(and(eq(payments.id, payment.id), eq(payments.agencyId, input.agencyId)));
  if (input.toStage === "voided") {
    await voidSplitSiblings(payment, input.agencyId, input.note ?? "", input.actorName, now);
  }

  // Stage 3 turns a provisional slip into a signed receipt: snapshot the
  // managing agent's signature (and stamp) onto the payment now, so the printed
  // receipt keeps the signature that actually approved it.
  if (input.toStage === "final_approved") {
    await stampApprovedPayment({
      agencyId: input.agencyId,
      paymentId: payment.id,
      approvedByRole: input.actorRole,
    }).catch(() => null);
  }

  const context = await loadStageContext(payment.id, input.agencyId);
  let whatsappOutcome = "not_requested";

  if (context && input.notify !== false && input.toStage !== "voided") {
    const body = buildStageWhatsAppBody(context, input.toStage);
    const dispatch = await dispatchWhatsApp({
      agencyId: input.agencyId,
      to: context.tenantPhone,
      body,
      // Receipts are urgent: they ignore quiet hours.
      urgent: true,
      idempotencyKey: `payment:${payment.id}:stage${STAGES[input.toStage].index}`,
      relatedType: "payment",
      templateName: "rent_receipt_stage",
      templateParameters: [
        context.tenantName,
        context.plotName,
        context.unitNumber,
        formatKES(context.amount),
        STAGES[input.toStage].shortLabel,
      ],
    });
    whatsappOutcome = dispatch.outcome;
  }

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole,
    actorName: input.actorName,
    actorPortal: input.actorRole,
    actorScope: input.actorScope ?? "",
    action: `payment.stage_${input.toStage}`,
    entityType: "payment",
    entityId: payment.id,
    summary: `${formatKES(Number(payment.amount) || 0)} receipt for ${context?.unitNumber ?? "unit"} moved ${previousStage} → ${input.toStage}`,
    before: { stage: previousStage, verificationCode: payment.verificationCode },
    after: { stage: input.toStage, verificationCode, whatsappOutcome },
    metadata: { note: input.note ?? "", actedAt: eatDateISO(now) },
    ip: input.ip ?? "",
    userAgent: input.userAgent ?? "",
  });

  await db
    .update(receiptStageEvents)
    .set({ noticeStatus: whatsappOutcome })
    .where(
      and(
        eq(receiptStageEvents.id, stageEvent.id),
        eq(receiptStageEvents.agencyId, input.agencyId)
      )
    )
    .catch(() => undefined);

  return {
    ok: true,
    stage: input.toStage,
    previousStage,
    verificationCode,
    whatsappOutcome,
  };
}

/**
 * Writes one stage transition to `receipt_stage_events`.
 *
 * The unique key `(agency_id, payment_id, stage, submission_id)` is the whole
 * idempotency story for automated receipts: a caretaker re-submitting the same
 * slip (`submission_id`) or a double approver click finds the row already there
 * and cannot emit a second receipt, a second WhatsApp message or a second
 * rejection notice.
 */
export async function recordStageEvent(input: {
  agencyId: string;
  paymentId: string;
  /** Caretaker submission that produced the receipt ('' for direct entries). */
  submissionId?: string;
  stage: string;
  previousStage?: string;
  actorRole: string;
  actorName: string;
  note?: string;
  verificationCode?: string;
  noticeStatus?: string;
}): Promise<{ recorded: boolean; id: string }> {
  const id = `rse-${crypto.randomUUID().slice(0, 12)}`;
  const inserted = await db
    .insert(receiptStageEvents)
    .values({
      id,
      agencyId: input.agencyId,
      paymentId: input.paymentId,
      submissionId: (input.submissionId ?? "").slice(0, 80),
      stage: input.stage.slice(0, 40),
      previousStage: (input.previousStage ?? "").slice(0, 40),
      actorRole: input.actorRole.slice(0, 40),
      actorName: input.actorName.slice(0, 160),
      note: (input.note ?? "").slice(0, 400),
      verificationCode: (input.verificationCode ?? "").slice(0, 80),
      noticeStatus: (input.noticeStatus ?? "not_requested").slice(0, 40),
      createdAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: receiptStageEvents.id });

  if (inserted.length) return { recorded: true, id: inserted[0].id };

  const [existing] = await db
    .select({ id: receiptStageEvents.id })
    .from(receiptStageEvents)
    .where(
      and(
        eq(receiptStageEvents.agencyId, input.agencyId),
        eq(receiptStageEvents.paymentId, input.paymentId),
        eq(receiptStageEvents.stage, input.stage),
        eq(receiptStageEvents.submissionId, (input.submissionId ?? "").slice(0, 80))
      )
    )
    .limit(1);
  return { recorded: false, id: existing?.id ?? "" };
}

/**
 * Rejects a caretaker submission: the receipt drops back to `under_review` (or
 * is voided), the reason is stored, and the caretaker gets a rejection notice
 * exactly once. The `rejected` stage event is the dedupe key.
 */
export async function rejectPaymentSubmission(input: {
  agencyId: string;
  paymentId: string;
  submissionId?: string;
  reason: string;
  actorRole: "caretaker" | "admin" | "landlord";
  actorName: string;
  /** `voided` removes the money; `under_review` sends it back for correction. */
  outcome?: "voided" | "under_review";
  notify?: boolean;
}): Promise<{ ok: boolean; error?: string; duplicate?: boolean; outcome?: string }> {
  const [payment] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.id, input.paymentId), eq(payments.agencyId, input.agencyId)))
    .limit(1);
  if (!payment) return { ok: false, error: "Payment not found." };

  const reason = (input.reason ?? "").trim();
  if (reason.length < 3) {
    return { ok: false, error: "A rejection reason is required." };
  }

  const submissionId = (input.submissionId ?? payment.submissionId ?? "").slice(0, 80);
  const recorded = await recordStageEvent({
    agencyId: input.agencyId,
    paymentId: payment.id,
    submissionId,
    stage: "rejected",
    previousStage: stageOf(payment.approvalStage),
    actorRole: input.actorRole,
    actorName: input.actorName,
    note: reason,
  });
  if (!recorded.recorded) {
    return { ok: true, duplicate: true, outcome: "already_notified" };
  }

  const outcome = input.outcome ?? "voided";
  const now = new Date();
  await db
    .update(payments)
    .set({
      approvalStage: outcome,
      voidedAt: outcome === "voided" ? now.toISOString() : payment.voidedAt,
      voidReason: reason.slice(0, 400),
      ...(outcome === "voided" ? { voidedByName: input.actorName.slice(0, 160) } : {}),
      updatedAt: now,
    })
    .where(and(eq(payments.id, payment.id), eq(payments.agencyId, input.agencyId)));
  if (outcome === "voided") {
    await voidSplitSiblings(payment, input.agencyId, reason, input.actorName, now);
  }

  const context = await loadStageContext(payment.id, input.agencyId);
  let noticeStatus = "not_requested";

  if (context && input.notify !== false) {
    const body = [
      `*Receipt not approved*`,
      `${context.agencyName} · ${context.plotName} unit ${context.unitNumber}`,
      `Amount: ${formatKES(context.amount)}`,
      `Reason: ${reason}`,
      outcome === "voided"
        ? "This payment has been removed from the ledger. Please share the M-Pesa message again if it was a genuine payment."
        : "Please correct the details and submit again.",
      `Powered by Ambua Nest Realty`,
    ].join("\n");

    const dispatch = await dispatchWhatsApp({
      agencyId: input.agencyId,
      to: context.tenantPhone,
      body,
      urgent: true,
      idempotencyKey: `payment:${payment.id}:rejected:${submissionId}`,
      relatedType: "payment",
    }).catch(() => null);
    noticeStatus = dispatch?.outcome ?? "failed";
  }

  await db
    .update(receiptStageEvents)
    .set({ noticeStatus })
    .where(
      and(
        eq(receiptStageEvents.id, recorded.id),
        eq(receiptStageEvents.agencyId, input.agencyId)
      )
    )
    .catch(() => undefined);

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole,
    actorName: input.actorName,
    action: "payment.rejected",
    entityType: "payment",
    entityId: payment.id,
    summary: `Receipt ${formatKES(Number(payment.amount) || 0)} rejected (${outcome}): ${reason}`,
    metadata: { submissionId, noticeStatus },
  });

  return { ok: true, outcome };
}

/**
 * Watermark flags rendered on the A4 receipt: stage watermark, CREDIT APPLIED
 * when a credit was carried forward, and VOIDED.
 */
export function receiptWatermarks(input: {
  stage: string | null | undefined;
  creditApplied: number;
}): string[] {
  const marks: string[] = [];
  const stage = stageOf(input.stage);
  marks.push(STAGES[stage].watermark);
  if (input.creditApplied > 0) marks.push("CREDIT APPLIED");
  if (stage === "voided") marks.push("VOIDED");
  return marks;
}

/** Summary strings for the approval trail printed on the receipt. */
export function approvalTrail(payment: {
  stage1At: string;
  stage1By: string;
  stage2At: string;
  stage2By: string;
  stage3At: string;
  stage3By: string;
}): { label: string; by: string; at: string }[] {
  return [
    { label: STAGES.under_review.shortLabel, by: payment.stage1By, at: payment.stage1At },
    { label: STAGES.agency_reviewed.shortLabel, by: payment.stage2By, at: payment.stage2At },
    { label: STAGES.final_approved.shortLabel, by: payment.stage3By, at: payment.stage3At },
  ]
    .filter((entry) => entry.at)
    .map((entry) => ({
      label: entry.label,
      by: entry.by || "—",
      at: formatEAT(entry.at),
    }));
}
