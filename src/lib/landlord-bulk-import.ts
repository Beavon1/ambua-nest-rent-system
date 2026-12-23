/**
 * Landlord bulk import for mixed-account bank / M-Pesa SMS messages.
 *
 * Some landlords receive ONE bank alert feed for everything — e.g. an HFCB
 * account that mixes shop customer payments with rent across several plots.
 * They paste the whole wall of SMS messages here; nothing touches the rent
 * ledger until they review the preview and press import.
 *
 * Preview states (one per message):
 *   matched           — confident match (unit reference / phone / repeat payer),
 *                       checked by default with plot & unit auto-selected
 *   needs_unit        — weak match (payer name only): shown with a plot & unit
 *                       dropdown, unchecked until the operator confirms
 *   shop              — nothing matched: shop / non-rent inflow, unchecked by
 *                       default; assign a unit manually to import it as rent
 *   already_imported  — the transaction code already exists in the database —
 *                       marked "Already Imported" and never importable
 *
 * Import writes `payments` rows directly (landlord-verified, `approved`), so
 * the portal's collected / arrears totals move as soon as the payload refreshes.
 */
import crypto from "crypto";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  bankMessages,
  mpesaSubmissions,
  paymentIntakeRows,
  payments,
  plots,
  tenants,
} from "@/db/schema";
import { formatKES, getTodayISO, normalizeMpesaCode } from "./format";
import { parseBankMessage } from "./bank-parser";
import {
  detectRail,
  matchIntakeLine,
  parseIntakeLine,
  type ParsedIntakeLine,
} from "./payment-intake";
import { writeAuditLog } from "./audit";
import { stampApprovedPayment } from "./receipt-signing";

export type BulkImportState =
  | "matched"
  | "needs_unit"
  | "shop"
  | "already_imported";

export const BULK_STATE_LABELS: Record<BulkImportState, string> = {
  matched: "Matched Tenant",
  needs_unit: "Needs Unit Selection",
  shop: "Ignore — Shop / Non-Rent",
  already_imported: "Already Imported",
};

export interface BulkPreviewRow {
  key: string;
  rawLine: string;
  code: string;
  amount: number;
  paymentDate: string;
  senderName: string;
  senderPhone: string;
  rail: string;
  state: BulkImportState;
  reason: string;
  suggestedPlotId: string;
  suggestedTenantId: string;
}

export interface BulkParseResult {
  rows: BulkPreviewRow[];
  summary: Record<BulkImportState, number>;
  message: string;
}

/**
 * Splits a pasted blob into individual SMS messages. One message per line
 * (the way phone messaging apps paste), ignoring blanks and non-payment noise.
 */
export function splitSmsMessages(raw: string): string[] {
  return (raw ?? "")
    .split(/\r?\n|;\s*/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 10)
    .filter((line) =>
      /(ksh|kes|confirmed|received|credited|sent|deposit|txn|ref|acct|account|mpesa|m-pesa|balance)/i.test(
        line
      )
    )
    .slice(0, 500);
}

interface TenantCandidate {
  tenantId: string;
  tenantName: string;
  phone: string;
  unitNumber: string;
  plotId: string;
  plotName: string;
  monthlyRent: number;
  /** Matches payment-intake's candidate shape (bulk import only handles rent). */
  chargeType: string;
}

/** Active tenants inside the landlord's plot scope, for auto-matching. */
async function loadCandidates(
  agencyId: string,
  plotIds: string[]
): Promise<TenantCandidate[]> {
  if (!plotIds.length) return [];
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
        inArray(tenants.plotId, plotIds)
      )
    );
  return rows.map((row) => ({
    ...row,
    monthlyRent: Number(row.monthlyRent) || 0,
    chargeType: "rent",
  }));
}

const STRATEGY_LABEL: Record<string, string> = {
  account_reference: "Matched by unit reference",
  phone: "Matched by payer phone",
  repeat_phone: "Matched by repeat payer",
  repeat_name: "Matched by repeat payer name",
  name: "Matched by payer name only — confirm the unit",
  none: "",
};

async function loadKnownCodes(agencyId: string): Promise<Set<string>> {
  const [ledger, intake, queued, bank] = await Promise.all([
    db
      .select({ code: payments.mpesaCode })
      .from(payments)
      .where(
        and(
          eq(payments.agencyId, agencyId),
          ne(payments.mpesaCode, ""),
          ne(payments.approvalStage, "voided")
        )
      )
      .limit(5000),
    db
      .select({ code: paymentIntakeRows.mpesaCode })
      .from(paymentIntakeRows)
      .where(and(eq(paymentIntakeRows.agencyId, agencyId), ne(paymentIntakeRows.mpesaCode, "")))
      .limit(5000),
    db
      .select({ code: mpesaSubmissions.mpesaCode })
      .from(mpesaSubmissions)
      .where(and(eq(mpesaSubmissions.agencyId, agencyId), ne(mpesaSubmissions.mpesaCode, "")))
      .limit(5000),
    db
      .select({ code: bankMessages.extractedRef })
      .from(bankMessages)
      .where(and(eq(bankMessages.agencyId, agencyId), ne(bankMessages.extractedRef, "")))
      .limit(5000),
  ]);
  const codes = new Set<string>();
  for (const row of [...ledger, ...intake, ...queued, ...bank]) {
    const code = normalizeMpesaCode(row.code);
    if (code) codes.add(code);
  }
  return codes;
}

/**
 * Parses a pasted wall of SMS messages into a classified preview.
 *
 * Deduplication runs against every transaction code already stored for the
 * agency (ledger payments, intake rows, reconciliation queue, bank messages).
 * Matching is scoped to the landlord's own plots — other landlords' tenants
 * can never appear in the preview.
 */
export async function parseLandlordBulk(input: {
  agencyId: string;
  plotIds: string[];
  raw: string;
}): Promise<BulkParseResult> {
  const lines = splitSmsMessages(input.raw);
  const [candidates, knownCodes] = await Promise.all([
    loadCandidates(input.agencyId, input.plotIds),
    loadKnownCodes(input.agencyId),
  ]);

  const history = await db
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
    .limit(500);

  const summary: Record<BulkImportState, number> = {
    matched: 0,
    needs_unit: 0,
    shop: 0,
    already_imported: 0,
  };
  const batchCodes = new Set<string>();
  const rows: BulkPreviewRow[] = [];

  for (const [index, line] of lines.entries()) {
    const mpesa = parseIntakeLine(line);
    const bank = parseBankMessage(line);

    // M-Pesa parser first; a bank alert that it cannot read falls back to the
    // bank parser for amount / reference / sender.
    const amount = mpesa.amount > 0 ? mpesa.amount : bank.extractedAmount;
    const code = normalizeMpesaCode(mpesa.mpesaCode || bank.extractedRef);
    const senderName = (mpesa.senderName || bank.extractedSender).slice(0, 120);
    const senderPhone = mpesa.senderPhone;
    const paymentDate = mpesa.paymentDate || bank.extractedDate || getTodayISO();
    const rail = detectRail(line).rail;
    const accountReference = mpesa.accountReference;

    const parsed: ParsedIntakeLine = {
      rawLine: line.slice(0, 600),
      mpesaCode: code,
      amount,
      senderName,
      senderPhone,
      accountReference,
      paymentDate,
      detectedRail: rail,
      railHints: detectRail(line).hints,
    };

    let state: BulkImportState;
    let reason = "";
    let suggestedPlotId = "";
    let suggestedTenantId = "";

    if (code && (knownCodes.has(code) || batchCodes.has(code))) {
      state = "already_imported";
      reason = `Transaction code ${code} is already recorded`;
    } else if (amount <= 0) {
      state = "shop";
      reason = "No amount could be read from this message";
    } else {
      const match = matchIntakeLine({ line: parsed, candidates, history });
      if (match.candidate && match.confidence === "high") {
        state = "matched";
        reason = STRATEGY_LABEL[match.strategy] || "Matched";
        suggestedPlotId = match.candidate.plotId;
        suggestedTenantId = match.candidate.tenantId;
      } else if (match.candidate) {
        state = "needs_unit";
        reason = STRATEGY_LABEL[match.strategy] || "Confirm the unit";
        suggestedPlotId = match.candidate.plotId;
        suggestedTenantId = match.candidate.tenantId;
      } else {
        state = "shop";
        reason =
          "No tenant matches this payer — shop / non-rent inflow? Assign a unit to record it as rent.";
      }
    }

    if (code) batchCodes.add(code);
    summary[state] += 1;
    rows.push({
      key: `sms-${index}`,
      rawLine: parsed.rawLine,
      code,
      amount,
      paymentDate,
      senderName,
      senderPhone,
      rail,
      state,
      reason,
      suggestedPlotId,
      suggestedTenantId,
    });
  }

  const message = lines.length
    ? `${lines.length} message(s) parsed — ${summary.matched} matched, ${summary.needs_unit} need a unit, ${summary.shop} look like shop / non-rent, ${summary.already_imported} already imported.`
    : "No payment messages found in the pasted text.";

  return { rows, summary, message };
}

export interface BulkImportRowInput {
  code: string;
  amount: number;
  paymentDate: string;
  senderName: string;
  rail: string;
  plotId: string;
  tenantId: string;
  rawLine: string;
}

/**
 * Writes the checked preview rows into the rent ledger as landlord-verified
 * payments. Every row is re-validated against the landlord's plot scope and
 * re-checked for duplicate transaction codes — the client's checkboxes are a
 * convenience, never the security boundary.
 */
export async function importLandlordBulk(input: {
  agencyId: string;
  plotIds: string[];
  actorName: string;
  rows: BulkImportRowInput[];
  billingPeriod?: string;
}): Promise<{
  imported: number;
  importedAmount: number;
  paymentIds: string[];
  skipped: Array<{ code: string; reason: string }>;
}> {
  const paymentIds: string[] = [];
  const skipped: Array<{ code: string; reason: string }> = [];
  let importedAmount = 0;
  if (!input.rows.length || !input.plotIds.length) {
    return { imported: 0, importedAmount: 0, paymentIds, skipped };
  }

  const scope = new Set(input.plotIds);
  const batchCodes = new Set<string>();
  const now = new Date();

  for (const row of input.rows.slice(0, 200)) {
    const amount = Number(row.amount) || 0;
    const code = normalizeMpesaCode(row.code);
    if (amount <= 0) {
      skipped.push({ code, reason: "No amount" });
      continue;
    }

    const [tenant] = await db
      .select({
        id: tenants.id,
        plotId: tenants.plotId,
        status: tenants.status,
        unitNumber: tenants.unitNumber,
        fullName: tenants.fullName,
      })
      .from(tenants)
      .where(and(eq(tenants.id, row.tenantId), eq(tenants.agencyId, input.agencyId)))
      .limit(1);
    if (!tenant) {
      skipped.push({ code, reason: "Tenant not found" });
      continue;
    }
    if (!scope.has(tenant.plotId) || tenant.plotId !== row.plotId) {
      skipped.push({ code, reason: "Unit is outside this portal's properties" });
      continue;
    }

    if (code) {
      if (batchCodes.has(code)) {
        skipped.push({ code, reason: "Duplicated in this import" });
        continue;
      }
      const [dupe] = await db
        .select({ id: payments.id })
        .from(payments)
        .where(
          and(
            eq(payments.agencyId, input.agencyId),
            eq(payments.mpesaCode, code),
            ne(payments.approvalStage, "voided")
          )
        )
        .limit(1);
      if (dupe) {
        skipped.push({ code, reason: "Transaction code already on the ledger" });
        continue;
      }
      batchCodes.add(code);
    }

    const paymentDate =
      /^\d{4}-\d{2}-\d{2}$/.test(row.paymentDate || "")
        ? row.paymentDate
        : now.toISOString().slice(0, 10);
    const billingPeriod = input.billingPeriod || getCurrentPeriodFor(paymentDate);
    const paymentId = `pay-${crypto.randomUUID().slice(0, 12)}`;

    await db.insert(payments).values({
      id: paymentId,
      agencyId: input.agencyId,
      plotId: tenant.plotId,
      tenantId: tenant.id,
      amount,
      mpesaCode: code,
      paymentMethod: row.rail === "bank_transfer" ? "Bank Transfer" : "M-Pesa",
      paymentDate,
      billingPeriod,
      notes: `Landlord SMS import by ${input.actorName || "landlord"}`.slice(0, 240),
      paymentMode: row.rail || "mpesa_send_money",
      chargeType: "rent",
      rentAmount: amount,
      approvalStatus: "approved",
      approvedByName: input.actorName.slice(0, 120),
      createdByName: input.actorName.slice(0, 120),
      createdAt: now,
      updatedAt: now,
    });

    await stampApprovedPayment({
      agencyId: input.agencyId,
      paymentId,
      approvedByRole: "landlord",
      actorName: input.actorName,
    }).catch(() => null);

    paymentIds.push(paymentId);
    importedAmount += amount;
  }

  if (paymentIds.length) {
    await writeAuditLog({
      agencyId: input.agencyId,
      actorRole: "landlord",
      actorName: input.actorName,
      actorPortal: "landlord",
      action: "payments.landlord_bulk_imported",
      entityType: "payment",
      entityId: paymentIds[0],
      summary: `${paymentIds.length} rent payment(s) totalling ${formatKES(importedAmount)} imported from pasted SMS by ${input.actorName || "landlord"}.`,
      metadata: { paymentIds },
    });
  }

  return {
    imported: paymentIds.length,
    importedAmount,
    paymentIds,
    skipped,
  };
}

/** Billing month a payment dated `paymentDate` belongs to (YYYY-MM). */
function getCurrentPeriodFor(paymentDate: string): string {
  const period = paymentDate.slice(0, 7);
  return /^\d{4}-\d{2}$/.test(period) ? period : getTodayISO().slice(0, 7);
}

/**
 * The plots a landlord token may import for: the link's own plots UNION every
 * plot in the agency owned by the same landlord name — so a link created
 * before a new plot was added still covers the whole portfolio.
 */
export async function resolveLandlordPlotScope(input: {
  agencyId: string;
  linkPlotIds: string[];
  landlordName: string;
}): Promise<string[]> {
  const name = (input.landlordName || "").trim().toLowerCase();
  const conditions = [eq(plots.agencyId, input.agencyId)];
  const scopeParts = [];
  if (input.linkPlotIds.length) scopeParts.push(inArray(plots.id, input.linkPlotIds));
  if (name) {
    scopeParts.push(sql`lower(trim(${plots.landlordName})) = ${name}`);
  }
  if (!scopeParts.length) return [];
  conditions.push(or(...scopeParts)!);

  const rows = await db
    .select({ id: plots.id })
    .from(plots)
    .where(and(...conditions));
  return rows.map((row) => row.id);
}
