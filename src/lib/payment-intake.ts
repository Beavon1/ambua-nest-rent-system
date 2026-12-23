/**
 * Bulk paste, filtering, auto-match and verification.
 *
 * Staff paste a wall of M-Pesa / bank SMS lines (or the caretaker sends theirs
 * from the field). Each line becomes an intake row that is parsed, matched
 * against the agency's own tenants, and labelled:
 *
 *   verified            confident match, not seen before → can post to the ledger
 *   duplicate           the M-Pesa code (or the exact line) is already recorded
 *   unmatched           nobody in this agency matches the payer
 *   mismatch_suspected  a match was found but the numbers don't agree
 *                        (amount ≫ rent, account ref of another unit, name-only
 *                        match with a conflicting phone)
 *
 * Auto-match order: unit/account reference → payer phone → repeat payer (a phone
 * or name this agency has paid a receipt to before) → exact name. Name-only
 * matches are never posted silently; they land in `mismatch_suspected` so a human
 * confirms.
 *
 * Everything is `agency_id`-scoped: the tenant pool, the duplicate check and the
 * write path all filter on the session's agency.
 */
import crypto from "crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { mpesaIngestionEvents, paymentIntakeRows, payments, plots, tenants } from "@/db/schema";
import { formatKES, getCurrentPeriod, normalizeMpesaCode } from "./format";
import { parseMpesaMessage } from "./mpesa";
import { normalizeKenyanPhone, phoneVariants, samePhone } from "./phone";
import { writeAuditLog } from "./audit";
import { ingestMpesaConfirmation } from "./mpesa-reconcile";
import { aliasMap, payerAliasKey, recordAliasUse } from "./payer-aliases";
import type { PaymentMode } from "./payment-rails";
import { stampApprovedPayment } from "./receipt-signing";

export type IntakeStatus = "verified" | "duplicate" | "unmatched" | "mismatch_suspected";

export const INTAKE_STATUSES: IntakeStatus[] = [
  "verified",
  "duplicate",
  "unmatched",
  "mismatch_suspected",
];

export function isIntakeStatus(value: unknown): value is IntakeStatus {
  return INTAKE_STATUSES.includes(value as IntakeStatus);
}

export function intakeStatusLabel(status: string): string {
  switch (status) {
    case "verified":
      return "Verified";
    case "duplicate":
      return "Duplicate";
    case "mismatch_suspected":
      return "Mismatch suspected";
    default:
      return "Unmatched";
  }
}

export interface ParsedIntakeLine {
  rawLine: string;
  mpesaCode: string;
  amount: number;
  senderName: string;
  senderPhone: string;
  accountReference: string;
  paymentDate: string;
  detectedRail: PaymentMode;
  /** Rail hints found in the text (`HFCB`, `Paybill`, `Till`, `Bank`). */
  railHints: string[];
}

/** Splits a pasted blob into lines, ignoring blanks and obvious noise. */
export function splitIntakeLines(raw: string): string[] {
  return (raw ?? "")
    .split(/\r?\n|;\s*/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 8)
    .filter((line) => /(ksh|kes|confirmed|received|credited|sent)/i.test(line))
    .slice(0, 500);
}

/** Detects the rail a line came through from the words it carries. */
export function detectRail(line: string): { rail: PaymentMode; hints: string[] } {
  const upper = line.toUpperCase();
  const hints: string[] = [];
  for (const token of ["HFCB", "PAYBILL", "TILL", "BUY GOODS", "BANK", "CASH", "STK"]) {
    if (upper.includes(token)) hints.push(token);
  }
  if (/(credited to|bank|acct|account no|deposit)/i.test(line) && !/m-?pesa/i.test(line)) {
    return { rail: "bank_transfer", hints };
  }
  if (/till|buy goods/i.test(line)) return { rail: "mpesa_till", hints };
  if (/paybill|business no/i.test(line)) return { rail: "mpesa_paybill", hints };
  if (/stk|prompt/i.test(line)) return { rail: "mpesa_stk_push", hints };
  return { rail: "mpesa_send_money", hints };
}

/** Parses one pasted line into the fields an intake row needs. */
export function parseIntakeLine(line: string): ParsedIntakeLine {
  const parsed = parseMpesaMessage(line);
  const { rail, hints } = detectRail(line);
  return {
    rawLine: line.slice(0, 600),
    mpesaCode: normalizeMpesaCode(parsed.mpesaCode),
    amount: Number(parsed.amount) || 0,
    senderName: parsed.senderName,
    senderPhone: normalizeKenyanPhone(parsed.senderPhone) || parsed.senderPhone,
    accountReference: parsed.accountReference,
    paymentDate: parsed.paymentDate,
    detectedRail: rail,
    railHints: hints,
  };
}

/** Case/space-insensitive name key for repeat-payer matching. */
export function nameKey(name: string): string {
  return (name ?? "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Last-name-and-first-initial overlap — tolerant of "Grace W." vs "Grace Wanjiku". */
export function namesLooselyMatch(a: string, b: string): boolean {
  const left = nameKey(a).split(" ").filter(Boolean);
  const right = nameKey(b).split(" ").filter(Boolean);
  if (!left.length || !right.length) return false;
  if (left.join(" ") === right.join(" ")) return true;
  const shared = left.filter((token) => token.length > 2 && right.includes(token));
  return shared.length >= 2;
}

interface TenantCandidate {
  tenantId: string;
  tenantName: string;
  phone: string;
  unitNumber: string;
  plotId: string;
  plotName: string;
  monthlyRent: number;
  chargeType: string;
}

async function loadTenantCandidates(
  agencyId: string,
  plotIds?: string[]
): Promise<TenantCandidate[]> {
  const rows = await db
    .select({
      tenantId: tenants.id,
      tenantName: tenants.fullName,
      phone: tenants.phone,
      unitNumber: tenants.unitNumber,
      plotId: tenants.plotId,
      plotName: plots.name,
      monthlyRent: tenants.monthlyRent,
    })
    .from(tenants)
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .where(
      and(
        eq(tenants.agencyId, agencyId),
        eq(tenants.status, "active"),
        // A landlord may only ever match payers inside their own plots.
        plotIds && plotIds.length ? inArray(tenants.plotId, plotIds) : undefined
      )
    );

  return rows.map((row) => ({
    ...row,
    monthlyRent: Number(row.monthlyRent) || 0,
    chargeType: "rent",
  }));
}

/** Unit/reference comparison: "HFCB-04" ↔ unit "04". */
export function referenceMatchesUnit(reference: string, unitNumber: string): boolean {
  const ref = (reference ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const unit = (unitNumber ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!ref || !unit) return false;
  if (ref === unit) return true;
  // HFCB04 / AMBUA04 → ends with the unit and starts with a known prefix
  return ref.endsWith(unit) && /^(HFCB|AMBUA|ANR|RENT|[A-Z]{2,6})\d/.test(ref);
}

export interface IntakeMatch {
  candidate: TenantCandidate | null;
  strategy: "account_reference" | "payer_alias" | "phone" | "repeat_phone" | "repeat_name" | "name" | "none";
  confidence: "high" | "low" | "none";
}

/**
 * Auto-match a parsed line to a tenant inside one agency.
 *
 * `history` is the set of previous intake rows for this agency; a phone or name
 * that already paid a receipt here is the strongest repeat-payer signal.
 */
export function matchIntakeLine(input: {
  line: ParsedIntakeLine;
  candidates: TenantCandidate[];
  history: Array<{ senderPhone: string; senderName: string; matchedTenantId: string }>;
  /** Tenancies an admin verified this sender pays for. */
  aliasTenantIds?: string[];
}): IntakeMatch {
  const { line, candidates, history } = input;
  const remembered = candidates.filter((c) => input.aliasTenantIds?.includes(c.tenantId));

  if (line.accountReference) {
    const byRef = candidates.find((c) => referenceMatchesUnit(line.accountReference, c.unitNumber));
    if (byRef) {
      const verified =
        remembered.find((c) => c.tenantId === byRef.tenantId) ??
        remembered.find((c) => referenceMatchesUnit(line.accountReference, c.unitNumber));
      return verified
        ? { candidate: verified, strategy: "payer_alias", confidence: "high" }
        : { candidate: byRef, strategy: "account_reference", confidence: "high" };
    }
  }
  if (
    remembered.length === 1 &&
    !candidates.some(
      (c) => c.tenantId !== remembered[0].tenantId && samePhone(c.phone, line.senderPhone)
    )
  ) {
    return { candidate: remembered[0], strategy: "payer_alias", confidence: "high" };
  }

  if (line.senderPhone) {
    const byPhone = candidates.find((c) => samePhone(c.phone, line.senderPhone));
    if (byPhone) return { candidate: byPhone, strategy: "phone", confidence: "high" };

    // Repeat payer: this phone has been matched before.
    const repeat = history.find(
      (row) => row.matchedTenantId && samePhone(row.senderPhone, line.senderPhone)
    );
    if (repeat) {
      const candidate = candidates.find((c) => c.tenantId === repeat.matchedTenantId);
      if (candidate) return { candidate, strategy: "repeat_phone", confidence: "high" };
    }
  }

  if (line.senderName) {
    const repeatName = history.find(
      (row) =>
        row.matchedTenantId &&
        row.senderName &&
        namesLooselyMatch(row.senderName, line.senderName)
    );
    if (repeatName) {
      const candidate = candidates.find((c) => c.tenantId === repeatName.matchedTenantId);
      if (candidate) return { candidate, strategy: "repeat_name", confidence: "high" };
    }

    const exact = candidates.filter(
      (c) => nameKey(c.tenantName) === nameKey(line.senderName)
    );
    if (exact.length === 1) {
      return { candidate: exact[0], strategy: "name", confidence: "low" };
    }
    const loose = candidates.filter((c) => namesLooselyMatch(c.tenantName, line.senderName));
    if (loose.length === 1) {
      return { candidate: loose[0], strategy: "name", confidence: "low" };
    }
  }

  return { candidate: null, strategy: "none", confidence: "none" };
}

/** Classification rules — order matters (duplicate before mismatch). */
export function classifyIntakeRow(input: {
  parsed: ParsedIntakeLine;
  match: IntakeMatch;
  /** M-Pesa codes already on the ledger for this agency. */
  knownCodes: Set<string>;
  /** Codes already seen in this paste batch. */
  batchCodes: Set<string>;
}): { status: IntakeStatus; reasons: string[] } {
  const { parsed, match, knownCodes, batchCodes } = input;
  const reasons: string[] = [];

  if (parsed.mpesaCode && (knownCodes.has(parsed.mpesaCode) || batchCodes.has(parsed.mpesaCode))) {
    reasons.push(
      knownCodes.has(parsed.mpesaCode)
        ? `Receipt ${parsed.mpesaCode} is already on the ledger`
        : `Receipt ${parsed.mpesaCode} appears twice in this paste`
    );
    return { status: "duplicate", reasons };
  }

  if (parsed.amount <= 0) {
    reasons.push("No amount could be read from the line");
    return { status: "mismatch_suspected", reasons };
  }

  if (!match.candidate) {
    reasons.push("No tenant in this workspace matches the payer");
    if (parsed.accountReference) {
      reasons.push(`Account reference "${parsed.accountReference}" matched no unit`);
    }
    return { status: "unmatched", reasons };
  }

  const rent = match.candidate.monthlyRent || 0;
  if (rent > 0) {
    if (parsed.amount > rent * 3 + 1000) {
      reasons.push(
        `Amount ${formatKES(parsed.amount)} is more than 3× the unit rent (${formatKES(rent)})`
      );
    }
    // A payer staff have verified may pay in small parts.
    if (parsed.amount < rent * 0.2 && match.strategy !== "payer_alias") {
      reasons.push(
        `Amount ${formatKES(parsed.amount)} is far below the unit rent (${formatKES(rent)}) — confirm it is a part-payment`
      );
    }
  }

  if (match.strategy === "name") {
    reasons.push("Matched by payer name only — confirm the phone before posting");
  }

  if (parsed.accountReference) {
    const refMatches = referenceMatchesUnit(parsed.accountReference, match.candidate.unitNumber);
    if (!refMatches && match.strategy === "account_reference") {
      reasons.push("Account reference does not match the matched unit");
    }
  }

  if (
    parsed.senderPhone &&
    match.candidate.phone &&
    !samePhone(parsed.senderPhone, match.candidate.phone) &&
    match.strategy !== "phone" &&
    match.strategy !== "payer_alias"
  ) {
    reasons.push(
      `Payer phone ${parsed.senderPhone} differs from the tenant's number ${match.candidate.phone}`
    );
  }

  if (reasons.length) return { status: "mismatch_suspected", reasons };
  return { status: "verified", reasons: [] };
}

async function holdInSuspense(
  input: { agencyId: string; submittedByName: string; billingPeriod?: string },
  parsed: ParsedIntakeLine,
  reasons: string[]
): Promise<void> {
  const { duplicate, event } = await ingestMpesaConfirmation({
    agencyId: input.agencyId,
    source: "paste",
    rawMessage: parsed.rawLine,
    mpesaReceiptNumber: parsed.mpesaCode,
    amount: parsed.amount,
    senderPhone: parsed.senderPhone,
    senderName: parsed.senderName,
    accountReference: parsed.accountReference,
    paymentDate: parsed.paymentDate,
    billingPeriod: input.billingPeriod,
    autoPost: false,
    actorName: input.submittedByName,
  });
  if (duplicate) return;
  await db
    .update(mpesaIngestionEvents)
    .set({ status: "needs_review", reviewReasons: JSON.stringify(reasons) })
    .where(eq(mpesaIngestionEvents.id, event.id));
}

export interface IntakeBatchResult {
  batchId: string;
  rows: Array<typeof paymentIntakeRows.$inferSelect>;
  summary: Record<IntakeStatus, number>;
  total: number;
}

/**
 * Parses a paste, classifies every line, and stores the rows.
 *
 * Nothing is posted to the ledger here: verification is a separate, explicit
 * step (`postIntakeRows`) so a bad paste can never move money.
 */
export async function createIntakeBatch(input: {
  agencyId: string;
  raw: string;
  submittedByRole: string;
  submittedByName: string;
  billingPeriod?: string;
  /**
   * Limits *matching* to these plots (landlord portals). Duplicate M-Pesa codes
   * are still checked agency-wide — a code already used anywhere is a duplicate,
   * but the operator is never told whose payment it was.
   */
  plotIds?: string[];
}): Promise<IntakeBatchResult> {
  const batchId = `inb-${crypto.randomUUID().slice(0, 12)}`;
  const lines = splitIntakeLines(input.raw);

  const [candidates, history, existingPayments, existingRows] = await Promise.all([
    loadTenantCandidates(input.agencyId, input.plotIds),
    db
      .select({
        senderPhone: paymentIntakeRows.senderPhone,
        senderName: paymentIntakeRows.senderName,
        matchedTenantId: paymentIntakeRows.matchedTenantId,
      })
      .from(paymentIntakeRows)
      .where(
        and(
          eq(paymentIntakeRows.agencyId, input.agencyId),
          ne(paymentIntakeRows.matchedTenantId, "")
        )
      )
      .limit(500),
    db
      .select({ mpesaCode: payments.mpesaCode })
      .from(payments)
      .where(
        and(
          eq(payments.agencyId, input.agencyId),
          ne(payments.mpesaCode, ""),
          ne(payments.approvalStage, "voided")
        )
      )
      .limit(5000),
    db
      .select({ mpesaCode: paymentIntakeRows.mpesaCode })
      .from(paymentIntakeRows)
      .where(eq(paymentIntakeRows.agencyId, input.agencyId))
      .limit(5000),
  ]);

  const knownCodes = new Set(
    [...existingPayments, ...existingRows]
      .map((row) => normalizeMpesaCode(row.mpesaCode))
      .filter(Boolean)
  );
  const batchCodes = new Set<string>();
  const aliases = await aliasMap(input.agencyId);
  const summary: Record<IntakeStatus, number> = {
    verified: 0,
    duplicate: 0,
    unmatched: 0,
    mismatch_suspected: 0,
  };
  const now = new Date();
  const rows: Array<typeof paymentIntakeRows.$inferSelect> = [];

  for (const line of lines) {
    const parsed = parseIntakeLine(line);
    const match = matchIntakeLine({
      line: parsed,
      candidates,
      history,
      aliasTenantIds: aliases.get(payerAliasKey(parsed)?.key ?? ""),
    });
    const classified = classifyIntakeRow({
      parsed,
      match,
      knownCodes,
      batchCodes,
    });
    if (parsed.mpesaCode) batchCodes.add(parsed.mpesaCode);
    summary[classified.status] += 1;

    const [inserted] = await db
      .insert(paymentIntakeRows)
      .values({
        id: `inr-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: input.agencyId,
        batchId,
        rawLine: parsed.rawLine,
        mpesaCode: parsed.mpesaCode,
        amount: parsed.amount,
        senderName: parsed.senderName.slice(0, 120),
        senderPhone: parsed.senderPhone.slice(0, 40),
        accountReference: parsed.accountReference.slice(0, 60),
        paymentDate: parsed.paymentDate,
        detectedRail: parsed.detectedRail,
        matchedTenantId: match.candidate?.tenantId ?? "",
        matchedPlotId: match.candidate?.plotId ?? "",
        matchedTenantName: match.candidate?.tenantName ?? "",
        matchStrategy: match.strategy,
        status: classified.status,
        reasons: classified.reasons.join(" • ").slice(0, 800),
        submittedByRole: input.submittedByRole.slice(0, 40),
        submittedByName: input.submittedByName.slice(0, 120),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted) {
      rows.push(inserted);
      // Money without a certain unit also waits in the suspense queue, where
      // the office can assign, split or refund it.
      if (
        parsed.mpesaCode &&
        (classified.status === "unmatched" || classified.status === "mismatch_suspected")
      ) {
        await holdInSuspense(input, parsed, classified.reasons).catch((error) =>
          console.error("[intake] Could not add the line to suspense:", error)
        );
      }
    } else {
      // The exact `(agency, code, line)` already exists (a re-paste). Return the
      // stored row so the UI shows it as a duplicate instead of silently hiding
      // it — the operator pasted it, so it must appear in the result.
      const [existing] = await db
        .select()
        .from(paymentIntakeRows)
        .where(
          and(
            eq(paymentIntakeRows.agencyId, input.agencyId),
            eq(paymentIntakeRows.mpesaCode, parsed.mpesaCode),
            eq(paymentIntakeRows.rawLine, parsed.rawLine)
          )
        )
        .limit(1);
      if (existing) rows.push({ ...existing, status: "duplicate" });
    }
  }

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.submittedByRole === "caretaker" ? "caretaker" : "admin",
    actorName: input.submittedByName,
    action: "payments.intake_pasted",
    entityType: "payment_intake_batch",
    entityId: batchId,
    summary: `${lines.length} line(s) pasted — ${summary.verified} verified, ${summary.duplicate} duplicate, ${summary.unmatched} unmatched, ${summary.mismatch_suspected} flagged.`,
  });

  return { batchId, rows, summary, total: lines.length };
}

/**
 * Posts verified rows to the ledger.
 *
 * Only `verified` rows can be posted, and only inside the caller's agency. Each
 * post writes a payment with the charge split and `intakeRowId`, so the receipt
 * can always be traced back to the line a human verified.
 */
export async function postIntakeRows(input: {
  agencyId: string;
  rowIds: string[];
  actorName: string;
  billingPeriod?: string;
}): Promise<{ posted: number; skipped: Array<{ id: string; reason: string }>; paymentIds: string[] }> {
  const skipped: Array<{ id: string; reason: string }> = [];
  const paymentIds: string[] = [];
  if (!input.rowIds.length) return { posted: 0, skipped, paymentIds };

  const rows = await db
    .select()
    .from(paymentIntakeRows)
    .where(
      and(
        eq(paymentIntakeRows.agencyId, input.agencyId),
        inArray(paymentIntakeRows.id, input.rowIds.slice(0, 200))
      )
    );

  for (const row of rows) {
    if (row.status !== "verified") {
      skipped.push({ id: row.id, reason: `Row is ${row.status}, not verified` });
      continue;
    }
    if (row.paymentId) {
      skipped.push({ id: row.id, reason: "Already posted" });
      continue;
    }
    if (!row.matchedTenantId || !row.matchedPlotId) {
      skipped.push({ id: row.id, reason: "No matched tenant" });
      continue;
    }
    if (row.mpesaCode) {
      const [dupe] = await db
        .select({ id: payments.id })
        .from(payments)
        .where(
          and(
            eq(payments.agencyId, input.agencyId),
            eq(payments.mpesaCode, row.mpesaCode),
            ne(payments.approvalStage, "voided")
          )
        )
        .limit(1);
      if (dupe) {
        await db
          .update(paymentIntakeRows)
          .set({ status: "duplicate", reasons: "Receipt already on the ledger", updatedAt: new Date() })
          .where(
            and(
              eq(paymentIntakeRows.id, row.id),
              eq(paymentIntakeRows.agencyId, input.agencyId)
            )
          );
        skipped.push({ id: row.id, reason: "Duplicate M-Pesa code" });
        continue;
      }
    }

    const now = new Date();
    const paymentId = `pay-${crypto.randomUUID().slice(0, 12)}`;
    const billingPeriod =
      input.billingPeriod || (row.paymentDate ? row.paymentDate.slice(0, 7) : getCurrentPeriod());

    await db.insert(payments).values({
      id: paymentId,
      agencyId: input.agencyId,
      plotId: row.matchedPlotId,
      tenantId: row.matchedTenantId,
      amount: Number(row.amount) || 0,
      mpesaCode: row.mpesaCode,
      paymentMethod: row.detectedRail === "bank_transfer" ? "Bank Transfer" : "M-Pesa",
      paymentDate: row.paymentDate || now.toISOString().slice(0, 10),
      billingPeriod,
      notes: `Bulk paste ${row.batchId} (${row.matchStrategy})`,
      paymentMode: row.detectedRail || "mpesa_send_money",
      chargeType: "rent",
      rentAmount: Number(row.amount) || 0,
      intakeRowId: row.id,
      approvalStatus: "approved",
      createdByName: input.actorName,
      approvedByName: input.actorName,
      createdAt: now,
      updatedAt: now,
    });

    // A posted intake row is an approved receipt: sign it now.
    await stampApprovedPayment({
      agencyId: input.agencyId,
      paymentId,
      approvedByRole: "admin",
    }).catch(() => null);

    paymentIds.push(paymentId);
    if (row.matchStrategy === "payer_alias") {
      await recordAliasUse(input.agencyId, row, row.matchedTenantId);
    }
    // The same confirmation may also be waiting in the suspense queue.
    if (row.mpesaCode) {
      await db
        .update(mpesaIngestionEvents)
        .set({
          status: "matched",
          paymentId,
          tenantId: row.matchedTenantId,
          plotId: row.matchedPlotId,
          reviewedBy: input.actorName,
          reviewedAt: now.toISOString(),
        })
        .where(
          and(
            eq(mpesaIngestionEvents.agencyId, input.agencyId),
            eq(mpesaIngestionEvents.mpesaReceiptNumber, row.mpesaCode),
            eq(mpesaIngestionEvents.status, "needs_review")
          )
        );
    }
    await db
      .update(paymentIntakeRows)
      .set({ paymentId, ledgerAmount: Number(row.amount) || 0, reviewedByName: input.actorName, updatedAt: now })
      .where(
        and(eq(paymentIntakeRows.id, row.id), eq(paymentIntakeRows.agencyId, input.agencyId))
      );
  }

  if (paymentIds.length) {
    await writeAuditLog({
      agencyId: input.agencyId,
      actorRole: "admin",
      actorName: input.actorName,
      action: "payments.intake_posted",
      entityType: "payment",
      entityId: paymentIds[0],
      summary: `${paymentIds.length} verified line(s) posted to the ledger.`,
      metadata: { paymentIds },
    });
  }

  return { posted: paymentIds.length, skipped, paymentIds };
}

/** Agency-scoped listing with an optional status filter ("filtering"). */
export async function listIntakeRows(input: {
  agencyId: string;
  status?: string;
  batchId?: string;
  limit?: number;
  /** Landlord scope: only rows that resolved to one of these plots. */
  plotIds?: string[];
}): Promise<Array<typeof paymentIntakeRows.$inferSelect>> {
  const conditions = [eq(paymentIntakeRows.agencyId, input.agencyId)];
  if (input.plotIds && input.plotIds.length) {
    conditions.push(inArray(paymentIntakeRows.matchedPlotId, input.plotIds));
  }
  if (isIntakeStatus(input.status)) {
    conditions.push(eq(paymentIntakeRows.status, input.status));
  }
  if (input.batchId) conditions.push(eq(paymentIntakeRows.batchId, input.batchId));

  return db
    .select()
    .from(paymentIntakeRows)
    .where(and(...conditions))
    .limit(Math.min(Math.max(input.limit ?? 100, 1), 300));
}

/** Counts per status for the verification chips. */
export async function intakeSummary(
  agencyId: string
): Promise<Record<IntakeStatus, number>> {
  const rows = await db
    .select({ status: paymentIntakeRows.status })
    .from(paymentIntakeRows)
    .where(eq(paymentIntakeRows.agencyId, agencyId))
    .limit(5000);
  const summary: Record<IntakeStatus, number> = {
    verified: 0,
    duplicate: 0,
    unmatched: 0,
    mismatch_suspected: 0,
  };
  for (const row of rows) {
    if (isIntakeStatus(row.status)) summary[row.status] += 1;
  }
  return summary;
}

/** Phone variants helper re-exported for the API's manual match form. */
export { phoneVariants };
