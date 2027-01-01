/**
 * Agency-scoped WhatsApp auto-reply rules.
 *
 * Everything here is keyed by `agency_id`: business hours, the after-hours text,
 * the fallback text and the opt-out keywords belong to one agency only. A
 * message that arrives on agency A's number is answered with agency A's rules —
 * never with the platform's.
 *
 * Order of precedence for an inbound message:
 *   1. opt-out keyword  → record the opt-out, send the opt-out confirmation
 *   2. already opted out → stay silent (automation must not nag)
 *   3. automation off    → stay silent (a human answers)
 *   4. outside business hours → after-hours text
 *   5. otherwise         → the AI reply, or the fallback text when it is empty
 */
import crypto from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { whatsappAutomation, whatsappOptOuts } from "@/db/schema";
import { toWhatsAppMsisdn } from "./phone";

export interface WhatsAppAutomationRules {
  autoReplyEnabled: boolean;
  businessHoursEnabled: boolean;
  businessDays: number[];
  businessStart: string;
  businessEnd: string;
  timezone: string;
  afterHoursText: string;
  fallbackText: string;
  optOutEnabled: boolean;
  optOutKeywords: string[];
  optOutReplyText: string;
  updatedByName: string;
  updatedAt: string;
}

export const DEFAULT_AUTOMATION_RULES: WhatsAppAutomationRules = {
  autoReplyEnabled: true,
  businessHoursEnabled: true,
  businessDays: [1, 2, 3, 4, 5],
  businessStart: "08:00",
  businessEnd: "17:00",
  timezone: "Africa/Nairobi",
  afterHoursText:
    "Thank you for contacting Ambua Nest Realty. Our office is closed right now — we will reply when we open.",
  fallbackText:
    "Thank you for contacting Ambua Nest Realty. A member of our team will get back to you shortly.",
  optOutEnabled: true,
  optOutKeywords: ["STOP", "UNSUBSCRIBE", "STOP ALL"],
  optOutReplyText:
    "You have been unsubscribed from automated WhatsApp messages. Reply START to resume.",
  updatedByName: "",
  updatedAt: "",
};

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseBusinessDays(raw: string | null | undefined): number[] {
  const days = (raw ?? "")
    .split(",")
    .map((chunk) => Number(chunk.trim()))
    .filter((day) => Number.isInteger(day) && day >= 1 && day <= 7);
  const unique = Array.from(new Set(days)).sort((a, b) => a - b);
  return unique.length ? unique : DEFAULT_AUTOMATION_RULES.businessDays;
}

export function parseKeywordList(raw: string | null | undefined): string[] {
  const words = (raw ?? "")
    .split(",")
    .map((chunk) => chunk.trim().toUpperCase())
    .filter(Boolean);
  return words.length ? Array.from(new Set(words)) : DEFAULT_AUTOMATION_RULES.optOutKeywords;
}

export function normalizeTimeOfDay(value: string | null | undefined, fallback: string): string {
  const clean = (value ?? "").trim();
  return HHMM.test(clean) ? clean : fallback;
}

/** Reads (or defaults) the automation rules for one agency. */
export async function loadAutomationRules(
  agencyId: string
): Promise<WhatsAppAutomationRules> {
  const [row] = await db
    .select()
    .from(whatsappAutomation)
    .where(eq(whatsappAutomation.agencyId, agencyId))
    .limit(1);

  if (!row) return DEFAULT_AUTOMATION_RULES;

  return {
    autoReplyEnabled: Boolean(row.autoReplyEnabled),
    businessHoursEnabled: Boolean(row.businessHoursEnabled),
    businessDays: parseBusinessDays(row.businessDays),
    businessStart: normalizeTimeOfDay(row.businessStart, "08:00"),
    businessEnd: normalizeTimeOfDay(row.businessEnd, "17:00"),
    timezone: row.timezone || "Africa/Nairobi",
    afterHoursText: row.afterHoursText || DEFAULT_AUTOMATION_RULES.afterHoursText,
    fallbackText: row.fallbackText || DEFAULT_AUTOMATION_RULES.fallbackText,
    optOutEnabled: Boolean(row.optOutEnabled),
    optOutKeywords: parseKeywordList(row.optOutKeywords),
    optOutReplyText: row.optOutReplyText || DEFAULT_AUTOMATION_RULES.optOutReplyText,
    updatedByName: row.updatedByName || "",
    updatedAt: row.updatedAt ? row.updatedAt.toISOString() : "",
  };
}

/** Local wall-clock parts for a timezone (defaults to EAT). */
export function zonedParts(
  date: Date,
  timeZone: string
): { weekday: number; minutes: number } {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Nairobi",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  const parts = formatter.formatToParts(date);
  const weekdayName = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const map: Record<string, number> = {
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
    Sun: 7,
  };
  return {
    weekday: map[weekdayName] ?? 1,
    minutes: (hour % 24) * 60 + minute,
  };
}

function minutesOf(value: string): number {
  const [h, m] = value.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

/** True when `now` falls inside the agency's configured business hours. */
export function isWithinBusinessHours(
  rules: WhatsAppAutomationRules,
  now: Date = new Date()
): boolean {
  if (!rules.businessHoursEnabled) return true;
  const { weekday, minutes } = zonedParts(now, rules.timezone);
  if (!rules.businessDays.includes(weekday)) return false;
  const start = minutesOf(rules.businessStart);
  const end = minutesOf(rules.businessEnd);
  if (start === end) return true;
  // Overnight windows (e.g. 20:00 → 06:00) wrap across midnight.
  if (start < end) return minutes >= start && minutes < end;
  return minutes >= start || minutes < end;
}

/** Matches the whole message against the agency's opt-out keywords. */
export function matchesOptOutKeyword(body: string, rules: WhatsAppAutomationRules): boolean {
  if (!rules.optOutEnabled) return false;
  const normalized = (body ?? "")
    .trim()
    .replace(/[.!?,;:"']+$/g, "")
    .replace(/\s+/g, " ")
    .toUpperCase();
  if (!normalized) return false;
  return rules.optOutKeywords.includes(normalized);
}

export interface OptOutState {
  optedOut: boolean;
  reason: string;
}

export async function readOptOutState(
  agencyId: string,
  phone: string
): Promise<OptOutState> {
  const msisdn = toWhatsAppMsisdn(phone);
  if (!msisdn) return { optedOut: false, reason: "" };
  const [row] = await db
    .select({
      state: whatsappOptOuts.state,
      reason: whatsappOptOuts.reason,
    })
    .from(whatsappOptOuts)
    .where(
      and(eq(whatsappOptOuts.agencyId, agencyId), eq(whatsappOptOuts.phone, msisdn))
    )
    .limit(1);
  return {
    optedOut: row?.state === "opt_out",
    reason: row?.reason || "",
  };
}

/** Records an opt-out (or a re-subscribe with `state: "opt_in"`). */
export async function recordOptOutState(input: {
  agencyId: string;
  phone: string;
  state: "opt_out" | "opt_in";
  reason?: string;
  source?: string;
}): Promise<void> {
  const msisdn = toWhatsAppMsisdn(input.phone);
  if (!msisdn) return;
  const now = new Date();
  await db
    .insert(whatsappOptOuts)
    .values({
      id: `wao-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      phone: msisdn,
      state: input.state,
      reason: (input.reason ?? "").slice(0, 240),
      source: input.source ?? "webhook",
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [whatsappOptOuts.agencyId, whatsappOptOuts.phone],
      set: {
        state: input.state,
        reason: (input.reason ?? "").slice(0, 240),
        source: input.source ?? "webhook",
        updatedAt: now,
      },
    })
    .catch(() => undefined);
}

export type InboundAutomationAction = "opt_out" | "opted_out" | "disabled" | "after_hours" | "ai";

export interface InboundAutomationDecision {
  action: InboundAutomationAction;
  /** Text to send instead of the AI reply, when `action` carries one. */
  reply: string;
}

/**
 * Decides how an inbound message is answered, strictly within one agency.
 * The caller still runs the AI for `action: "ai"` and falls back to
 * `rules.fallbackText` when the AI has nothing to say.
 */
export function decideInboundAutomation(input: {
  rules: WhatsAppAutomationRules;
  body: string;
  alreadyOptedOut: boolean;
  now?: Date;
}): InboundAutomationDecision {
  const { rules, body, alreadyOptedOut } = input;

  if (matchesOptOutKeyword(body, rules)) {
    return { action: "opt_out", reply: rules.optOutReplyText };
  }
  if (alreadyOptedOut) {
    return { action: "opted_out", reply: "" };
  }
  if (!rules.autoReplyEnabled) {
    return { action: "disabled", reply: "" };
  }
  if (!isWithinBusinessHours(rules, input.now ?? new Date())) {
    return { action: "after_hours", reply: rules.afterHoursText };
  }
  return { action: "ai", reply: "" };
}

/** Human-readable hours, e.g. `Mon–Fri 08:00–17:00 (Africa/Nairobi)`. */
export function describeBusinessHours(rules: WhatsAppAutomationRules): string {
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const days = rules.businessDays.map((d) => names[d - 1]).join(", ");
  if (!rules.businessHoursEnabled) return "Always open (hours not enforced)";
  return `${days} ${rules.businessStart}–${rules.businessEnd} (${rules.timezone})`;
}
