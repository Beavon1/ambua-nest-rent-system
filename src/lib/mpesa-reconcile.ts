/**
 * M-Pesa reconciliation.
 *
 * Every confirmation — a Daraja callback or a pasted SMS — lands exactly once in
 * `mpesa_ingestion_events`. Two independent guards stop double-crediting:
 *
 *   1. `mpesa_receipt_number` is unique per workspace (partial unique index).
 *   2. `fallback_hash` (deterministic over the normalized message content) is
 *      unique per workspace, so a re-paste with no receipt number is caught.
 *
 * A confirmation is only auto-posted to the ledger when the match is
 * unambiguous AND the sender phone is consistent with the tenant on file.
 * Everything else — no match, several matches, a unit with no phone number, a
 * phone mismatch, a non-positive amount — goes to the `Needs Review` queue with
 * human-readable reasons instead of being marked Paid.
 */
import crypto from "crypto";
import { db } from "@/db";
import {
  agencies,
  mpesaIngestionEvents,
  payments,
  plots,
  systemNotifications,
  tenants,
  type MpesaIngestionEventRow,
  type PaymentRow,
  type PlotRow,
  type TenantRow,
} from "@/db/schema";
import { and, asc, eq, ne } from "drizzle-orm";
import { getCurrentPeriod, normalizeMpesaCode } from "./format";
import { hashRawMessage, parseMpesaMessage } from "./mpesa";
import { normalizeKenyanPhone, phoneVariants, samePhone } from "./phone";
import { writeAuditLog } from "./audit";
import { aliasTenantIds, recordAliasUse } from "./payer-aliases";
import { dispatchWhatsAppReceipt } from "./whatsapp-receipt";
import type { ActorContext } from "./rbac";

export type MpesaIngestionSource = "callback" | "paste" | "manual";
export type MpesaIngestionStatus =
  | "matched"
  | "needs_review"
  | "pending_verification"
  | "duplicate"
  | "rejected"
  /** Money to send back; it stays in suspense and never reaches the ledger. */
  | "refund_flagged";
export type MpesaMatchStrategy =
  | "receipt"
  | "account_reference"
  | "phone"
  | "payer_alias"
  | "manual"
  | "none";

export interface MpesaCandidate {
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  plotId: string;
  plotName: string;
  phone: string;
}

export interface MpesaMatchResult {
  /** `matched` = safe to auto-post; `needs_review` = a human must decide. */
  status: "matched" | "needs_review";
  strategy: MpesaMatchStrategy;
  /** 0-100. ≥90 auto-post threshold is enforced in `ingestMpesaConfirmation`. */
  confidence: number;
  reasons: string[];
  tenant: TenantRow | null;
  plot: PlotRow | null;
  candidates: MpesaCandidate[];
}

function normalizeRef(value: string | null | undefined): string {
  return (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function needsReview(
  reasons: string[],
  strategy: MpesaMatchStrategy,
  candidates: MpesaCandidate[] = []
): MpesaMatchResult {
  return {
    status: "needs_review",
    strategy,
    confidence: 0,
    reasons,
    tenant: null,
    plot: null,
    candidates,
  };
}

/** Data the matcher needs — kept as plain records so it is unit-testable. */
export interface MatchTenant {
  id: string;
  plotId: string;
  unitNumber: string;
  fullName: string;
  phone: string;
  status: string;
}

export interface MatchPlot {
  id: string;
  name: string;
  code: string;
}

export interface MatchInput {
  accountReference?: string;
  senderPhone?: string;
  amount?: number;
  forcedTenantId?: string;
  /** Tenancies an admin verified this sender pays for. */
  aliasTenantIds?: string[];
  plots: MatchPlot[];
  tenants: MatchTenant[];
}

/**
 * Pure decision matrix for "which tenancy does this confirmation belong to?".
 *
 * Deliberately conservative: money is only auto-posted when the account/unit
 * reference resolves to exactly one active tenancy AND the sender phone matches
 * that tenant's number on file, or when an admin has already verified that this
 * sender pays for the unit. Every other outcome returns `needs_review` with a
 * human-readable reason.
 */
export function decideMpesaMatch(input: MatchInput): MpesaMatchResult {
  const amount = Number(input.amount ?? 0);
  const senderPhone = (input.senderPhone ?? "").trim();
  const reference = (input.accountReference ?? "").trim();
  const plots = input.plots ?? [];
  const allTenants = input.tenants ?? [];

  const plotById = new Map(plots.map((plot) => [plot.id, plot]));
  const activeTenants = allTenants.filter((t) => t.status !== "vacated");

  const toCandidateByTenant = (tenant: MatchTenant): MpesaCandidate => ({
    tenantId: tenant.id,
    tenantName: tenant.fullName,
    unitNumber: tenant.unitNumber,
    plotId: tenant.plotId,
    plotName: plotById.get(tenant.plotId)?.name ?? "",
    phone: tenant.phone,
  });

  // ---- 1. Explicit selection (paste flow already knows the tenant) -------
  if (input.forcedTenantId) {
    const tenant = allTenants.find((t) => t.id === input.forcedTenantId);
    if (!tenant) {
      return needsReview(["Selected tenant not found in this workspace."], "none");
    }
    const plot = plotById.get(tenant.plotId);
    if (!plot) return needsReview(["Tenant has no plot recorded."], "none");
    if (tenant.status === "vacated") {
      return needsReview(
        [`${tenant.fullName} has already vacated ${plot.name}. Confirm the payment manually.`],
        "manual",
        [toCandidateByTenant(tenant)]
      );
    }
    return {
      status: "matched",
      strategy: "manual",
      confidence: 100,
      reasons: [],
      tenant: tenant as unknown as TenantRow,
      plot: plot as unknown as PlotRow,
      candidates: [toCandidateByTenant(tenant)],
    };
  }

  if (amount <= 0) {
    return needsReview(
      ["No positive amount could be read from the confirmation."],
      "none"
    );
  }

  // ---- 2. Account / unit reference ---------------------------------------
  const ref = normalizeRef(reference);
  let refCandidates: MatchTenant[] = [];
  let ambiguous = false;
  let ambiguousLabel = "";

  if (ref) {
    const exactUnit = activeTenants.filter((t) => normalizeRef(t.unitNumber) === ref);
    if (exactUnit.length === 1) {
      refCandidates = exactUnit;
    } else if (exactUnit.length > 1) {
      ambiguous = true;
      ambiguousLabel = `Unit "${reference}" exists in ${exactUnit.length} plots`;
      refCandidates = exactUnit;
    } else {
      // Plot code or plot name used as the account reference.
      const matchingPlots = plots.filter((plot) => {
        const code = normalizeRef(plot.code);
        const name = normalizeRef(plot.name);
        return (code && code === ref) || (name && name === ref);
      });
      if (matchingPlots.length >= 1) {
        const plotIds = new Set(matchingPlots.map((plot) => plot.id));
        refCandidates = activeTenants.filter((t) => plotIds.has(t.plotId));
        if (matchingPlots.length > 1 || refCandidates.length > 1) {
          ambiguous = true;
          ambiguousLabel = `Reference "${reference}" matches ${refCandidates.length} units`;
        }
      } else {
        // "BENOM01" style: plot code prefix + unit number.
        for (const plot of plots) {
          const code = normalizeRef(plot.code);
          if (!code || !ref.startsWith(code)) continue;
          const remainder = ref.slice(code.length);
          const unitMatch = activeTenants.filter(
            (t) => t.plotId === plot.id && normalizeRef(t.unitNumber) === remainder
          );
          if (unitMatch.length >= 1) {
            refCandidates = unitMatch;
            break;
          }
        }
        if (refCandidates.length === 0 && ref.length >= 2) {
          // Last resort: the reference contains exactly one unit number.
          const contains = activeTenants.filter((t) => {
            const unit = normalizeRef(t.unitNumber);
            return unit.length >= 2 && ref.includes(unit);
          });
          if (contains.length >= 1) {
            refCandidates = contains;
            if (contains.length > 1) {
              ambiguous = true;
              ambiguousLabel = `Reference "${reference}" matches ${contains.length} units`;
            }
          }
        }
      }
    }
  }

  // ---- 3. Sender phone ----------------------------------------------------
  const senderVariants = new Set(
    phoneVariants(senderPhone).map((variant) => variant.replace(/[^\d]/g, ""))
  );
  const phoneCandidates = senderPhone
    ? activeTenants.filter((t) => {
        if (!t.phone) return false;
        return phoneVariants(t.phone).some((variant) =>
          senderVariants.has(variant.replace(/[^\d]/g, ""))
        );
      })
    : [];

  const candidateSummary: MpesaCandidate[] = [];
  const pushCandidate = (tenant: MatchTenant) => {
    if (candidateSummary.some((c) => c.tenantId === tenant.id)) return;
    candidateSummary.push(toCandidateByTenant(tenant));
  };
  refCandidates.slice(0, 6).forEach(pushCandidate);
  phoneCandidates.slice(0, 6).forEach(pushCandidate);

  // ---- 4. Verified payer --------------------------------------------------
  const aliasIds = new Set(input.aliasTenantIds ?? []);
  const aliasTenants = activeTenants.filter(
    (t) => aliasIds.has(t.id) && t.status !== "vacant"
  );
  if (aliasTenants.length > 0) {
    // A reference that names units narrows the alias; one that names only other
    // units contradicts it. Without one, the sender's own tenancy competes.
    const agreed = refCandidates.length
      ? aliasTenants.filter((t) => refCandidates.some((c) => c.id === t.id))
      : aliasTenants;
    const ownElsewhere =
      refCandidates.length === 0 && phoneCandidates.some((t) => !aliasIds.has(t.id));
    const tenant = agreed[0];
    const plot = tenant ? plotById.get(tenant.plotId) : undefined;
    if (agreed.length === 1 && plot && !ownElsewhere) {
      return {
        status: "matched",
        strategy: "payer_alias",
        confidence: 95,
        reasons: [],
        tenant: tenant as unknown as TenantRow,
        plot: plot as unknown as PlotRow,
        candidates: [toCandidateByTenant(tenant)],
      };
    }
    aliasTenants.slice(0, 6).forEach(pushCandidate);
    return needsReview(
      [
        agreed.length === 0
          ? `This payer is remembered for ${aliasTenants
              .map((t) => `Unit ${t.unitNumber}`)
              .join(", ")}, but the reference "${reference}" points to another unit.`
          : "This payer pays for more than one unit. Choose the unit, or split the payment.",
      ],
      "payer_alias",
      candidateSummary
    );
  }

  // ---- 5. Decision --------------------------------------------------------
  if (!ref && !senderPhone) {
    return needsReview(
      [
        "No account reference and no sender phone in the confirmation — cannot tell which unit paid.",
      ],
      "none",
      candidateSummary
    );
  }

  if (ambiguous) {
    return needsReview(
      [`Ambiguous account reference: ${ambiguousLabel}. Confirm the unit before posting.`],
      "account_reference",
      candidateSummary
    );
  }

  if (refCandidates.length === 1) {
    const tenant = refCandidates[0];
    const plot = plotById.get(tenant.plotId);
    if (!plot) {
      return needsReview(
        ["Matched tenancy has no plot."],
        "account_reference",
        candidateSummary
      );
    }

    if (!tenant.phone) {
      return needsReview(
        [
          `Unit ${tenant.unitNumber} (${plot.name}) has no phone number on file, so the payer cannot be verified.`,
        ],
        "account_reference",
        candidateSummary
      );
    }

    if (!senderPhone) {
      return needsReview(
        [
          `Matched ${tenant.fullName} (${plot.name} Unit ${tenant.unitNumber}) by account reference, but the confirmation has no sender phone to verify it.`,
        ],
        "account_reference",
        candidateSummary
      );
    }

    if (!samePhone(senderPhone, tenant.phone)) {
      return needsReview(
        [
          `Unit ${tenant.unitNumber} (${plot.name}) matched, but the sender ${senderPhone} is not the tenant's number on file (${tenant.phone}).`,
        ],
        "account_reference",
        candidateSummary
      );
    }

    return {
      status: "matched",
      strategy: "account_reference",
      confidence: 95,
      reasons: [],
      tenant: tenant as unknown as TenantRow,
      plot: plot as unknown as PlotRow,
      candidates: candidateSummary,
    };
  }

  if (phoneCandidates.length === 1) {
    const tenant = phoneCandidates[0];
    const plot = plotById.get(tenant.plotId);
    return needsReview(
      [
        `No usable account reference, but the sender phone belongs to ${tenant.fullName} (${
          plot?.name ?? "plot"
        } Unit ${tenant.unitNumber}). Confirm before posting.`,
      ],
      "phone",
      candidateSummary
    );
  }

  if (phoneCandidates.length > 1) {
    return needsReview(
      [
        `Sender phone matches ${phoneCandidates.length} tenants — cannot pick a unit automatically.`,
      ],
      "phone",
      candidateSummary
    );
  }

  return needsReview(
    [
      ref
        ? `Account reference "${reference}" does not match any active unit in this workspace.`
        : "Sender phone does not match any tenant on file.",
    ],
    "none",
    candidateSummary
  );
}

/**
 * Loads the workspace records and applies `decideMpesaMatch`. The decision
 * itself lives in the pure function above so it can be tested exhaustively.
 */
export async function resolveMpesaMatch(input: {
  agencyId: string;
  accountReference?: string;
  senderPhone?: string;
  senderName?: string;
  amount?: number;
  forcedTenantId?: string;
}): Promise<MpesaMatchResult> {
  const [agencyPlots, agencyTenants, aliasIds] = await Promise.all([
    db.select().from(plots).where(eq(plots.agencyId, input.agencyId)),
    db.select().from(tenants).where(eq(tenants.agencyId, input.agencyId)),
    aliasTenantIds(input.agencyId, input),
  ]);

  return decideMpesaMatch({
    accountReference: input.accountReference,
    senderPhone: input.senderPhone,
    amount: input.amount,
    forcedTenantId: input.forcedTenantId,
    aliasTenantIds: aliasIds,
    plots: agencyPlots.map((plot) => ({
      id: plot.id,
      name: plot.name,
      code: plot.code ?? "",
    })),
    tenants: agencyTenants.map((tenant) => ({
      id: tenant.id,
      plotId: tenant.plotId,
      unitNumber: tenant.unitNumber,
      fullName: tenant.fullName,
      phone: tenant.phone,
      status: tenant.status,
    })),
  });
}

/** Deterministic content hash used when a paste has no readable receipt. */
export function fallbackIngestionHash(input: {
  rawMessage: string;
  mpesaReceiptNumber: string;
  amount: number;
  senderPhone: string;
  paymentDate: string;
}): string {
  const canonical = [
    normalizeMpesaCode(input.mpesaReceiptNumber),
    Number(input.amount).toFixed(2),
    normalizeKenyanPhone(input.senderPhone) || input.senderPhone.trim().toLowerCase(),
    input.paymentDate,
    hashRawMessage(input.rawMessage),
  ].join("|");
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

async function findExistingEvent(
  agencyId: string,
  receipt: string,
  fallbackHash: string
): Promise<MpesaIngestionEventRow | null> {
  if (receipt) {
    const [byReceipt] = await db
      .select()
      .from(mpesaIngestionEvents)
      .where(
        and(
          eq(mpesaIngestionEvents.agencyId, agencyId),
          eq(mpesaIngestionEvents.mpesaReceiptNumber, receipt)
        )
      )
      .limit(1);
    if (byReceipt) return byReceipt;
  }
  if (fallbackHash) {
    const [byHash] = await db
      .select()
      .from(mpesaIngestionEvents)
      .where(
        and(
          eq(mpesaIngestionEvents.agencyId, agencyId),
          eq(mpesaIngestionEvents.fallbackHash, fallbackHash)
        )
      )
      .limit(1);
    if (byHash) return byHash;
  }
  return null;
}

export interface IngestMpesaInput {
  agencyId: string;
  source: MpesaIngestionSource;
  rawMessage: string;
  mpesaReceiptNumber?: string;
  amount?: number;
  senderPhone?: string;
  senderName?: string;
  accountReference?: string;
  paymentDate?: string;
  billingPeriod?: string;
  /** The paste flow already knows the tenancy in advance. */
  forcedTenantId?: string;
  /** Post the payment immediately when the match is confident (callbacks). */
  autoPost?: boolean;
  actor?: ActorContext | null;
  actorName?: string;
}

export interface IngestMpesaResult {
  duplicate: boolean;
  event: MpesaIngestionEventRow;
  match: MpesaMatchResult | null;
  payment: PaymentRow | null;
}

/**
 * Records one M-Pesa confirmation. Idempotent: the same receipt number (or the
 * same message content) always returns the original event with
 * `duplicate: true` and never posts a second ledger row.
 */
export async function ingestMpesaConfirmation(
  input: IngestMpesaInput
): Promise<IngestMpesaResult> {
  const parsed = parseMpesaMessage(input.rawMessage ?? "");
  const receipt = normalizeMpesaCode(
    input.mpesaReceiptNumber || parsed.mpesaCode
  );
  const amount = Number(input.amount ?? parsed.amount) || 0;
  const senderPhone = (input.senderPhone || parsed.senderPhone || "").trim();
  const senderName = (input.senderName || parsed.senderName || "").trim();
  const accountReference = (input.accountReference || parsed.accountReference || "").trim();
  const paymentDate = input.paymentDate || parsed.paymentDate;
  const billingPeriod =
    input.billingPeriod || (paymentDate ? paymentDate.slice(0, 7) : getCurrentPeriod());

  const fallbackHash = fallbackIngestionHash({
    rawMessage: input.rawMessage ?? "",
    mpesaReceiptNumber: receipt,
    amount,
    senderPhone,
    paymentDate,
  });

  const existing = await findExistingEvent(input.agencyId, receipt, fallbackHash);
  if (existing) {
    return {
      duplicate: true,
      event: existing,
      match: null,
      payment: existing.paymentId
        ? (
            await db
              .select()
              .from(payments)
              .where(eq(payments.id, existing.paymentId))
              .limit(1)
          )[0] ?? null
        : null,
    };
  }

  const match = await resolveMpesaMatch({
    agencyId: input.agencyId,
    accountReference,
    senderPhone,
    senderName,
    amount,
    forcedTenantId: input.forcedTenantId,
  });

  const id = `mpi-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date();
  const willPost =
    Boolean(input.autoPost) && match.status === "matched" && match.confidence >= 90;

  const initialStatus: MpesaIngestionStatus = willPost
    ? "matched"
    : match.status === "needs_review"
    ? "needs_review"
    : "pending_verification";

  const values = {
    id,
    agencyId: input.agencyId,
    source: input.source,
    mpesaReceiptNumber: receipt,
    fallbackHash,
    rawMessage: (input.rawMessage ?? "").slice(0, 4000),
    amount,
    senderPhone,
    senderName: senderName.slice(0, 120),
    accountReference: accountReference.slice(0, 120),
    billingPeriod,
    status: initialStatus,
    matchStrategy: match.strategy,
    matchConfidence: match.confidence,
    reviewReasons: JSON.stringify(match.reasons),
    tenantId: match.tenant?.id ?? "",
    plotId: match.plot?.id ?? "",
    submissionId: "",
    paymentId: "",
    reviewedBy: willPost ? "auto-match" : "",
    reviewedAt: willPost ? now.toISOString() : "",
    reviewNote: "",
    createdAt: now,
    updatedAt: now,
  };

  let event: MpesaIngestionEventRow;
  try {
    const [inserted] = await db
      .insert(mpesaIngestionEvents)
      .values(values)
      .returning();
    event = inserted;
  } catch (error) {
    // Unique-index race (two callbacks for the same receipt at once).
    if ((error as { code?: string }).code === "23505") {
      const raced = await findExistingEvent(input.agencyId, receipt, fallbackHash);
      if (raced) {
        return { duplicate: true, event: raced, match: null, payment: null };
      }
    }
    throw error;
  }

  let payment: PaymentRow | null = null;
  if (willPost && match.tenant && match.plot) {
    payment = await postPaymentForIngestion({
      event,
      tenant: match.tenant,
      plot: match.plot,
      actor: input.actor ?? null,
      actorName: input.actorName || "M-Pesa auto-match",
      notes: `Auto-matched ${input.source === "callback" ? "M-Pesa callback" : "M-Pesa confirmation"}${
        receipt ? ` (${receipt})` : ""
      }`,
    });

    if (match.strategy === "payer_alias") {
      await recordAliasUse(input.agencyId, { senderPhone, senderName }, match.tenant.id);
    }

    const [refreshed] = await db
      .select()
      .from(mpesaIngestionEvents)
      .where(eq(mpesaIngestionEvents.id, id))
      .limit(1);
    if (refreshed) event = refreshed;
  }

  return { duplicate: false, event, match, payment };
}

/**
 * Posts a confirmed confirmation into the ledger exactly once.
 *
 * The duplicate checks are deliberately triple: the ingestion event, the
 * receipt number already in `payments`, and the payment message hash. A unique
 * index violation (when the index exists on this deployment) is treated as a
 * duplicate rather than an error.
 */
export async function postPaymentForIngestion(params: {
  event: MpesaIngestionEventRow;
  tenant: TenantRow;
  plot: PlotRow;
  actor?: ActorContext | null;
  actorName?: string;
  notes?: string;
  /** Set when the caller splits the payment first and sends receipts itself. */
  skipReceipt?: boolean;
}): Promise<PaymentRow> {
  const { event, tenant, plot } = params;
  const receipt = normalizeMpesaCode(event.mpesaReceiptNumber);

  const existing = await findExistingPayment(event.agencyId, receipt, event.fallbackHash);
  if (existing) {
    await markEventMatched(event.id, {
      tenant,
      plot,
      paymentId: existing.id,
      strategy: event.matchStrategy === "none" ? "manual" : event.matchStrategy,
      reviewer: params.actorName || "dedup",
    });
    return existing;
  }

  const now = new Date();
  const paymentId = `pay-${crypto.randomUUID().slice(0, 12)}`;
  const parsedDate = parseMpesaMessage(event.rawMessage || "").paymentDate;
  const paymentDate = parsedDate || now.toISOString().slice(0, 10);

  try {
    const [created] = await db
      .insert(payments)
      .values({
        id: paymentId,
        agencyId: event.agencyId,
        plotId: plot.id,
        tenantId: tenant.id,
        amount: Number(event.amount) || 0,
        mpesaCode: receipt,
        rawMessageHash: event.fallbackHash,
        paymentMethod: "M-Pesa",
        paymentDate,
        billingPeriod: event.billingPeriod || getCurrentPeriod(),
        notes: (params.notes ?? "").slice(0, 400),
        ingestionEventId: event.id,
        createdByName: (params.actorName ?? "").slice(0, 120),
        createdByUserId: params.actor?.userId ?? "",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await markEventMatched(event.id, {
      tenant,
      plot,
      paymentId: created.id,
      strategy: event.matchStrategy === "none" ? "manual" : event.matchStrategy,
      reviewer: params.actorName || "auto-match",
    });

    // Tell the office, then send the tenant their receipt (best effort).
    await db
      .insert(systemNotifications)
      .values({
        id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
        agencyId: event.agencyId,
        recipientRole: "admin",
        category: "mpesa_reconciliation",
        title: `M-Pesa Auto-Matched — ${plot.name} Unit ${tenant.unitNumber}`,
        message: `KES ${Number(event.amount).toLocaleString()} from ${event.senderName || event.senderPhone || "unknown payer"} matched to ${tenant.fullName}. Receipt ${receipt || "(no code)"}.`,
        relatedId: created.id,
      })
      .catch(() => undefined);

    await writeAuditLog({
      agencyId: event.agencyId,
      actor: params.actor ?? null,
      actorRole: "system",
      actorName: params.actorName || "M-Pesa reconciliation",
      action: "mpesa_auto_posted",
      entityType: "payment",
      entityId: created.id,
      summary: `Posted KES ${Number(event.amount).toLocaleString()} (${receipt || "no receipt"}) to ${tenant.fullName} — ${plot.name} Unit ${tenant.unitNumber}`,
      metadata: {
        ingestionEventId: event.id,
        strategy: event.matchStrategy,
        source: event.source,
        senderPhone: event.senderPhone,
        fallbackHash: event.fallbackHash,
      },
    });

    if (!params.skipReceipt) {
      await dispatchWhatsAppReceipt({
        paymentId: created.id,
        mode: "auto",
        actorRole: "system",
        actorName: "M-Pesa auto-match",
      }).catch(() => null);
    }

    const [final] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, created.id))
      .limit(1);
    return final ?? created;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      const raced = await findExistingPayment(event.agencyId, receipt, event.fallbackHash);
      if (raced) return raced;
    }
    throw error;
  }
}



async function findExistingPayment(
  agencyId: string,
  receipt: string,
  fallbackHash: string
): Promise<PaymentRow | null> {
  if (receipt) {
    const [byCode] = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.agencyId, agencyId),
          eq(payments.mpesaCode, receipt),
          ne(payments.approvalStage, "voided")
        )
      )
      // The original row, not one of its split lines.
      .orderBy(asc(payments.splitParentId))
      .limit(1);
    if (byCode) return byCode;
  }
  if (fallbackHash) {
    const [byHash] = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.agencyId, agencyId),
          eq(payments.rawMessageHash, fallbackHash),
          ne(payments.approvalStage, "voided")
        )
      )
      .limit(1);
    if (byHash) return byHash;
  }
  return null;
}

async function markEventMatched(
  eventId: string,
  params: {
    tenant: TenantRow;
    plot: PlotRow;
    paymentId: string;
    strategy: string;
    reviewer: string;
  }
): Promise<void> {
  await db
    .update(mpesaIngestionEvents)
    .set({
      status: "matched",
      tenantId: params.tenant.id,
      plotId: params.plot.id,
      paymentId: params.paymentId,
      matchStrategy: params.strategy === "none" ? "manual" : params.strategy,
      matchConfidence: 100,
      reviewReasons: "[]",
      reviewedBy: params.reviewer.slice(0, 120),
      reviewedAt: new Date().toISOString(),
      updatedAt: new Date(),
    })
    .where(eq(mpesaIngestionEvents.id, eventId));
}

/** Finalises an ingestion event after a human or direct-post decision. */
export async function settleIngestionEvent(params: {
  eventId: string;
  status: MpesaIngestionStatus;
  paymentId?: string;
  tenantId?: string;
  plotId?: string;
  reviewedBy?: string;
  note?: string;
}): Promise<void> {
  if (!params.eventId) return;
  const patch: Record<string, unknown> = {
    status: params.status,
    updatedAt: new Date(),
  };
  if (params.paymentId) patch.paymentId = params.paymentId;
  if (params.tenantId) patch.tenantId = params.tenantId;
  if (params.plotId) patch.plotId = params.plotId;
  if (params.reviewedBy) patch.reviewedBy = params.reviewedBy.slice(0, 120);
  if (params.note) patch.reviewNote = params.note.slice(0, 400);
  if (params.status === "matched" || params.status === "rejected") {
    patch.reviewedAt = new Date().toISOString();
    if (params.status === "matched") {
      patch.matchConfidence = 100;
      patch.reviewReasons = "[]";
    }
  }
  await db
    .update(mpesaIngestionEvents)
    .set(patch)
    .where(eq(mpesaIngestionEvents.id, params.eventId))
    .catch(() => undefined);
}

/** Links a caretaker paste (mpesa_submissions row) to its ingestion event. */
export async function linkSubmissionToEvent(
  eventId: string,
  submissionId: string,
  status: MpesaIngestionStatus = "pending_verification"
): Promise<void> {
  if (!eventId || !submissionId) return;
  await db
    .update(mpesaIngestionEvents)
    .set({ submissionId, status, updatedAt: new Date() })
    .where(eq(mpesaIngestionEvents.id, eventId))
    .catch(() => undefined);
}

/** Marks the event behind a reviewed caretaker submission. */
export async function settleSubmissionEvent(params: {
  submissionId: string;
  status: Extract<MpesaIngestionStatus, "matched" | "rejected">;
  paymentId?: string;
  reviewedBy?: string;
  note?: string;
}): Promise<void> {
  if (!params.submissionId) return;
  const [event] = await db
    .select()
    .from(mpesaIngestionEvents)
    .where(eq(mpesaIngestionEvents.submissionId, params.submissionId))
    .limit(1);
  if (!event) return;
  await db
    .update(mpesaIngestionEvents)
    .set({
      status: params.status,
      paymentId: params.paymentId || event.paymentId,
      reviewedBy: (params.reviewedBy ?? "").slice(0, 120),
      reviewedAt: new Date().toISOString(),
      reviewNote: (params.note ?? "").slice(0, 400),
      updatedAt: new Date(),
    })
    .where(eq(mpesaIngestionEvents.id, event.id))
    .catch(() => undefined);
}

/** Resolves the workspace for an inbound callback (paybill shortcode → agency). */
export async function resolveAgencyForCallback(
  shortcode: string,
  fallbackAgencyId: string
): Promise<string> {
  const code = (shortcode ?? "").trim();
  if (!code) return fallbackAgencyId;
  const [agency] = await db
    .select({ id: agencies.id })
    .from(agencies)
    .where(eq(agencies.paybillNumber, code))
    .limit(1);
  return agency?.id ?? fallbackAgencyId;
}

export function parseReasons(json: string): string[] {
  try {
    const parsed = JSON.parse(json || "[]");
    return Array.isArray(parsed) ? parsed.map(String).slice(0, 6) : [];
  } catch {
    return [];
  }
}
