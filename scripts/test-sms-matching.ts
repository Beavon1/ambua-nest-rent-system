/**
 * Checks the M-Pesa SMS parser and the payer matcher. No database needed.
 * Run: npm run test:sms
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMpesaSms, parseSmsAmount } from "../src/lib/mpesa-parse";
import { parseBankMessage } from "../src/lib/bank-parser";
import { suggestPayers, type MatchTenant } from "../src/lib/payer-match";

const DEPOSIT =
  "Dear RACHEL, you have deposited KES 7000.00 on 23-12-2026 at 19:30:06PM into BENOM ENTERPRISES account. REF: ULNEV74602";

test("amounts in every notation", () => {
  const cases: Array<[string, number]> = [
    ["KES 7000.00", 7000],
    ["Ksh7,000.00", 7000],
    ["Ksh. 7,000", 7000],
    ["KES 7000", 7000],
    ["KES: 12500.50", 12500.5],
    ["Kshs 1,250,000.00", 1250000],
    ["KES 700", 700],
    ["Shs 850.", 850],
    ["7,000 KES", 7000],
    ["7000/=", 7000],
    ["Your balance is KES 12,000.00. You received KES 7000.00 today", 7000],
    ["Transaction cost, Ksh0.00. New M-PESA balance is Ksh450.00", 450],
    ["no money here", 0],
    ["paid in cash 500 yesterday", 0],
  ];
  for (const [text, amount] of cases) assert.equal(parseSmsAmount(text), amount, text);
});

test("bank deposit confirmation", () => {
  const parsed = parseMpesaSms(DEPOSIT);
  assert.equal(parsed.amount, 7000);
  assert.equal(parsed.mpesaCode, "ULNEV74602");
  assert.equal(parsed.paymentDate, "2026-12-23");
  assert.equal(parsed.paymentTime, "19:30");
  assert.equal(parsed.senderName, "RACHEL");
  assert.equal(parsed.receivingAccount, "BENOM ENTERPRISES");
  assert.equal(parsed.accountReference, "");
  const bank = parseBankMessage(DEPOSIT);
  assert.equal(bank.extractedAmount, 7000);
  assert.equal(bank.extractedRef, "ULNEV74602");
  assert.equal(bank.extractedDate, "2026-12-23");
});

test("standard M-Pesa confirmations still parse", () => {
  const received = parseMpesaSms(
    "ULAGY56QOU Confirmed. Ksh5,000.00 received from JANE WANJIKU 0714228901 on 10/12/26 at 2:15 PM. New M-PESA balance is Ksh9,100.00. Transaction cost, Ksh0.00."
  );
  assert.deepEqual(
    [received.mpesaCode, received.amount, received.senderName, received.senderPhone],
    ["ULAGY56QOU", 5000, "JANE WANJIKU", "0714228901"]
  );
  assert.deepEqual([received.paymentDate, received.paymentTime], ["2026-12-10", "14:15"]);

  const paybill = parseMpesaSms(
    "ULAGY56QOU Confirmed. Ksh1,200.00 sent to BENOM ENTERPRISES for account C2 on 10/12/26 at 11:05 AM New M-PESA balance is Ksh90.00."
  );
  assert.equal(paybill.accountReference, "C2");
  assert.equal(paybill.senderName, "BENOM ENTERPRISES");

  const payee = parseMpesaSms(
    "Dear BENOM, you have received KES 8500 from +254 714 228 901 GRACE on 1/2/26. Ref UAB12CD34E"
  );
  assert.equal(payee.senderPhone, "+254714228901");
  assert.equal(payee.senderName, "");
  assert.equal(payee.greetingName, "BENOM");
});

test("nothing is invented", () => {
  const parsed = parseMpesaSms("Dear customer, your account 01401234567890 balance is low on 31/02/26");
  assert.equal(parsed.senderPhone, "");
  assert.equal(parsed.senderName, "");
  assert.equal(parsed.amount, 0);
  assert.equal(parsed.dateFound, false);
  assert.equal(parsed.mpesaCode, "");
});

const tenant = (id: string, fullName: string, phone: string, unitNumber: string): MatchTenant => ({
  id,
  fullName,
  phone,
  unitNumber,
  status: "active",
});
const TENANTS = [
  tenant("t1", "Rachel Chebet", "+254711000001", "C2"),
  tenant("t2", "Jane Wanjiku", "0714228901", "C3"),
  tenant("t3", "Peter Otieno", "0722000003", "C2"),
  tenant("t4", "Rachel Moraa", "0722000004", "D1"),
  { ...tenant("t5", "Mary Achieng", "0722000005", "D2"), status: "vacated" },
];
const payer = (senderName = "", senderPhone = "", accountReference = "") => ({
  senderName,
  senderPhone,
  accountReference,
});

test("payer matching", () => {
  const phone = suggestPayers(payer("SOMEONE ELSE", "+254714228901"), TENANTS, []);
  assert.deepEqual([phone[0].tenantId, phone[0].confidence, phone.length], ["t2", "high", 1]);

  const alias = suggestPayers(payer("MARY ATIENO", "0799000000"), TENANTS, [
    { payerLabel: "Mary", payerPhone: "254799000000", tenantId: "t3" },
  ]);
  assert.deepEqual([alias[0].tenantId, alias[0].confidence], ["t3", "high"]);

  // Unit C2 exists on two plots, so the reference alone cannot decide.
  const reference = suggestPayers(payer("", "", "C2"), TENANTS, []);
  assert.deepEqual(reference.map((s) => [s.tenantId, s.confidence]), [["t1", "low"], ["t3", "low"]]);

  // The phone narrows it down to one.
  const both = suggestPayers(payer("", "0722000003", "C2"), TENANTS, []);
  assert.deepEqual(both.map((s) => [s.tenantId, s.confidence]), [["t3", "high"]]);

  // Phone and reference point at different units: never selected on its own.
  const conflict = suggestPayers(payer("", "0714228901", "D1"), TENANTS, []);
  assert.ok(conflict.length === 2 && conflict.every((s) => s.confidence === "low"));

  // A first name is offered, never selected, and lists every tenant it fits.
  const first = suggestPayers(parseMpesaSms(DEPOSIT), TENANTS, []);
  assert.deepEqual(first.map((s) => [s.tenantId, s.confidence]), [["t1", "low"], ["t4", "low"]]);

  assert.deepEqual(suggestPayers(payer("MARY ACHIENG", "0722000005"), TENANTS, []), []);
});
