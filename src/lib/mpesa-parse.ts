/**
 * Client-safe M-Pesa confirmation SMS parser (no Node-only imports, so the
 * payment entry modal can prefill fields the moment a message is pasted).
 *
 * Handles, e.g.:
 *  "ULAGY56QOU Confirmed. Ksh5,000.00 received from JANE WANJIKU 0714228901 on 10/12/26 at 2:15 PM. ..."
 *  "ULAGY56QOU Confirmed. Ksh1,200.00 sent to JOHN DOE 0722000111 on 10/12/26 at 11:05 AM. ..."
 *
 * M-Pesa dates are D/M/YY and times are 12-hour with AM/PM. Times are Kenyan
 * (EAT, UTC+3) so the exact instant is built with a +03:00 offset.
 */
import { getTodayISO, normalizeMpesaCode } from "./format";

export interface ParsedMpesaSms {
  mpesaCode: string;
  amount: number;
  senderName: string;
  senderPhone: string;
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

/** Converts a 12-hour clock reading to 24-hour hours. Returns -1 if invalid. */
export function to24Hour(hour: number, meridiem: string): number {
  if (hour < 1 || hour > 12) return -1;
  const isPm = meridiem.toUpperCase() === "PM";
  if (hour === 12) return isPm ? 12 : 0;
  return isPm ? hour + 12 : hour;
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

  // 1. Transaction code: 8–12 alnum right before "Confirmed", else a
  //    standalone uppercase token that mixes letters and digits.
  let mpesaCode = "";
  const confirmedMatch = normalizedText.match(/\b([A-Z0-9]{8,12})\s+Confirmed\b/i);
  if (confirmedMatch) {
    mpesaCode = normalizeMpesaCode(confirmedMatch[1]);
  } else {
    const codeMatch = normalizedText.match(/\b([A-Z]{2,4}[A-Z0-9]{5,9})\b/);
    if (codeMatch && /\d/.test(codeMatch[1])) {
      mpesaCode = normalizeMpesaCode(codeMatch[1]);
    }
  }

  // 2. Amount (Ksh8,500.00 / KES 8,500 / Ksh. 7,000)
  let amount = 0;
  const amountMatch = normalizedText.match(
    /(?:Kshs?|KES)\.?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/i
  );
  if (amountMatch) {
    amount = Number(amountMatch[1].replace(/,/g, "")) || 0;
  }

  // 3. Payer name & phone ("received from" = money in; "sent to" = money out)
  let senderName = "";
  let senderPhone = "";
  const phoneMatch = normalizedText.match(/(?:\+?254|0)(?:7|1)\d{8}/);
  if (phoneMatch) senderPhone = phoneMatch[0];

  const nameStop = /(?:\s+(?:\+?254|0)(?:7|1)\d{8}|\s+on\s+|\s+for\s+|\.|,|$)/.source;
  const fromMatch = normalizedText.match(
    new RegExp(`\\b(?:received\\s+from|from|by|sent\\s+to|paid\\s+to|to)\\s+([A-Z][A-Za-z' .-]{2,45}?)${nameStop}`, "i")
  );
  if (fromMatch) senderName = fromMatch[1].trim();

  // 4. Date (D/M/YY or D/M/YYYY, or ISO) and 5. time (12-hour AM/PM)
  let paymentDate = getTodayISO();
  const isoMatch = normalizedText.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    paymentDate = isoMatch[1];
  } else {
    const dmyMatch = normalizedText.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/);
    if (dmyMatch) {
      const day = dmyMatch[1].padStart(2, "0");
      const month = dmyMatch[2].padStart(2, "0");
      const year = dmyMatch[3].length === 2 ? `20${dmyMatch[3]}` : dmyMatch[3];
      if (Number(month) >= 1 && Number(month) <= 12 && Number(day) <= 31) {
        paymentDate = `${year}-${month}-${day}`;
      }
    }
  }

  let paymentTime = "";
  const timeMatch = normalizedText.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]\.?M\.?)\b/i);
  if (timeMatch) {
    const hour24 = to24Hour(Number(timeMatch[1]), timeMatch[3].replace(/\./g, ""));
    const minute = Number(timeMatch[2]);
    if (hour24 >= 0 && minute < 60) {
      paymentTime = `${String(hour24).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    }
  }
  const paymentDateTime = kenyaDateTimeToIso(paymentDate, paymentTime);

  // 6. Account / unit reference the payer typed
  let accountReference = "";
  const labelled = normalizedText.match(
    /\bacc(?:ount)?\.?\s*(?:no\.?|number|ref\.?)?\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9/_.-]{1,31})/i
  );
  if (labelled) {
    accountReference = labelled[1];
  } else {
    const forRef = normalizedText.match(/\bfor\s+(?:account\s+)?([A-Za-z0-9][A-Za-z0-9/_.-]{1,31})\b/i);
    if (forRef && /\d/.test(forRef[1])) accountReference = forRef[1];
  }

  return {
    mpesaCode,
    amount,
    senderName,
    senderPhone,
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
