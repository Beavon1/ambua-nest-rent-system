import crypto from "crypto";
import { parseMpesaSms } from "./mpesa-parse";

export interface ParsedMpesaMessage {
  mpesaCode: string;
  amount: number;
  senderName: string;
  senderPhone: string;
  paymentDate: string;
  /** 24-hour HH:MM from the SMS, or "" when absent. */
  paymentTime: string;
  /** Exact Kenyan-time instant (ISO, +03:00), or "" when absent. */
  paymentDateTime: string;
  billingPeriod: string;
  /** Account/unit reference typed by the payer (BillRefNumber, "Account: X"). */
  accountReference: string;
  messageHash: string;
  normalizedText: string;
}

export function hashRawMessage(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

/**
 * Parses Kenyan M-Pesa confirmation SMS formats (server-side wrapper that
 * also hashes the raw message for duplicate detection). The pure parsing lives
 * in `mpesa-parse.ts` so client components can use it too.
 */
export function parseMpesaMessage(rawMessage: string): ParsedMpesaMessage {
  const text = (rawMessage ?? "").trim();
  return { ...parseMpesaSms(text), messageHash: hashRawMessage(text) };
}
