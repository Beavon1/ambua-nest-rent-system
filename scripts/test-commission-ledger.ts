/**
 * Commission ledger tests — `npm run test:commissions`.
 * Pure logic only (no database): COMMISSION_DUE / COMMISSION_RECEIVED balance,
 * settlement only on full cover, part-payment and overpayment review flags,
 * replay detection, landlord/property hints and agency/plot scoping.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMpesaMessage, hashRawMessage } from "../src/lib/mpesa";
import {
  COMMISSION_DUE,
  COMMISSION_RECEIVED,
  commissionBalance,
  countableReceipts,
  detectReplay,
  directionOf,
  hintReviewReasons,
  matchMessageHints,
  receiptMatchStatus,
  type ReceiptFact,
} from "../src/lib/commission-balance";

const AGENCY = "agency-ambua";
const OTHER_AGENCY = "agency-other";
const PLOT = "plot-a1";
const PERIOD = "2026-11";
const OWN = ["Ambua Nest Realty", "Beavon Atambo"];

// A landlord pays the agency's Till for the commission on plot A1.
const LANDLORD_PROOF =
  "ULAGY56QOU Confirmed. Ksh12,000.00 received from BENEDICT NYATANGI 0714228901 on 10/12/26 at 2:15 PM. New M-PESA balance is Ksh9,100.00. Transaction cost, Ksh0.00.";
const PARTIAL_PROOF =
  "UPQ7ZT3LMN Confirmed. Ksh5,000.00 received from BENEDICT NYATANGI 0714228901 on 11/12/26 at 9:05 AM. New M-PESA balance is Ksh4,100.00.";
const BALANCE_PROOF =
  "UPQ8AA9BCD Confirmed. Ksh7,000.00 received from BENEDICT NYATANGI 0714228901 on 12/12/26 at 4:40 PM. New M-PESA balance is Ksh1,100.00.";

test("direction comes from the entry type, not from who the counterparty is", () => {
  assert.equal(directionOf(COMMISSION_DUE), "LANDLORD_OWES_AGENCY");
  assert.equal(directionOf(COMMISSION_RECEIVED), "AGENCY_CREDIT");
});

test("(a) landlord with an open commission is owed money, not credit-only", () => {
  // A landlord with a commission due and no receipts yet is OPEN. The balance is
  // never treated as zero or credit just because the plot is landlord-collected.
  const open = commissionBalance({ due: 12000, receipts: [] });
  assert.equal(open.status, "OPEN");
  assert.equal(open.outstanding, 12000);
  assert.equal(open.settled, false);
  assert.equal(open.needsReview, false);

  // A month that owes nothing stays out of settlement and only flags money that arrives.
  const nothing = commissionBalance({ due: 0, receipts: [] });
  assert.equal(nothing.status, "NOTHING_DUE");
  assert.equal(nothing.settled, false);
  assert.equal(nothing.needsReview, false);
  assert.equal(commissionBalance({ due: 0, receipts: [{ amount: 500 }] }).needsReview, true);
});

test("(a) landlord with open commission + pasted payment message settles the month", () => {
  const parsed = parseMpesaMessage(LANDLORD_PROOF);
  assert.equal(parsed.mpesaCode, "ULAGY56QOU");
  assert.equal(parsed.amount, 12000);

  const hints = matchMessageHints({
    parsed,
    landlordName: "Benedict Nyatangi",
    plotName: "Plot A1",
    plotId: PLOT,
    ownNames: OWN,
  });
  assert.equal(hints.landlordMatch, true);
  assert.equal(hints.landlordHint, "BENEDICT NYATANGI");
  assert.deepEqual(hintReviewReasons(hints), []);

  assert.equal(receiptMatchStatus({ due: 12000, priorReceived: 0, amount: 12000 }), "matched");
  const settled = commissionBalance({ due: 12000, receipts: [{ amount: 12000 }] });
  assert.equal(settled.status, "SETTLED");
  assert.equal(settled.settled, true);
  assert.equal(settled.needsReview, false);
  assert.equal(settled.outstanding, 0);
});

test("(a) a payer who is the agency's own Till holder is not used as the landlord hint", () => {
  const parsed = parseMpesaMessage(
    "UPQ9BB1CDE Confirmed. Ksh12,000.00 paid to BEAVON ATAMBO on 12/12/26 at 4:40 PM."
  );
  const hints = matchMessageHints({
    parsed,
    landlordName: "Benedict Nyatangi",
    plotName: "Plot A1",
    plotId: PLOT,
    ownNames: OWN,
  });
  assert.equal(hints.landlordHint, "");
});

test("(b) partial commission payment stays open and is flagged for review", () => {
  const first = commissionBalance({ due: 12000, receipts: [{ amount: 5000 }] });
  assert.equal(first.status, "PARTIAL");
  assert.equal(first.outstanding, 7000);
  assert.equal(first.settled, false, "a part payment must not settle the invoice");
  assert.equal(first.needsReview, true);
  assert.equal(receiptMatchStatus({ due: 12000, priorReceived: 0, amount: 5000 }), "partial");

  // The balance clears once matched receipts cover the amount.
  const cleared = commissionBalance({ due: 12000, receipts: [{ amount: 5000 }, { amount: 7000 }] });
  assert.equal(cleared.status, "SETTLED");
  assert.equal(cleared.settled, true);
  assert.equal(cleared.needsReview, false);
  assert.equal(receiptMatchStatus({ due: 12000, priorReceived: 5000, amount: 7000 }), "matched");

  // One cent short is still short: money is matched to the cent.
  const oneCentShort = commissionBalance({ due: 12000, receipts: [{ amount: 11999.99 }] });
  assert.equal(oneCentShort.status, "PARTIAL");
  assert.equal(oneCentShort.outstanding, 0.01);
});

test("(b) overpayment is flagged for review and not silently closed", () => {
  const over = commissionBalance({ due: 12000, receipts: [{ amount: 12000 }, { amount: 500 }] });
  assert.equal(over.status, "OVERPAID");
  assert.equal(over.overpaid, 500);
  assert.equal(over.needsReview, true);
  assert.equal(over.settled, true, "the amount due is covered; the excess needs a human look");
  assert.equal(receiptMatchStatus({ due: 12000, priorReceived: 12000, amount: 500 }), "overpaid");
});

test("(b) a part-paid proof that names another person or property is flagged", () => {
  const parsed = parseMpesaMessage(PARTIAL_PROOF);
  const hints = matchMessageHints({
    parsed,
    landlordName: "Grace Wambui",
    plotName: "Plot A1",
    plotId: PLOT,
    ownNames: OWN,
  });
  assert.equal(hints.landlordMatch, false);
  assert.match(hintReviewReasons(hints).join(" "), /not the landlord on this plot/);

  const withAccount = parseMpesaMessage(
    "UPQ7ZT3LMN Confirmed. Ksh1,200.00 sent to BENEDICT NYATANGI for account A2 on 11/12/26 at 9:05 AM."
  );
  const propertyHints = matchMessageHints({
    parsed: withAccount,
    landlordName: "Benedict Nyatangi",
    plotName: "Plot A1",
    plotId: PLOT,
    ownNames: OWN,
  });
  assert.equal(propertyHints.propertyHint, "A2");
  assert.equal(propertyHints.propertyMatch, false);
});

test("(c) duplicate paste replay is detected by code and by message hash", () => {
  const stored = [{ mpesaCode: "ULAGY56QOU", messageHash: hashRawMessage(LANDLORD_PROOF) }];

  // The same message pasted again, with different spacing and case.
  const replay = detectReplay({
    mpesaCode: "ULAGY56QOU",
    messageHash: hashRawMessage(`  ${LANDLORD_PROOF.toUpperCase().replace(/ /g, "   ")} `),
    existing: stored,
  });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.reason, "same_code");

  // Same message text under a code that was mistyped at intake.
  const hashOnly = detectReplay({
    mpesaCode: "ULAGY56QOO",
    messageHash: hashRawMessage(LANDLORD_PROOF),
    existing: stored,
  });
  assert.equal(hashOnly.duplicate, true);
  assert.equal(hashOnly.reason, "same_message");

  const fresh = detectReplay({
    mpesaCode: "UPQ7ZT3LMN",
    messageHash: hashRawMessage(PARTIAL_PROOF),
    existing: stored,
  });
  assert.equal(fresh.duplicate, false);
});

test("(c) a replayed receipt never counts twice toward the balance", () => {
  const receipts: ReceiptFact[] = [
    { agencyId: AGENCY, plotId: PLOT, billingPeriod: PERIOD, mpesaCode: "UPQ7ZT3LMN", amount: 5000, entryType: COMMISSION_RECEIVED, matchStatus: "partial" },
    // Refused replays are stored as "duplicate" and must not count.
    { agencyId: AGENCY, plotId: PLOT, billingPeriod: PERIOD, mpesaCode: "UPQ7ZT3LMN", amount: 5000, entryType: COMMISSION_RECEIVED, matchStatus: "duplicate" },
  ];
  const counted = countableReceipts(receipts, { agencyId: AGENCY, plotId: PLOT, billingPeriod: PERIOD });
  assert.equal(counted.length, 1);
  const balance = commissionBalance({ due: 12000, receipts: counted });
  assert.equal(balance.receivedAmount, 5000);
  assert.equal(balance.status, "PARTIAL");
});

test("scoping: receipts from another agency or plot never count (anti-IDOR)", () => {
  const rows: ReceiptFact[] = [
    { agencyId: AGENCY, plotId: PLOT, billingPeriod: PERIOD, mpesaCode: "A1", amount: 4000 },
    // Same plot id, but a different agency: must not be read.
    { agencyId: OTHER_AGENCY, plotId: PLOT, billingPeriod: PERIOD, mpesaCode: "B1", amount: 8000 },
    // Same agency, different plot.
    { agencyId: AGENCY, plotId: "plot-b2", billingPeriod: PERIOD, mpesaCode: "A2", amount: 8000 },
    // Same agency and plot, different month.
    { agencyId: AGENCY, plotId: PLOT, billingPeriod: "2026-10", mpesaCode: "A3", amount: 8000 },
    // Legacy-style rows with no entry type default to COMMISSION_RECEIVED.
    { agencyId: AGENCY, plotId: PLOT, billingPeriod: PERIOD, mpesaCode: "A4", amount: 8000, entryType: COMMISSION_DUE },
  ];
  const counted = countableReceipts(rows, { agencyId: AGENCY, plotId: PLOT, billingPeriod: PERIOD });
  assert.deepEqual(counted.map((row) => row.mpesaCode), ["A1"]);
});

test("the paste preview extracts code, amount and hints from the verbatim message", () => {
  const parsed = parseMpesaMessage(LANDLORD_PROOF);
  assert.equal(parsed.mpesaCode, "ULAGY56QOU");
  assert.equal(parsed.amount, 12000);
  assert.equal(parsed.senderName, "BENEDICT NYATANGI");
  assert.equal(parsed.messageHash, hashRawMessage(LANDLORD_PROOF));
  assert.equal(commissionBalance({ due: 12000, receipts: [{ amount: 7000 }] }).outstanding, 5000);

  // Part payments of 5,000 and then the 7,000 balance settle the month.
  const balance = parseMpesaMessage(BALANCE_PROOF);
  assert.equal(balance.amount, 7000);
  const settled = commissionBalance({
    due: 12000,
    receipts: [{ amount: parseMpesaMessage(PARTIAL_PROOF).amount }, { amount: balance.amount }],
  });
  assert.equal(settled.status, "SETTLED");
});
