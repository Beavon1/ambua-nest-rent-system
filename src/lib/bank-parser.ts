import { hashRawMessage } from "./mpesa";
import { getTodayISO, normalizeMpesaCode } from "./format";

export interface ParsedBankMessage {
  bankName: string;
  extractedAmount: number;
  extractedRef: string;
  extractedDate: string;
  extractedSender: string;
  messageHash: string;
}

const KNOWN_BANKS = [
  "Equity Bank",
  "Equity",
  "KCB",
  "Co-operative Bank",
  "Co-op Bank",
  "NCBA",
  "Absa",
  "Family Bank",
  "Stanbic",
  "I&M Bank",
  "DTB",
  "Sidian",
  "Standard Chartered",
  "M-Pesa",
];

/**
 * Parses Kenyan landlord bank credit alert SMS / statements, e.g.:
 * "Equity Bank: Confirmed. KES 8,500.00 credited to A/C 0140... Ref TD42K9M1PQ from GRACE WANJIKU on 03/04/2026."
 * "KCB Alert: Your account has been credited with Ksh 17,000.00 Ref: EQB-904821 on 2026-04-05."
 */
export function parseBankMessage(rawMessage: string): ParsedBankMessage {
  const text = (rawMessage ?? "").trim().replace(/\s+/g, " ");
  const messageHash = hashRawMessage(text);

  let bankName = "Bank Alert";
  for (const bank of KNOWN_BANKS) {
    if (text.toLowerCase().includes(bank.toLowerCase())) {
      bankName = bank;
      break;
    }
  }

  // Extract Amount
  let extractedAmount = 0;
  const amtMatch = text.match(
    /(?:KES|Kshs?|Shs?)\.?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/i
  );
  if (amtMatch) {
    extractedAmount = Number(amtMatch[1].replace(/,/g, "")) || 0;
  }

  // Extract Reference / M-Pesa Code
  let extractedRef = "";
  const refLabelMatch = text.match(
    /(?:Ref(?:erence)?|Code|Txn|MPESA|M-Pesa|Receipt)[:\s#-]*([A-Z0-9-]{6,20})/i
  );
  if (refLabelMatch) {
    extractedRef = normalizeMpesaCode(refLabelMatch[1]);
  } else {
    // Fallback to M-Pesa style 10-char code
    const codeMatch = text.match(/\b([A-Z]{2,3}[A-Z0-9]{6,9})\b/);
    if (codeMatch && /\d/.test(codeMatch[1])) {
      extractedRef = normalizeMpesaCode(codeMatch[1]);
    }
  }

  // Extract Date
  let extractedDate = getTodayISO();
  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    extractedDate = isoMatch[1];
  } else {
    const dmyMatch = text.match(/\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})\b/);
    if (dmyMatch) {
      const day = dmyMatch[1].padStart(2, "0");
      const month = dmyMatch[2].padStart(2, "0");
      const year =
        dmyMatch[3].length === 2 ? `20${dmyMatch[3]}` : dmyMatch[3];
      if (Number(month) >= 1 && Number(month) <= 12 && Number(day) <= 31) {
        extractedDate = `${year}-${month}-${day}`;
      }
    }
  }

  // Extract Sender / Narration
  let extractedSender = "";
  const fromMatch = text.match(
    /(?:from|by|narration[:\s]+)\s*([A-Za-z][A-Za-z0-9' .-]{2,45}?)(?:\s+on\s+|\s+Ref|\s+A\/C|\.|,|$)/i
  );
  if (fromMatch) {
    extractedSender = fromMatch[1].trim();
  }

  return {
    bankName,
    extractedAmount,
    extractedRef,
    extractedDate,
    extractedSender,
    messageHash,
  };
}
