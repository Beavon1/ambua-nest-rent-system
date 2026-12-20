/**
 * Ad-hoc smoke test for the utility billing logic (pure parts + mode filter).
 * Run: DATABASE_URL=postgresql://x npx tsx scripts/smoke-utility.ts
 */
import {
  isOnSharedMeter,
  isPrepaidPowerMode,
} from "../src/lib/utility-billing";
import { splitUtilityShares } from "../src/lib/utility-split";
import { parseKplcBillSms, looksLikeKplcSms } from "../src/lib/kplc-sms";
import {
  classifyUtilityProof,
  parseUtilityProofSms,
} from "../src/lib/utility-payment-proof";
import { buildUtilityBillMessage } from "../src/lib/utility-bill-message";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

// ---- split math ----------------------------------------------------------
{
  const three = splitUtilityShares({
    total: 10000,
    units: [
      { tenantId: "t1", label: "Unit 1" },
      { tenantId: "t2", label: "Unit 2" },
      { tenantId: "t3", label: "Unit 3" },
    ],
    method: "equal",
  });
  const sum = three.shares.reduce((s, r) => s + r.share, 0);
  check("equal split sums exactly", Math.abs(sum - 10000) < 0.0001, String(sum));
  check("equal split formula names the divisor", three.formula.includes("÷ 3"));
  check("equal split uniform", three.shares.every((s) => Math.abs(s.share - 3333.34) < 0.02), JSON.stringify(three.shares));

  const four = splitUtilityShares({
    total: 12000,
    units: ["a", "b", "c", "d"].map((id) => ({ tenantId: id, label: `Unit ${id}` })),
    method: "equal",
  });
  check(
    "12,000 ÷ 4 = 3,000 each",
    four.formula.includes("3,000") && four.shares.every((s) => s.share === 3000),
    four.formula
  );

  const custom = splitUtilityShares({
    total: 10000,
    units: [
      { tenantId: "t1", label: "Unit 1", weight: 2 },
      { tenantId: "t2", label: "Unit 2", weight: 1 },
      { tenantId: "t3", label: "Unit 3", weight: 1 },
    ],
    method: "custom",
  });
  const csum = custom.shares.reduce((s, r) => s + r.share, 0);
  check("custom split sums exactly", Math.abs(csum - 10000) < 0.0001, String(csum));
  check("custom 2:1:1 weights", Math.abs(custom.shares[0].share - 5000) < 0.01, JSON.stringify(custom.shares));
}

// ---- shared-meter filter (per-unit overrides) ----------------------------
{
  check(
    "water: plot shared, no override → on meter",
    isOnSharedMeter("water", "shared_master_meter", "") === true
  );
  check(
    "water: plot shared, individual override → OFF meter",
    isOnSharedMeter("water", "shared_master_meter", "individual_submeter") === false
  );
  check(
    "water: plot individual, shared override → on meter",
    isOnSharedMeter("water", "individual_submeter", "shared_master_meter") === true
  );
  check(
    "power: plot shared split, no override → on meter",
    isOnSharedMeter("power", "postpaid_shared_split", "") === true
  );
  check(
    "power: plot shared split, prepaid override → OFF meter",
    isOnSharedMeter("power", "postpaid_shared_split", "prepaid_token") === false
  );
  check(
    "power: plot postpaid individual → OFF shared meter",
    isOnSharedMeter("power", "postpaid_individual", "") === false
  );
  check(
    "prepaid detection intact",
    isPrepaidPowerMode("prepaid_token") && !isPrepaidPowerMode("postpaid_individual")
  );
}

// ---- KPLC SMS parser ----------------------------------------------------
{
  const sms =
    "KPLC: Bill for account 1234567890, meter 5432109876. Previous reading 45,210, current reading 45,890. Ksh 4,560.00 due 20/01/2027. December 2026. Pay 888888";
  const parsed = parseKplcBillSms(sms);
  check("kplc: looks like kplc", looksLikeKplcSms(sms));
  check("kplc: account", parsed.accountNo === "1234567890", parsed.accountNo);
  check("kplc: meter", parsed.meterNo === "5432109876", parsed.meterNo);
  check("kplc: readings", parsed.prevReading === 45210 && parsed.currReading === 45890, JSON.stringify([parsed.prevReading, parsed.currReading]));
  check("kplc: bill total", parsed.billTotal === 4560, String(parsed.billTotal));
  check("kplc: due date", parsed.dueDate === "2027-01-20", String(parsed.dueDate));
  check("kplc: billing period", parsed.billingPeriod === "2026-12", String(parsed.billingPeriod));
}

// ---- M-Pesa proof parse + classify --------------------------------------
{
  const sms =
    "TD49K8M2PQ Confirmed. Ksh1,500.00 paid to 888888 for account 1234567890 on 20/12/2026 at 10:15 AM. Use TD49K8M2PQ as reference.";
  const parsed = parseUtilityProofSms(sms);
  check("proof: parsed", parsed !== null);
  if (parsed) {
    check("proof: tx code", parsed.txCode === "TD49K8M2PQ", parsed.txCode);
    check("proof: amount", parsed.amount === 1500, String(parsed.amount));
    check(
      "proof: destination",
      parsed.destinationAccount.includes("888888") && parsed.destinationAccount.includes("1234567890"),
      parsed.destinationAccount
    );
  }
  const full = classifyUtilityProof({ billedAmount: 1500, paidBefore: 0, proofAmount: 1500 });
  const partial = classifyUtilityProof({ billedAmount: 2000, paidBefore: 0, proofAmount: 1500 });
  const over = classifyUtilityProof({ billedAmount: 1000, paidBefore: 0, proofAmount: 1500 });
  const mismatch = classifyUtilityProof({ billedAmount: 1500, paidBefore: 0, proofAmount: 1500, expectedAmount: 1600 });
  const dup = classifyUtilityProof({ billedAmount: 1500, paidBefore: 0, proofAmount: 1500, duplicate: true });
  check("classify: verified_full", full.status === "verified_full", full.status);
  check("classify: partial_payment", partial.status === "partial_payment", partial.status);
  check("classify: overpaid", over.status === "overpaid", over.status);
  check("classify: amount_mismatch", mismatch.status === "amount_mismatch", mismatch.status);
  check("classify: duplicate", dup.status === "duplicate", dup.status);
}

// ---- white-label dispatch message ---------------------------------------
{
  const message = buildUtilityBillMessage({
    agencyName: "Benom Properties",
    agencyPhone: "0712345678",
    tenantName: "Jane Wanjiku",
    unitNumber: "A2",
    plotName: "Benom Chinese",
    sections: [
      {
        kind: "power",
        mode: "postpaid_shared_split",
        amount: 3000,
        arrears: 0,
        billingPeriod: "2026-12",
        masterTotal: 12000,
        splitFormula: "KES 12,000 ÷ 4 occupied units = KES 3,000 per unit",
        accountNo: "1234567890",
        dueDate: "2027-01-20",
        paybillBusinessNo: "888888",
        paybillAccountNo: "1234567890",
      },
      {
        kind: "water",
        mode: "individual_submeter",
        amount: 850,
        arrears: 0,
        billingPeriod: "2026-12",
        accountNo: "KOKWAS-3",
        prevReading: 100,
        currReading: 117,
        unitsConsumed: 17,
        ratePerUnit: 50,
        paybillBusinessNo: "777777",
        paybillAccountNo: "KOKWAS-3",
      },
    ],
  });
  const lines = message.split("\n");
  check("msg: agency heads it", lines[0].startsWith("BENOM PROPERTIES"), lines[0]);
  check("msg: locked credit last", lines[lines.length - 1] === "Powered by Ambua Nest Realty.", JSON.stringify(lines[lines.length - 1]));
  const mobiles = message.match(/(?:\+?254|0)[71]\d{8}/g) ?? [];
  check(
    "msg: only the agency's own mobile appears",
    mobiles.length > 0 && mobiles.every((m) => m === "0712345678" || m === "+254712345678"),
    JSON.stringify(mobiles)
  );
  check("msg: kplc paybill", message.includes("888888"));
  check("msg: total plot bill", message.includes("Total plot bill received: KES 12,000"));
  check("msg: split formula", message.includes("KES 12,000 ÷ 4 occupied units = KES 3,000 per unit"));
  check("msg: tenant share", message.includes("Your share: KES 3,000"));
  check("msg: readings", message.includes("Previous reading: 100") && message.includes("Current reading: 117") && message.includes("Units used: 17"));
  check("msg: agency phone used", message.includes("0712345678"));
}

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll utility smoke checks passed.");
