/**
 * Client-safe M-Pesa confirmation SMS parser (no Node-only imports, so the
 * payment entry modal can prefill fields the moment a message is pasted).
 *
 * Handles, e.g.:
 *  "ULAGY56QOU Confirmed. Ksh5,000.00 received from JANE WANJIKU 0714228901 on 10/12/26 at 2:15 PM. ..."
 *  "ULAGY56QOU Confirmed. Ksh1,200.00 sent to JOHN DOE 0722000111 on 10/12/26 at 11:05 AM. ..."
 *  "Dear RACHEL, you have deposited KES 7000.00 on 23-12-2026 at 19:30:06PM into
 *   BENOM ENTERPRISES account. REF: ULNEV74602"
 *
 * Dates are day-first (D/M/YY or DD-MM-YYYY). Times are usually 12-hour with
 * AM/PM, but some banks send a 24-hour clock with "PM" after it. Times are Kenyan
 * (EAT, UTC+3) so the exact instant is built with a +03:00 offset.
 */
import { getTodayISO, normalizeMpesaCode } from "./format";

export interface ParsedMpesaSms {
  mpesaCode: string;
  amount: number;
  senderName: string;
  senderPhone: string;
  /** Who the message greets ("Dear RACHEL"), or "". */
  greetingName: string;
  /** Account the money went into ("into BENOM ENTERPRISES account"), or "". */
  receivingAccount: string;
  /** True when the date was read from the message, not defaulted to today. */
  dateFound: boolean;
  /** YYYY-MM-DD (Kenyan calendar). */
  paymentDate: string;
  /** 24-hour HH:MM, or "" when the SMS carries no time. */
  paymentTime: string;
  /** Exact instant as ISO-8601 with +03:00 offset, or "" when no time. */
  paymentDateTime: string;
  billingPeriod: string;
  accountReference: string;
  normalizedText: string;
}

/**
 * Converts a clock reading to 24-hour hours. Hours that can only be 24-hour
 * (0 and 13 to 23) are kept, so "19:30PM" is 19:30. Returns -1 if invalid.
 */
export function to24Hour(hour: number, meridiem: string): number {
  if (hour === 0 || (hour > 12 && hour < 24)) return hour;
  if (hour < 1 || hour > 12) return -1;
  if (!meridiem) return hour;
  const isPm = meridiem.toUpperCase() === "PM";
  if (hour === 12) return isPm ? 12 : 0;
  return isPm ? hour + 12 : hour;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Amounts after these words are balances and charges, not the payment. */
const NOT_THE_PAYMENT = /\b(?:balance|cost|charges?|fee|limit|transact)\b[^.]*$/i;

/**
 * The amount paid, from any Kenyan money notation: "Ksh7,000.00", "KES 7000.00",
 * "Ksh. 7,000", "7,000 KES". Balances and transaction costs are skipped when
 * the message has another amount. Returns 0 when there is none.
 */
export function parseSmsAmount(rawText: string): number {
  const text = (rawText ?? "").replace(/\s+/g, " ");
  const toNumber = (digits: string) => Number(digits.replace(/,/g, "")) || 0;
  let fallback = 0;
  for (const match of text.matchAll(
    /(?:Kshs?|KES|\bShs?)\s*[.:]?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi
  )) {
    const value = toNumber(match[1]);
    if (value <= 0) continue;
    if (!NOT_THE_PAYMENT.test(text.slice(Math.max(0, match.index - 40), match.index))) return value;
    fallback ||= value;
  }
  if (fallback) return fallback;
  const trailing = text.match(/\b([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:Kshs?|KES|\/=)/i);
  return trailing ? toNumber(trailing[1]) : 0;
}

/** Day-first date in the message as YYYY-MM-DD, or "" when there is none. */
export function parseSmsDate(text: string): string {
  const build = (year: string, month: number, day: number) => {
    const fullYear = year.length === 2 ? `20${year}` : year;
    const date = new Date(Date.UTC(Number(fullYear), month - 1, day));
    // Rejects dates that roll over, such as 31/02.
    if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
    return date.toISOString().slice(0, 10);
  };
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})(?!\d)/);
  if (iso) return build(iso[1], Number(iso[2]), Number(iso[3]));
  const dmy = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\b/);
  if (dmy) return build(dmy[3], Number(dmy[2]), Number(dmy[1]));
  const named = text.match(/\b(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ ,-]+(\d{4}|\d{2})\b/);
  const month = named ? MONTHS.indexOf(named[2].toLowerCase()) + 1 : 0;
  return named && month > 0 ? build(named[3], month, Number(named[1])) : "";
}

/** Transaction code: before "Confirmed", after "REF:", or a lone mixed token. */
export function parseSmsCode(text: string): string {
  const confirmed = text.match(/\b([A-Z0-9]{8,12})\s+Confirmed\b/i);
  if (confirmed) return normalizeMpesaCode(confirmed[1]);
  const labelled = text.matchAll(
    /\b(?:Ref(?:erence)?|Receipt|Txn|Transaction|Trans|Code)\.?\s*(?:No\.?|Number|ID|Code)?\s*[:#.-]?\s*([A-Z0-9]{8,12})\b/gi
  );
  const tokens = text.matchAll(/\b([A-Z]{2,4}[A-Z0-9]{5,9})\b/g);
  for (const match of [...labelled, ...tokens]) {
    // Words have no digit ("ENTERPRISES"); account and phone numbers no letter.
    if (/\d/.test(match[1]) && /[A-Z]/i.test(match[1])) return normalizeMpesaCode(match[1]);
  }
  return "";
}

/** Words that follow "from", "to" or "Dear" without being anyone's name. */
const NOT_A_NAME =
  /^(?:you|your|the|a|an|my|our|account|acc|acct|m-?pesa|paybill|till|bank|customer|sir|madam|member|tenant|client|landlord|subscriber|valued)\b/i;

function parseSmsNames(text: string): {
  senderName: string;
  greetingName: string;
  receivingAccount: string;
} {
  const receiving = text.match(
    /\b(?:into|to)\s+(?!your\b|the\b|my\b)([A-Z][A-Za-z0-9 &'.-]{1,60}?)\s+(?:account|acct|a\/c)\b/i
  );
  const receivingAccount = receiving ? receiving[1].trim() : "";

  const greeting = text.match(/\b(?:Dear|Hi|Hello|Habari)\s+([A-Za-z][A-Za-z'. -]{1,60})/i);
  const words: string[] = [];
  for (const word of greeting && !NOT_A_NAME.test(greeting[1]) ? greeting[1].split(" ") : []) {
    const clean = word.replace(/[^A-Za-z'-]/g, "");
    if (!/^[A-Z]/.test(clean) || NOT_A_NAME.test(clean)) break;
    if (/^(?:ksh?s?|kes|confirmed|has|have|we|this|payment|received?)$/i.test(clean)) break;
    words.push(clean);
    // "Dear RACHEL. You ..." ends at the full stop.
    if (/[.]$/.test(word) || words.length === 4) break;
  }
  const greetingName = words.join(" ");

  let senderName = "";
  for (const match of text.matchAll(
    /\b(?:received\s+from|from|by|sent\s+to|paid\s+to|to)\s+([A-Z][A-Za-z' .-]{1,45}?)(?=\s+[+\d]|\s+(?:on|for|at|via|into|ref|to|has|is|account|acct|a\/c)\b|[.,;:(]|$)/gi
  )) {
    const name = match[1].replace(/[\s.-]+$/, "").trim();
    if (name.length < 3 || NOT_A_NAME.test(name) || name === receivingAccount) continue;
    senderName = name;
    break;
  }
  // "Dear RACHEL, you have deposited ..." greets the payer. "Dear BENOM, you
  // have received ..." greets the payee, so it is not used as the sender.
  if (!senderName && greetingName && !/\b(?:received|credited)\b/i.test(text)) {
    senderName = greetingName;
  }
  return { senderName, greetingName, receivingAccount };
}

/** First Kenyan mobile number, spaces allowed, never part of a longer number. */
function parseSmsPhone(text: string): string {
  const match = text.match(/(?:^|[^\dA-Za-z])((?:\+?254|0)[ -]?[17](?:[ -]?\d){8})(?!\d)/);
  return match ? match[1].replace(/[ -]/g, "") : "";
}

/**
 * Builds the exact instant for a Kenyan local date + time.
 * `timeHHMM` is 24-hour "HH:MM". Returns "" when either part is missing.
 */
export function kenyaDateTimeToIso(dateISO: string, timeHHMM: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return "";
  if (!/^\d{2}:\d{2}$/.test(timeHHMM)) return "";
  return `${dateISO}T${timeHHMM}:00+03:00`;
}

export function parseMpesaSms(rawMessage: string): ParsedMpesaSms {
  const text = (rawMessage ?? "").trim();
  const normalizedText = text.replace(/\s+/g, " ");

  const mpesaCode = parseSmsCode(normalizedText);
  const amount = parseSmsAmount(normalizedText);
  const senderPhone = parseSmsPhone(normalizedText);
  const { senderName, greetingName, receivingAccount } = parseSmsNames(normalizedText);
  const foundDate = parseSmsDate(normalizedText);
  const paymentDate = foundDate || getTodayISO();

  let paymentTime = "";
  const timeMatch = normalizedText.match(
    /\b(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*([AP])\.?M\b)?/i
  );
  if (timeMatch) {
    const hour24 = to24Hour(Number(timeMatch[1]), timeMatch[3] ? `${timeMatch[3]}M` : "");
    const minute = Number(timeMatch[2]);
    if (hour24 >= 0 && minute < 60) {
      paymentTime = `${String(hour24).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    }
  }
  const paymentDateTime = kenyaDateTimeToIso(paymentDate, paymentTime);

  // Account / unit reference the payer typed
  let accountReference = "";
  for (const labelled of normalizedText.matchAll(
    /\bacc(?:oun)?t?\b\.?\s*(?:no\.?|number|ref\.?)?\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9/_.-]{0,31})/gi
  )) {
    const value = labelled[1].replace(/[.-]+$/, "");
    // "account. REF: <code>" and "account balance is ..." name no unit.
    if (normalizeMpesaCode(value) === mpesaCode) continue;
    if (/^(?:ref|reference|balance|bal|is|has|was|on|at|with|and|for|from|by|confirmed|new)$/i.test(value)) {
      continue;
    }
    accountReference = value;
    break;
  }
  if (!accountReference) {
    const forRef = normalizedText.match(/\bfor\s+(?:account\s+)?([A-Za-z0-9][A-Za-z0-9/_.-]{1,31})\b/i);
    if (forRef && /\d/.test(forRef[1])) accountReference = forRef[1];
  }

  return {
    mpesaCode,
    amount,
    senderName,
    senderPhone,
    greetingName,
    receivingAccount,
    dateFound: foundDate !== "",
    paymentDate,
    paymentTime,
    paymentDateTime,
    billingPeriod: paymentDate.slice(0, 7),
    accountReference,
    normalizedText,
  };
}

/** Extra receipt facts stored as JSON in payments.stage_receipt_json. */
export interface MpesaTransactionMeta {
  rawSms: string;
  transactionTime: string;
  transactionAt: string;
  payerName: string;
  payerPhone: string;
}

export function encodeTransactionMeta(meta: Partial<MpesaTransactionMeta>): string {
  const clean: MpesaTransactionMeta = {
    rawSms: (meta.rawSms ?? "").slice(0, 2000),
    transactionTime: meta.transactionTime ?? "",
    transactionAt: meta.transactionAt ?? "",
    payerName: (meta.payerName ?? "").slice(0, 80),
    payerPhone: (meta.payerPhone ?? "").slice(0, 20),
  };
  if (!clean.rawSms && !clean.transactionAt && !clean.transactionTime && !clean.payerName) {
    return "{}";
  }
  return JSON.stringify({ mpesaTransaction: clean });
}

export function decodeTransactionMeta(json: string | null | undefined): MpesaTransactionMeta {
  const empty: MpesaTransactionMeta = {
    rawSms: "",
    transactionTime: "",
    transactionAt: "",
    payerName: "",
    payerPhone: "",
  };
  if (!json) return empty;
  try {
    const parsed = JSON.parse(json) as { mpesaTransaction?: Partial<MpesaTransactionMeta> };
    const m = parsed?.mpesaTransaction;
    if (!m) return empty;
    return {
      rawSms: String(m.rawSms ?? ""),
      transactionTime: String(m.transactionTime ?? ""),
      transactionAt: String(m.transactionAt ?? ""),
      payerName: String(m.payerName ?? ""),
      payerPhone: String(m.payerPhone ?? ""),
    };
  } catch {
    return empty;
  }
}
