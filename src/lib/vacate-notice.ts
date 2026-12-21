/**
 * Tenant Notice-to-Vacate helpers shared by the tenant portal endpoint
 * (`POST /api/portal/[token]/vacate`) and the portal payload builder.
 *
 * - References look like `ANR/NTV/2026-001` and are sequential per agency per
 *   calendar year, derived from the references already stored in the
 *   submission-metadata envelopes of existing notices.
 * - The notice period comes from the tenant's latest agreement
 *   (`agreements.notice_period_days`, default 30) — the same figure the signed
 *   agreement prints — never from anything the client sends.
 */
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { agreements, vacateNotices } from "@/db/schema";
import { addDaysToISO, getTodayISO } from "./format";
import { decodeMeta, type SubmissionMeta } from "./submission-meta";

export const DEFAULT_NOTICE_PERIOD_DAYS = 30;

export type VacateChecklistState = "pending" | "done" | "waived";

export interface DepositRefundChecklist {
  keysReturned: VacateChecklistState;
  inspection: VacateChecklistState;
  finalWater: VacateChecklistState;
  refundStatus: "pending" | "approved" | "paid" | "deducted";
}

/** The checklist every fresh tenant notice starts with: nothing done yet. */
export function freshDepositChecklist(): DepositRefundChecklist {
  return {
    keysReturned: "pending",
    inspection: "pending",
    finalWater: "pending",
    refundStatus: "pending",
  };
}

const REF_PATTERN = /^ANR\/NTV\/(\d{4})-(\d+)$/;

/**
 * Next sequential reference for this agency in `year` (Kenya calendar year).
 * Scans the envelopes of notices created in that year so the sequence never
 * goes backwards even if rows were deleted from the middle.
 */
export async function nextVacateReference(agencyId: string, year: number): Promise<string> {
  const rows = await db
    .select({ reason: vacateNotices.reason, noticeDate: vacateNotices.noticeDate })
    .from(vacateNotices)
    .where(eq(vacateNotices.agencyId, agencyId))
    .orderBy(desc(vacateNotices.createdAt))
    .limit(500);

  let maxSeq = 0;
  for (const row of rows) {
    const noticeYear = Number((row.noticeDate || "").slice(0, 4));
    if (Number.isFinite(noticeYear) && noticeYear !== year) continue;
    const { meta } = decodeMeta(row.reason);
    const ref = meta?.vacate?.reference ?? "";
    const match = REF_PATTERN.exec(ref);
    if (match && Number(match[1]) === year) {
      maxSeq = Math.max(maxSeq, Number(match[2]) || 0);
    }
  }
  const seq = maxSeq + 1;
  return `ANR/NTV/${year}-${String(seq).padStart(3, "0")}`;
}

/** The notice period (days) on the tenant's most recent agreement. */
export async function noticePeriodDaysForTenant(
  agencyId: string,
  tenantId: string
): Promise<number> {
  const [agreement] = await db
    .select({ noticePeriodDays: agreements.noticePeriodDays })
    .from(agreements)
    .where(
      and(eq(agreements.agencyId, agencyId), eq(agreements.tenantId, tenantId))
    )
    .orderBy(desc(agreements.createdAt))
    .limit(1);
  const days = Number(agreement?.noticePeriodDays);
  return Number.isFinite(days) && days > 0 ? Math.min(days, 365) : DEFAULT_NOTICE_PERIOD_DAYS;
}

/** Earliest lawful vacate date: today + the notice period (YYYY-MM-DD). */
export function earliestVacateDate(noticePeriodDays: number, today = getTodayISO()): string {
  return addDaysToISO(today, noticePeriodDays);
}

/** Builds the vacate block stored inside the submission envelope. */
export function buildVacateMeta(input: {
  reference: string;
  refundMpesaNumber: string;
  noticePeriodDays: number;
}): NonNullable<SubmissionMeta["vacate"]> {
  return {
    reference: input.reference,
    refundMpesaNumber: input.refundMpesaNumber,
    noticePeriodDays: input.noticePeriodDays,
    checklist: freshDepositChecklist(),
  };
}
