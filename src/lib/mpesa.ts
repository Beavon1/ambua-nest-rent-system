import crypto from "crypto";
import { getTodayISO, normalizeMpesaCode } from "./format";

export interface ParsedMpesaMessage {
  mpesaCode: string;
  amount: number;
  senderName: string;
  senderPhone: string;
  paymentDate: string;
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
 * Parses Kenyan M-Pesa confirmation SMS formats, e.g.:
 * "TD49K8M2PQ Confirmed. Ksh8,500.00 received from GRACE WANJIKU 0714228901 on 3/4/26 at 10:15 AM."
 * "SJK29L1P0M Confirmed. You have received Ksh 6,000.00 from KEVIN BARASA on 02/04/2026..."
 */
export function parseMpesaMessage(rawMessage: string): ParsedMpesaMessage {
  const text = (rawMessage ?? "").trim();
  const normalizedText = text.replace(/\s+/g, " ");
  const messageHash = hashRawMessage(text);

  // 1. Extract M-Pesa transaction code (usually leading 10-char alphanumeric before "Confirmed" or standalone 9-12 uppercase alnum with digits)
  let mpesaCode = "";
  const confirmedMatch = normalizedText.match(
    /\b([A-Z0-9]{8,12})\s+Confirmed\b/i
  );
  if (confirmedMatch) {
    mpesaCode = normalizeMpesaCode(confirmedMatch[1]);
  } else {
    const codeMatch = normalizedText.match(
      /\b([A-Z]{2,4}[A-Z0-9]{5,9})\b/
    );
    if (codeMatch && /\d/.test(codeMatch[1])) {
      mpesaCode = normalizeMpesaCode(codeMatch[1]);
    }
  }

  // 2. Extract amount (Ksh8,500.00 / KES 8,500 / Ksh. 7,000)
  let amount = 0;
  const amountMatch = normalizedText.match(
    /(?:Kshs?|KES)\.?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/i
  );
  if (amountMatch) {
    amount = Number(amountMatch[1].replace(/,/g, "")) || 0;
  }

  // 3. Extract sender name & phone
  let senderName = "";
  let senderPhone = "";
  const phoneMatch = normalizedText.match(/(?:\+?254|0)(?:7|1)\d{8}/);
  if (phoneMatch) {
    senderPhone = phoneMatch[0];
  }

  const fromMatch = normalizedText.match(
    /(?:from|by)\s+([A-Z][A-Za-z' .-]{2,45}?)(?:\s+(?:\+?254|0)(?:7|1)\d{8}|\s+on\s+|\s+for\s+|\.|,|$)/i
  );
  if (fromMatch) {
    senderName = fromMatch[1].trim();
  }

  // 4. Extract date (dd/mm/yy or dd/mm/yyyy or yyyy-mm-dd)
  let paymentDate = getTodayISO();
  const isoMatch = normalizedText.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    paymentDate = isoMatch[1];
  } else {
    const dmyMatch = normalizedText.match(
      /\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/
    );
    if (dmyMatch) {
      const day = dmyMatch[1].padStart(2, "0");
      const month = dmyMatch[2].padStart(2, "0");
      const year =
        dmyMatch[3].length === 2 ? `20${dmyMatch[3]}` : dmyMatch[3];
      if (Number(month) >= 1 && Number(month) <= 12 && Number(day) <= 31) {
        paymentDate = `${year}-${month}-${day}`;
      }
    }
  }

  // 5. Extract the account / unit reference the payer entered.
  //    "for account BENOM01", "Account: KOKWAS-3", "Acc No 04"
  let accountReference = "";
  const labelled = normalizedText.match(
    /\bacc(?:ount)?\.?\s*(?:no\.?|number|ref\.?)?\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9/_.-]{1,31})/i
  );
  if (labelled) {
    accountReference = labelled[1];
  } else {
    const forRef = normalizedText.match(
      /\bfor\s+(?:account\s+)?([A-Za-z0-9][A-Za-z0-9/_.-]{1,31})\b/i
    );
    // Only trust it when it looks like a reference (contains a digit).
    if (forRef && /\d/.test(forRef[1])) {
      accountReference = forRef[1];
    }
  }

  return {
    mpesaCode,
    amount,
    senderName,
    senderPhone,
    paymentDate,
    billingPeriod: paymentDate.slice(0, 7),
    accountReference,
    messageHash,
    normalizedText,
  };
}
