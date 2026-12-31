/**
 * Commission ledger tests — `npm run test:commissions`.
 *
 * Three groups:
 *   1. Pure rules (always run): COMMISSION_DUE / COMMISSION_RECEIVED balance,
 *      settlement only on full cover, part-payment and overpayment review
 *      flags, replay detection, landlord/property hints, agency/plot scoping.
 *   2. Migration state (always run, static): migration 0019 is numbered once,
 *      every commission_proofs column it adds is mirrored in the boot DDL and
 *      declared in the Drizzle schema.
 *   3. Database (runs only when COMMISSION_TEST_DATABASE_URL is set): the real
 *      bootstrap, then the real intake path. It is a separate variable on
 *      purpose, so these tests can never write to the production DATABASE_URL.
 *      Locally, a PGlite socket server works:
 *        COMMISSION_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres
 *      Start that server with maxConnections >= 10, because buildSettlements
 *      runs its queries in parallel.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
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

/* ------------------------------------------------------------------ 1. pure */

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
    // A COMMISSION_DUE row is never a receipt.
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

test("nothing-due month explains why, so the receipt is not a mystery", () => {
  const nothing = commissionBalance({ due: 0, receipts: [{ amount: 500 }] });
  assert.equal(nothing.needsReview, true);
  assert.match(nothing.reviewReasons.join(" "), /no commission is calculated/);
});

/* ---------------------------------------------------- 2. migration state */

const ROOT = process.cwd();
const readRepo = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

/** Columns 0019 adds to commission_proofs (the SQL file is the source of truth). */
function commissionMigrationColumns(): string[] {
  const sql = readRepo("drizzle/0019_commission_receipts.sql");
  return [
    ...sql.matchAll(/ALTER TABLE "commission_proofs" ADD COLUMN IF NOT EXISTS "(\w+)"/g),
  ].map((match) => match[1]);
}

/**
 * Prefixes that were already shipped twice on `main` before this guard existed.
 * Renaming a migration that production has already recorded would replay it
 * under a new name, so the known pair is tolerated explicitly and every other
 * prefix must still be unique.
 */
const HISTORICAL_PREFIX_CLASHES = new Set(["0024"]);

test("migrations: every numeric prefix is used by exactly one file", () => {
  const files = readdirSync(path.join(ROOT, "drizzle")).filter((name) =>
    /^\d{4}_.*\.sql$/.test(name)
  );
  const prefixes = files.map((name) => name.slice(0, 4));
  const duplicates = prefixes.filter(
    (prefix, index) =>
      prefixes.indexOf(prefix) !== index && !HISTORICAL_PREFIX_CLASHES.has(prefix)
  );
  assert.deepEqual(duplicates, []);
  // 0037 landed once, and it is the multi-tenant WhatsApp channel table.
  assert.equal(prefixes.filter((prefix) => prefix === "0037").length, 1);
  assert.ok(files.includes("0037_agency_whatsapp_channels.sql"));
});

test("migrations: commission receipts is 0019, and the clashing 0018 name is gone", () => {
  const files = readdirSync(path.join(ROOT, "drizzle"));
  assert.ok(files.includes("0019_commission_receipts.sql"));
  assert.ok(!files.includes("0018_commission_receipts.sql"));
  assert.ok(files.includes("0018_platform_billing_security.sql"));
});

test("migrations: 0019 adds the receipt columns the intake code writes", () => {
  const columns = commissionMigrationColumns();
  assert.deepEqual(
    [...columns].sort(),
    [
      "due_amount",
      "entry_type",
      "landlord_hint",
      "match_status",
      "message_hash",
      "needs_review",
      "property_hint",
      "review_reason",
    ]
  );
});

test("migrations: boot DDL mirrors every 0019 column and index, and the schema declares them", () => {
  const boot = readRepo("src/db/bootstrap.ts");
  const schema = readRepo("src/db/schema.ts");
  for (const column of commissionMigrationColumns()) {
    assert.match(
      boot,
      new RegExp(`ALTER TABLE commission_proofs ADD COLUMN IF NOT EXISTS ${column} `),
      `bootstrap.ts does not add ${column}`
    );
    assert.match(schema, new RegExp(`text\\("${column}"\\)|boolean\\("${column}"\\)|doublePrecision\\("${column}"\\)`), `schema.ts does not declare ${column}`);
  }
  for (const index of ["idx_commission_proofs_plot_period", "idx_commission_proofs_hash"]) {
    assert.match(boot, new RegExp(index), `bootstrap.ts does not create ${index}`);
  }
});

test("migrations: the 0019 DDL runs after the 0018 block it depends on", () => {
  const boot = readRepo("src/db/bootstrap.ts");
  const security = boot.indexOf("for (const statement of platformBillingSecurityDdl)");
  const receipts = boot.indexOf("for (const statement of commissionReceiptsDdl)");
  assert.ok(security > 0 && receipts > security);
});

/* ------------------------------------------------------------ 3. database */

const DB_URL = process.env.COMMISSION_TEST_DATABASE_URL ?? "";

describe(
  "commission intake against a real database",
  { skip: DB_URL ? false : "set COMMISSION_TEST_DATABASE_URL to run" },
  () => {
    type Commissions = typeof import("../src/lib/commissions");
    type Db = typeof import("../src/db");
    type Schema = typeof import("../src/db/schema");
    let commissions: Commissions;
    let dbModule: Db;
    let schema: Schema;
    let ids: { agency: string; other: string; direct: string; inherit: string; partial: string; over: string; crossPlot: string };
    const run = Math.random().toString(16).slice(2, 8);
    /** A unique, well-formed M-Pesa code (8 alphanumerics) for this run. */
    const code = (n: string) => `U${run}${n}`.toUpperCase().slice(0, 9);
    const sms = (mpesaCode: string, amount: string, from = "BENEDICT NYATANGI") =>
      `${mpesaCode} Confirmed. Ksh${amount} received from ${from} 0714228901 on 10/12/26 at 2:15 PM. New M-PESA balance is Ksh9,100.00. Transaction cost, Ksh0.00.`;
    const base = () => ({ billingPeriod: PERIOD, actorName: "Test admin", actorRole: "admin" as const });

    before(async () => {
      process.env.DATABASE_URL = DB_URL;
      process.env.DATABASE_SSL = "false";
      commissions = await import("../src/lib/commissions");
      dbModule = await import("../src/db");
      schema = await import("../src/db/schema");
      const { ensureDatabaseReady } = await import("../src/db/bootstrap");
      await ensureDatabaseReady(true);

      ids = {
        agency: `agency-t-${run}`,
        other: `agency-o-${run}`,
        direct: `p-d-${run}`,
        inherit: `p-i-${run}`,
        partial: `p-p-${run}`,
        over: `p-o-${run}`,
        crossPlot: `p-x-${run}`,
      };
      const { db } = dbModule;
      const { agencies, plots, tenants, payments } = schema;
      await db.insert(agencies).values([
        { id: ids.agency, slug: `t-${run}`, name: "Ambua Nest Realty", displayName: "Ambua Nest Realty" },
        { id: ids.other, slug: `o-${run}`, name: "Other Agency", displayName: "Other Agency" },
      ]);
      await db.insert(plots).values([
        { id: ids.direct, agencyId: ids.agency, name: "Plot A1", landlordName: "Benedict Nyatangi", landlordPhone: "254722712935", collectionMode: "direct_to_landlord" },
        { id: ids.inherit, agencyId: ids.agency, name: "Plot B2", landlordName: "Grace Wambui", landlordPhone: "254711000111", collectionMode: "" },
        { id: ids.partial, agencyId: ids.agency, name: "Plot C3", landlordName: "Benedict Nyatangi", landlordPhone: "254722712935", collectionMode: "direct_to_landlord" },
        { id: ids.over, agencyId: ids.agency, name: "Plot D4", landlordName: "Benedict Nyatangi", landlordPhone: "254722712935", collectionMode: "direct_to_landlord" },
        { id: ids.crossPlot, agencyId: ids.other, name: "Other Plot", landlordName: "Other Landlord", landlordPhone: "254700000000", collectionMode: "direct_to_landlord" },
      ]);
      // Each direct plot has KES 10,000 approved rent, so the 5% commission is KES 500.
      const rentFor = [
        { plot: ids.direct, id: `t-d-${run}` },
        { plot: ids.inherit, id: `t-i-${run}` },
        { plot: ids.partial, id: `t-p-${run}` },
        { plot: ids.over, id: `t-o-${run}` },
      ];
      await db.insert(tenants).values(
        rentFor.map((row) => ({ id: row.id, agencyId: ids.agency, plotId: row.plot, unitNumber: "U1", fullName: "Tenant", monthlyRent: 10000 }))
      );
      await db.insert(payments).values(
        rentFor.map((row) => ({
          id: `pay-${row.id}`,
          agencyId: ids.agency,
          plotId: row.plot,
          tenantId: row.id,
          amount: 10000,
          paymentDate: "2026-11-05",
          billingPeriod: PERIOD,
          rentAmount: 10000,
          approvalStatus: "approved",
          approvalStage: "approved",
        }))
      );
    });

    after(async () => {
      await dbModule?.pool.end();
    });

    test("migration state: the live commission_proofs table has every 0019 column", async () => {
      const { sql } = await import("drizzle-orm");
      const result = await dbModule.db.execute(
        sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'commission_proofs'`
      );
      const live = new Set((result.rows as Array<{ column_name: string }>).map((row) => row.column_name));
      for (const column of commissionMigrationColumns()) {
        assert.ok(live.has(column), `commission_proofs is missing ${column}`);
      }
    });

    test("(a) landlord with an open commission: the pasted payment settles the month", async () => {
      const open = await commissions.buildCommissionLedger(ids.agency, { plotIds: [ids.direct], period: PERIOD });
      assert.equal(open.rows[0].dueAmount, 500);
      assert.equal(open.rows[0].balanceStatus, "OPEN");

      const raw = sms(code("1"), "500.00");
      const result = await commissions.recordCommissionProof({ ...base(), agencyId: ids.agency, plotId: ids.direct, rawMessage: raw });
      assert.equal(result.ok, true, result.error);
      assert.equal(result.balanceStatus, "SETTLED");
      assert.equal(result.outstandingAmount, 0);
      assert.equal(result.landlordHint, "BENEDICT NYATANGI");

      // The message is stored verbatim, with its hash, as a COMMISSION_RECEIVED receipt.
      const { db } = dbModule;
      const { commissionProofs } = schema;
      const { eq } = await import("drizzle-orm");
      const [stored] = await db.select().from(commissionProofs).where(eq(commissionProofs.id, result.proofId!));
      assert.equal(stored.rawMessage, raw);
      assert.equal(stored.messageHash, hashRawMessage(raw));
      assert.equal(stored.entryType, COMMISSION_RECEIVED);
      assert.equal(stored.agencyId, ids.agency);

      const settledLedger = await commissions.buildCommissionLedger(ids.agency, { plotIds: [ids.direct], period: PERIOD });
      assert.equal(settledLedger.rows[0].status, "PAID");
      assert.equal(settledLedger.rows[0].receivedAmount, 500);
    });

    test("(a) an agency-collected plot is refused and says whether the default was inherited", async () => {
      const result = await commissions.recordCommissionProof({
        ...base(),
        agencyId: ids.agency,
        plotId: ids.inherit,
        rawMessage: sms(code("2"), "500.00", "GRACE WAMBUI"),
      });
      assert.equal(result.ok, false);
      assert.equal(result.code, "AGENCY_COLLECTS");
      assert.equal(result.collectionModeSource, "agency_default");
      assert.match(result.error ?? "", /follows the agency default/);

      const { db } = dbModule;
      const { commissionProofs } = schema;
      const { eq } = await import("drizzle-orm");
      const rows = await db.select().from(commissionProofs).where(eq(commissionProofs.plotId, ids.inherit));
      assert.equal(rows.length, 0, "a refused proof must not be written");
    });

    test("(b) partial payment stays open and is flagged, then the balance settles it", async () => {
      const first = await commissions.recordCommissionProof({
        ...base(),
        agencyId: ids.agency,
        plotId: ids.partial,
        rawMessage: sms(code("3"), "200.00"),
      });
      assert.equal(first.ok, true, first.error);
      assert.equal(first.balanceStatus, "PARTIAL");
      assert.equal(first.outstandingAmount, 300);
      assert.equal(first.needsReview, true);

      const mid = await commissions.buildCommissionLedger(ids.agency, { plotIds: [ids.partial], period: PERIOD });
      assert.notEqual(mid.rows[0].status, "PAID", "a part payment must not mark the month PAID");
      assert.equal(mid.rows[0].outstandingAmount, 300);
      assert.equal(mid.rows[0].needsReview, true);

      const second = await commissions.recordCommissionProof({
        ...base(),
        agencyId: ids.agency,
        plotId: ids.partial,
        rawMessage: sms(code("4"), "300.00"),
      });
      assert.equal(second.ok, true, second.error);
      assert.equal(second.balanceStatus, "SETTLED");
      assert.equal(second.outstandingAmount, 0);

      const done = await commissions.buildCommissionLedger(ids.agency, { plotIds: [ids.partial], period: PERIOD });
      assert.equal(done.rows[0].status, "PAID");
      assert.equal(done.rows[0].receivedAmount, 500);
    });

    test("(b) an overpayment is recorded and flagged, not silently closed", async () => {
      const result = await commissions.recordCommissionProof({
        ...base(),
        agencyId: ids.agency,
        plotId: ids.over,
        rawMessage: sms(code("5"), "600.00"),
      });
      assert.equal(result.ok, true, result.error);
      assert.equal(result.balanceStatus, "OVERPAID");
      assert.equal(result.needsReview, true);
    });

    test("(c) a duplicate paste is refused and does not count twice", async () => {
      const raw = sms(code("1"), "500.00");
      const replay = await commissions.recordCommissionProof({ ...base(), agencyId: ids.agency, plotId: ids.direct, rawMessage: raw });
      assert.equal(replay.ok, false);
      assert.equal(replay.code, "DUPLICATE_PROOF");

      const ledger = await commissions.buildCommissionLedger(ids.agency, { plotIds: [ids.direct], period: PERIOD });
      assert.equal(ledger.rows[0].receivedAmount, 500, "the replay must not add to the received amount");
      assert.equal(ledger.rows[0].receipts.length, 1);
    });

    test("(c) the same message with a mistyped code is refused by message hash", async () => {
      const raw = sms(code("6"), "200.00");
      const first = await commissions.recordCommissionProof({ ...base(), agencyId: ids.agency, plotId: ids.over, rawMessage: raw });
      assert.equal(first.ok, true, first.error);

      // The operator retypes the code. The message text is byte-for-byte the same,
      // so the hash catches it even though the code is new.
      const typo = await commissions.recordCommissionProof({
        ...base(),
        agencyId: ids.agency,
        plotId: ids.over,
        rawMessage: raw,
        overrideCode: code("7"),
      });
      assert.equal(typo.ok, false);
      assert.equal(typo.code, "DUPLICATE_PROOF");
    });

    test("scoping: a plot from another agency is not found, and nothing is written", async () => {
      const result = await commissions.recordCommissionProof({
        ...base(),
        agencyId: ids.agency,
        plotId: ids.crossPlot,
        rawMessage: sms(code("8"), "500.00"),
      });
      assert.equal(result.ok, false);
      assert.equal(result.code, "PLOT_NOT_FOUND");

      const { db } = dbModule;
      const { commissionProofs } = schema;
      const { eq } = await import("drizzle-orm");
      const rows = await db.select().from(commissionProofs).where(eq(commissionProofs.plotId, ids.crossPlot));
      assert.equal(rows.length, 0);
    });
  }
);
