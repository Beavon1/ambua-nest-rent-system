/**
 * Pure billing-lifecycle policies for agency invoices on Till 9597373.
 *
 * No database, no env secrets, no Next.js — deterministic rules that are used
 * by the service layer and covered directly by `npm run test:platform-billing`.
 *
 * Covers:
 *   - PENDING STK intent expiry / timeout (scheduled + lazy sweeps);
 *   - recurring monthly invoice periods, due dates & grace periods;
 *   - reminder stage selection + message bodies (SMS / WhatsApp / email);
 *   - PAID-based feature entitlement gating with graceful degradation;
 *   - receipt-evidence invariants shared by A4 and thermal views.
 */
import {
  INTENT_EXPIRY_MS,
  PLAN_MONTHLY_PRICE_KES,
  PLATFORM_TILL_DEFAULT,
  PLATFORM_TILL_OWNER_DEFAULT,
} from "./platform-billing-core";

export const DAY_MS = 24 * 60 * 60 * 1000;
/** Default days after due date before premium features degrade (never receipts). */
export const BILLING_GRACE_DAYS_DEFAULT = 7;
/** Default day of the month a recurring subscription invoice falls due. */
export const BILLING_DUE_DAY_DEFAULT = 5;
/** Delay after `expires_at` before a PENDING STK intent is marked TIMED_OUT. */
export const INTENT_TIMEOUT_GRACE_MS = 5 * 60 * 1000;
/** Manual-Till intents (no checkout id) stay payable for 7 days. */
export const MANUAL_INTENT_EXPIRY_MS = 7 * DAY_MS;

export interface IntentExpiryPolicy {
  stkExpiryMs: number;
  manualExpiryMs: number;
  timeoutGraceMs: number;
}

export const DEFAULT_INTENT_EXPIRY_POLICY: IntentExpiryPolicy = {
  stkExpiryMs: INTENT_EXPIRY_MS,
  manualExpiryMs: MANUAL_INTENT_EXPIRY_MS,
  timeoutGraceMs: INTENT_TIMEOUT_GRACE_MS,
};

export interface IntentExpirySubject {
  status: string;
  method: string;
  checkoutRequestId: string;
  expiresAt: Date | null;
  createdAt: Date;
}

export type ExpiryOutcome = "EXPIRED" | "TIMED_OUT" | null;

/**
 * Decides whether a PENDING intent has expired (`EXPIRED`) or definitively
 * timed out (`TIMED_OUT`). Only intents with a Daraja CheckoutRequestID can
 * time out; manual-Till intents simply expire (the invoice stays payable).
 *
 * A late valid callback is still honoured: expiry state only stops polling
 * and new prompts; settlement remains atomic by receipt number.
 */
export function resolveIntentExpiry(
  intent: IntentExpirySubject,
  now: Date = new Date(),
  policy: IntentExpiryPolicy = DEFAULT_INTENT_EXPIRY_POLICY
): { status: ExpiryOutcome; reason: string } {
  if (intent.status !== "PENDING") return { status: null, reason: "" };
  const isStk = intent.method === "stk_push" && Boolean(intent.checkoutRequestId);
  const expiresAt =
    intent.expiresAt ??
    new Date(intent.createdAt.getTime() + (isStk ? policy.stkExpiryMs : policy.manualExpiryMs));
  const elapsed = now.getTime() - expiresAt.getTime();
  if (elapsed < 0) return { status: null, reason: "" };
  if (isStk && elapsed >= policy.timeoutGraceMs) {
    return {
      status: "TIMED_OUT",
      reason: "STK Push timed out without M-Pesa confirmation. Pay manually to the Till.",
    };
  }
  return {
    status: "EXPIRED",
    reason:
      "Payment prompt expired without confirmation. Pay manually to the Till using the same reference.",
  };
}

/** `YYYY-MM` in East Africa Time (fixed UTC+3). */
export function billingPeriodFor(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "0000";
  const month = parts.find((p) => p.type === "month")?.value ?? "00";
  return `${year}-${month}`;
}

export function isValidBillingPeriod(period: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
}

export function nextBillingPeriod(period: string): string {
  if (!isValidBillingPeriod(period)) throw new Error(`Invalid billing period: ${period}`);
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, "0")}`;
}

export interface BillingScheduleConfig {
  dueDay: number;
  graceDays: number;
}

/**
 * Deterministic due/grace schedule for a recurring monthly invoice. If the
 * generator first runs after the period's due day, the due date is nudged to
 * tomorrow so the agency always gets a payable window.
 */
export function computeInvoiceSchedule(
  period: string,
  now: Date,
  config: BillingScheduleConfig
): { dueAt: Date; graceEndsAt: Date } {
  if (!isValidBillingPeriod(period)) throw new Error(`Invalid billing period: ${period}`);
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  const dueDay = Math.min(28, Math.max(1, Math.round(config.dueDay)));
  const graceDays = Math.min(60, Math.max(1, Math.round(config.graceDays)));
  const periodDue = new Date(Date.UTC(year, month - 1, dueDay, 9, 0, 0)); // 12:00 EAT
  const dueAt = periodDue.getTime() < now.getTime() + DAY_MS
    ? new Date(now.getTime() + DAY_MS)
    : periodDue;
  return { dueAt, graceEndsAt: new Date(dueAt.getTime() + graceDays * DAY_MS) };
}

export type ReminderStage = "due_soon" | "due" | "overdue" | "final";

const STAGE_RANK: Record<ReminderStage, number> = {
  due_soon: 0,
  due: 1,
  overdue: 2,
  final: 3,
};

export interface ReminderSubject {
  status: string;
  dueAt: Date | null;
  graceEndsAt: Date | null;
  reminderCount: number;
  lastRemindedAt: Date | null;
}

/**
 * Selects the next reminder stage for a PENDING invoice, never repeating a
 * stage and never sending twice inside `minIntervalMs` (default 24h).
 */
export function selectReminderStage(
  invoice: ReminderSubject,
  now: Date = new Date(),
  graceDays: number = BILLING_GRACE_DAYS_DEFAULT,
  minIntervalMs: number = DAY_MS
): ReminderStage | null {
  if (invoice.status !== "PENDING" || !invoice.dueAt) return null;
  if (
    invoice.lastRemindedAt &&
    now.getTime() - invoice.lastRemindedAt.getTime() < minIntervalMs
  ) {
    return null;
  }
  const dueMs = invoice.dueAt.getTime();
  const graceMs =
    invoice.graceEndsAt?.getTime() ?? dueMs + Math.max(1, graceDays) * DAY_MS;
  let stage: ReminderStage | null = null;
  if (now.getTime() >= dueMs - 2 * DAY_MS) stage = "due_soon";
  if (now.getTime() >= dueMs) stage = "due";
  if (now.getTime() >= dueMs + 3 * DAY_MS) stage = "overdue";
  if (now.getTime() >= graceMs) stage = "final";
  if (!stage) return null;
  // Stop sending after 30 days past grace so old invoices don't spam forever.
  if (now.getTime() > graceMs + 30 * DAY_MS) return null;
  if (invoice.reminderCount > STAGE_RANK[stage]) return null;
  return stage;
}

export function buildBillingReminderMessage(args: {
  stage: ReminderStage;
  invoiceReference: string;
  amount: number;
  dueAt: Date;
  graceEndsAt?: Date | null;
  till?: string;
  tillOwner?: string;
  portalUrl?: string;
}): { subject: string; body: string } {
  const till = args.till ?? PLATFORM_TILL_DEFAULT;
  const tillOwner = args.tillOwner ?? PLATFORM_TILL_OWNER_DEFAULT;
  const url = (args.portalUrl ?? "https://portal.ambuanestrealty.co.ke").replace(/\/+$/, "");
  const amount = `KES ${args.amount.toLocaleString("en-KE", { minimumFractionDigits: 0 })}`;
  const due = args.dueAt.toISOString().slice(0, 10);
  const grace = args.graceEndsAt?.toISOString().slice(0, 10) ?? "";
  const prefix = "Ambua Nest Realty";
  const subjectMap: Record<ReminderStage, string> = {
    due_soon: `${prefix}: invoice ${args.invoiceReference} due ${due}`,
    due: `${prefix}: invoice ${args.invoiceReference} is due today`,
    overdue: `${prefix}: invoice ${args.invoiceReference} is overdue`,
    final: `${prefix}: final notice — ${args.invoiceReference} grace period ended`,
  };
  const graceLine = grace ? ` Grace period ends ${grace}.` : "";
  const body =
    `${prefix} platform billing: invoice ${args.invoiceReference} for ${amount} is due ${due}.` +
    graceLine +
    ` Pay via M-Pesa STK Push or Buy Goods Till ${till} (${tillOwner}) ` +
    `using reference ${args.invoiceReference}. Manage or print your receipt at ${url}/settings/billing.`;
  return { subject: subjectMap[args.stage], body };
}

/* ------------------------------------------------------------ entitlements */

export type FeatureKey = "listing_boost" | "extra_caretaker_seats";
export const FEATURE_KEYS: FeatureKey[] = ["listing_boost", "extra_caretaker_seats"];

export const FEATURE_LABELS: Record<FeatureKey, string> = {
  listing_boost: "Listing boosts",
  extra_caretaker_seats: "Extra caretaker seats",
};

/** Baseline quota per paid plan tier before boost-specific grants. */
export const PLAN_BASELINE_QUOTA: Record<string, Record<FeatureKey, number>> = {
  starter: { listing_boost: 1, extra_caretaker_seats: 0 },
  pro: { listing_boost: 3, extra_caretaker_seats: 2 },
  unlimited: { listing_boost: 10, extra_caretaker_seats: 10 },
};

/** `starter_1000` / `PRO` / `unlimited` → canonical `starter|pro|unlimited`. */
export function normalizePlanTier(tier: string | null | undefined): string {
  const clean = (tier ?? "").trim().toLowerCase().split("_")[0];
  return clean === "pro" || clean === "unlimited" || clean === "starter" ? clean : "starter";
}

export interface EntitlementInvoice {
  id: string;
  status: string;
  kind: string;
  planTier: string;
  dueAt: Date | null;
  graceEndsAt: Date | null;
}

export interface EntitlementGrant {
  invoiceId: string;
  featureKey: string;
  quantity: number;
  status: string;
  startsAt: Date;
  endsAt: Date | null;
}

export interface EntitlementInput {
  now: Date;
  graceDays?: number;
  agencyPlanTier: string;
  invoices: EntitlementInvoice[];
  grants: EntitlementGrant[];
  usage: Partial<Record<FeatureKey, number>>;
}

export interface FeatureDecision {
  allowed: boolean;
  total: number;
  used: number;
  remaining: number;
  reason: string;
}

export interface EntitlementSnapshot {
  hasPaidSubscription: boolean;
  graceActive: boolean;
  degradationActive: boolean;
  graceEndsAt: string;
  overdueInvoiceCount: number;
  paidInvoiceCount: number;
  planTier: string;
  /** Explicit invariant: receipts are NEVER hidden or locked on overdue accounts. */
  receiptsReadable: true;
  features: Record<FeatureKey, FeatureDecision>;
}

/**
 * Computes feature entitlements strictly from PAID invoices and their grants.
 *
 * Graceful degradation: once a recurring invoice passes its grace period,
 * *new* boost/caretaker-seat usage pauses and the agency sees a clear banner —
 * but billing history, PAID statuses and printable receipts stay fully visible
 * and downloadable. Paying a PENDING invoice restores entitlements immediately.
 */
export function computeEntitlements(input: EntitlementInput): EntitlementSnapshot {
  const now = input.now;
  const graceDays = input.graceDays ?? BILLING_GRACE_DAYS_DEFAULT;
  const paidIds = new Set(
    input.invoices.filter((i) => i.status === "PAID").map((i) => i.id)
  );
  const hasPaidSubscription = input.invoices.some(
    (i) => i.status === "PAID" && i.kind === "subscription"
  );
  const pending = input.invoices.filter((i) => i.status === "PENDING");
  const graceActive = pending.some((invoice) => {
    if (!invoice.dueAt) return false;
    const end =
      invoice.graceEndsAt?.getTime() ?? invoice.dueAt.getTime() + graceDays * DAY_MS;
    return now.getTime() >= invoice.dueAt.getTime() && now.getTime() < end;
  });
  const overdueInvoiceCount = pending.filter((invoice) => {
    if (!invoice.dueAt) return false;
    const end =
      invoice.graceEndsAt?.getTime() ?? invoice.dueAt.getTime() + graceDays * DAY_MS;
    return now.getTime() >= end;
  }).length;
  const degradationActive = !hasPaidSubscription || overdueInvoiceCount > 0;
  const nextGrace = pending
    .map((invoice) =>
      invoice.graceEndsAt ??
      (invoice.dueAt ? new Date(invoice.dueAt.getTime() + graceDays * DAY_MS) : null)
    )
    .filter((date): date is Date => date !== null)
    .filter((date) => date.getTime() > now.getTime())
    .sort((a, b) => a.getTime() - b.getTime())[0];

  const tier = normalizePlanTier(input.agencyPlanTier);
  const baseline = PLAN_BASELINE_QUOTA[tier] ?? PLAN_BASELINE_QUOTA.starter;
  const features = {} as Record<FeatureKey, FeatureDecision>;
  for (const key of FEATURE_KEYS) {
    const granted = input.grants
      .filter(
        (grant) =>
          grant.featureKey === key &&
          grant.status === "ACTIVE" &&
          paidIds.has(grant.invoiceId) &&
          grant.startsAt.getTime() <= now.getTime() &&
          (!grant.endsAt || grant.endsAt.getTime() > now.getTime())
      )
      .reduce((sum, grant) => sum + Math.max(0, grant.quantity), 0);
    const total = (hasPaidSubscription ? baseline[key] : 0) + granted;
    const used = Math.max(0, input.usage[key] ?? 0);
    const remaining = Math.max(0, total - used);
    const reason = !hasPaidSubscription
      ? "Activate a paid subscription to enable this feature."
      : degradationActive
        ? "An invoice is past its grace period — new usage is paused until payment; your existing receipts remain available."
        : remaining <= 0
          ? "Your included quota for this feature is used up."
          : "";
    features[key] = {
      allowed: !degradationActive && remaining > 0,
      total,
      used,
      remaining,
      reason,
    };
  }
  return {
    hasPaidSubscription,
    graceActive,
    degradationActive,
    graceEndsAt: nextGrace?.toISOString() ?? "",
    overdueInvoiceCount,
    paidInvoiceCount: paidIds.size,
    planTier: tier,
    receiptsReadable: true,
    features,
  };
}

/* ------------------------------------------------------------------ receipts */

export interface ReceiptEvidence {
  agencyName: string;
  till: string;
  tillOwner: string;
  mpesaReceiptNumber: string;
  invoiceReference: string;
  paidAt: string;
}

/** Fields BOTH A4 and thermal (80mm/58mm) receipts must always display. */
export const REQUIRED_RECEIPT_FIELDS: Array<keyof ReceiptEvidence> = [
  "agencyName",
  "till",
  "tillOwner",
  "mpesaReceiptNumber",
  "invoiceReference",
  "paidAt",
];

/** Returns any missing required evidence fields for a printable receipt. */
export function missingReceiptEvidence(receipt: ReceiptEvidence): Array<keyof ReceiptEvidence> {
  return REQUIRED_RECEIPT_FIELDS.filter((field) => {
    const value = String(receipt[field] ?? "").trim();
    if (!value) return true;
    if (field === "till") return value !== PLATFORM_TILL_DEFAULT;
    if (field === "tillOwner") return value !== PLATFORM_TILL_OWNER_DEFAULT;
    return false;
  });
}

export function monthlySubscriptionAmount(planTier: string): number {
  return PLAN_MONTHLY_PRICE_KES[normalizePlanTier(planTier)] ?? 0;
}
