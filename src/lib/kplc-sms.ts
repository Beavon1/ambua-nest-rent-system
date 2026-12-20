/**
 * KPLC monthly bill SMS / notice parser — pure text extraction, no network.
 *
 * The product deliberately does NOT scrape KPLC portals (unauthorized access,
 * brittle, and a security liability). Instead the caretaker pastes the monthly
 * bill message KPLC itself sends, and this parser auto-fills:
 *
 *   • KPLC account number
 *   • meter number (when present)
 *   • previous / current readings (when present)
 *   • bill total
 *   • due date
 *   • billing period (when the message names the month)
 *
 * Every field is best-effort: KPLC wording varies by message generation, so
 * each extraction is an independent regex and anything not found comes back
 * `null` for the office to complete by hand. Nothing is ever guessed into a
 * number the parser did not actually see.
 */

export interface ParsedKplcBill {
  accountNo: string;
  meterNo: string;
  prevReading: number | null;
  currReading: number | null;
  billTotal: number | null;
  /** `YYYY-MM-DD` when a due date was found. */
  dueDate: string | null;
  /** `YYYY-MM` when the message names the billed month. */
  billingPeriod: string | null;
  /** Which fields were found — lets the UI highlight what was auto-filled. */
  found: {
    accountNo: boolean;
    meterNo: boolean;
    readings: boolean;
    billTotal: boolean;
    dueDate: boolean;
    billingPeriod: boolean;
  };
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function parseAmount(raw: string | undefined): number | null {
  if (!raw) return null;
  const value = Number(raw.replace(/,/g, ""));
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : null;
}

function parseReading(raw: string | undefined): number | null {
  if (!raw) return null;
  const value = Number(raw.replace(/,/g, ""));
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** `20/01/2027`, `20-01-27`, `2027-01-20` → ISO date, else null. */
function parseDueDate(text: string): string | null {
  const dmy = text.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})\b/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  // "20 January 2027" / "20th Jan 2027"
  const named = text.match(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{4})\b/
  );
  if (named) {
    const month = MONTHS[named[2].toLowerCase().slice(0, 9)];
    if (month) {
      const year = Number(named[3]);
      return `${year}-${String(month).padStart(2, "0")}-${named[1].padStart(2, "0")}`;
    }
  }
  return null;
}

/** "December 2026" / "Dec 2026" / "2026-12" → `YYYY-MM`, else null. */
function parseBillingPeriod(text: string): string | null {
  const iso = text.match(/\b(20\d{2})-(0[1-9]|1[0-2])\b/);
  if (iso) return `${iso[1]}-${iso[2]}`;
  const named = text.match(/\b([A-Za-z]+)\s+(20\d{2})\b/);
  if (named) {
    const month = MONTHS[named[1].toLowerCase()];
    if (month) return `${named[2]}-${String(month).padStart(2, "0")}`;
  }
  return null;
}

/**
 * Extracts the structured fields from a KPLC monthly bill message.
 * Never throws — a message with nothing recognisable returns empty strings
 * and all-null numbers so the caller can show "could not parse" honestly.
 */
export function parseKplcBillSms(rawMessage: string): ParsedKplcBill {
  const text = (rawMessage ?? "").trim().replace(/\s+/g, " ");

  // ---- account number -----------------------------------------------------
  let accountNo = "";
  const accountPatterns = [
    /\baccount\s*(?:no|number|#)?\s*[:#-]?\s*(\d{6,14})\b/i,
    /\bA\/C\s*(?:no\.?|number|#)?\s*[:#-]?\s*(\d{6,14})\b/i,
    /\bacct\s*(?:no\.?|number|#)?\s*[:#-]?\s*(\d{6,14})\b/i,
    /\baccount\s*number\s*is\s*(\d{6,14})\b/i,
  ];
  for (const pattern of accountPatterns) {
    const match = text.match(pattern);
    if (match) {
      accountNo = match[1];
      break;
    }
  }

  // ---- meter number -------------------------------------------------------
  let meterNo = "";
  const meterMatch = text.match(
    /\bmeter\s*(?:no|number|#)?\s*[:#-]?\s*(\d{6,16})\b/i
  );
  if (meterMatch) meterNo = meterMatch[1];

  // ---- readings -----------------------------------------------------------
  const prevMatch = text.match(
    /\bprev(?:ious)?[\s-]*(?:meter\s*)?read(?:ing)?s?\s*[:#-]?\s*([\d,]+(?:\.\d+)?)\b/i
  );
  const currMatch = text.match(
    /\bcurr(?:ent)?[\s-]*(?:meter\s*)?read(?:ing)?s?\s*[:#-]?\s*([\d,]+(?:\.\d+)?)\b/i
  );
  const prevReading = parseReading(prevMatch?.[1]);
  const currReading = parseReading(currMatch?.[1]);

  // ---- bill total ---------------------------------------------------------
  // Prefer an amount explicitly tied to the bill wording; fall back to the
  // first Ksh/KES amount in the message.
  let billTotal: number | null = null;
  const labelled = text.match(
    /\b(?:bill(?:ed)?|amount\s+due|total\s+(?:amount|due)|payable)\b[^0-9]{0,40}?(?:Kshs?\.?|KES)\s*([\d,]+(?:\.\d{1,2})?)/i
  );
  if (labelled) {
    billTotal = parseAmount(labelled[1]);
  }
  if (billTotal === null) {
    const anyAmount = text.match(
      /\b(?:Kshs?\.?|KES)\s*([\d,]+(?:\.\d{1,2})?)/i
    );
    if (anyAmount) billTotal = parseAmount(anyAmount[1]);
  }

  // ---- due date -----------------------------------------------------------
  // Only dates that sit in a due/pay-by window are trusted — a random date in
  // the message could be the SMS timestamp or the billing month.
  let dueDate: string | null = null;
  const dueWindow = text.match(
    /\b(?:due(?:\s*date)?|pay\s*by|on\s*or\s*before|before)\b[^.]{0,60}/i
  );
  if (dueWindow) dueDate = parseDueDate(dueWindow[0]);

  // ---- billing period -----------------------------------------------------
  const billingPeriod = parseBillingPeriod(text);

  return {
    accountNo,
    meterNo,
    prevReading,
    currReading,
    billTotal,
    dueDate,
    billingPeriod,
    found: {
      accountNo: Boolean(accountNo),
      meterNo: Boolean(meterNo),
      readings: prevReading !== null && currReading !== null,
      billTotal: billTotal !== null,
      dueDate: Boolean(dueDate),
      billingPeriod: Boolean(billingPeriod),
    },
  };
}

/** True when the message looks like a KPLC bill at all (cheap pre-check). */
export function looksLikeKplcSms(raw: string): boolean {
  const text = (raw ?? "").toLowerCase();
  return (
    text.includes("kplc") ||
    text.includes("kenya power") ||
    text.includes("token") ||
    /\bacct\b|\baccount\s*number\b/.test(text)
  );
}
