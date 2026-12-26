/**
 * Unit tests for the pure trust rules: managed-by, hunter reviews, and the
 * two-tier client blacklist. No database needed.
 *   npm run test:trust
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkReviewLimits,
  decideReviewPublication,
  nextBlacklistStatus,
  normalizeContactReference,
  parseRatingInput,
  redactContactDetails,
  summarizeClientCheck,
  validateBlacklistFlag,
  PLATFORM_TILL_NUMBER,
  REVIEW_RULES,
} from "../src/lib/marketplace/trust";
import { managedByLabel, parseManagedByInput } from "../src/lib/property-management";

const base = { rating: 5, comment: "Great viewing", verifiedMatch: true, blacklistStatuses: [] as string[], priorLowStarCount: 0 };

test("managed-by: parses AGENT/LANDLORD only and labels them concisely", () => {
  assert.equal(parseManagedByInput("AGENT"), "AGENT");
  assert.equal(parseManagedByInput("landlord"), "LANDLORD");
  assert.equal(parseManagedByInput("OWNER"), null);
  assert.equal(parseManagedByInput(""), "AGENT"); // blank keeps the default
  assert.equal(managedByLabel("AGENT"), "Managed by Agent");
  assert.equal(managedByLabel("LANDLORD"), "Managed by Landlord");
});

test("reviews: a matched 5-star review auto-publishes", () => {
  assert.deepEqual(decideReviewPublication(base), { status: "APPROVED", holdReason: "" });
});

test("reviews: an unmatched reference is held, not published", () => {
  assert.equal(decideReviewPublication({ ...base, verifiedMatch: false }).holdReason, "reference_not_matched");
});

test("reviews: a reviewer under an ACTIVE or DISPUTED flag is always held", () => {
  assert.equal(decideReviewPublication({ ...base, blacklistStatuses: ["ACTIVE"] }).holdReason, "reviewer_under_client_flag");
  assert.equal(decideReviewPublication({ ...base, blacklistStatuses: ["DISPUTED"] }).status, "HIDDEN");
  // A pending flag alone does not hold the review.
  assert.equal(decideReviewPublication({ ...base, blacklistStatuses: ["PENDING_REVIEW"] }).status, "APPROVED");
});

test("reviews: repeat low-star reviews from the same phone are held", () => {
  assert.equal(decideReviewPublication({ ...base, rating: 1, priorLowStarCount: 1 }).holdReason, "repeat_low_star");
  assert.equal(decideReviewPublication({ ...base, rating: 2, priorLowStarCount: 0 }).status, "APPROVED");
});

test("reviews: low-star payment-dispute wording is held for a human", () => {
  const decision = decideReviewPublication({ ...base, rating: 1, comment: "I was charged twice, M-Pesa dispute" });
  assert.equal(decision.holdReason, "payment_dispute_review");
});

test("reviews: cooldown, phone cap and hunter daily cap", () => {
  const now = 1_000_000_000_000;
  assert.equal(checkReviewLimits({ lastSubmissionAt: now - 1000, phoneWindowCount: 0, scoutDayCount: 0, now }).allowed, false);
  assert.equal(checkReviewLimits({ lastSubmissionAt: null, phoneWindowCount: REVIEW_RULES.phoneCap, scoutDayCount: 0, now }).allowed, false);
  assert.equal(checkReviewLimits({ lastSubmissionAt: null, phoneWindowCount: 0, scoutDayCount: REVIEW_RULES.scoutDailyCap, now }).allowed, false);
  assert.equal(checkReviewLimits({ lastSubmissionAt: now - REVIEW_RULES.cooldownMs - 1, phoneWindowCount: 1, scoutDayCount: 1, now }).allowed, true);
});

test("reviews: rating and reference input validation", () => {
  assert.equal(parseRatingInput("4"), 4);
  assert.equal(parseRatingInput(6), null);
  assert.equal(parseRatingInput(3.5), null);
  assert.deepEqual(normalizeContactReference("anr-eld-001"), { kind: "listing", code: "ANR-ELD-001" });
  assert.deepEqual(normalizeContactReference("REQ-ELD-0042"), { kind: "request", code: "REQ-ELD-0042" });
  assert.equal(normalizeContactReference("hello"), null);
});

test("reviews: contact details are redacted but the platform Till and dispute wording survive", () => {
  const text = "Call me on 0712 345 678 or jane@example.com. Paid to Till " + PLATFORM_TILL_NUMBER + " — dispute it";
  const out = redactContactDetails(text);
  assert.ok(!out.includes("0712 345 678"));
  assert.ok(!out.includes("jane@example.com"));
  assert.ok(out.includes(PLATFORM_TILL_NUMBER));
  assert.ok(out.includes("dispute"));
});

test("blacklist: a flag needs a reason and an incident note or reference", () => {
  assert.equal(validateBlacklistFlag({ reason: "", notes: "long enough note here", incidentRef: "" }).ok, false);
  assert.equal(validateBlacklistFlag({ reason: "UNPAID_VIEWING_FEE", notes: "", incidentRef: "" }).ok, false);
  assert.equal(validateBlacklistFlag({ reason: "UNPAID_VIEWING_FEE", notes: "", incidentRef: "REQ-ELD-004" }).ok, true);
  assert.equal(validateBlacklistFlag({ reason: "MISBEHAVIOR", notes: "Did not turn up and then shouted at the scout", incidentRef: "" }).ok, true);
});

test("blacklist: only the admin transitions move a flag, and CLEARED is final", () => {
  assert.deepEqual(nextBlacklistStatus("PENDING_REVIEW", "activate"), { ok: true, status: "ACTIVE" });
  assert.equal(nextBlacklistStatus("PENDING_REVIEW", "clear").ok, true);
  assert.equal(nextBlacklistStatus("ACTIVE", "activate").ok, false);
  assert.equal(nextBlacklistStatus("CLEARED", "dispute").ok, false);
  assert.equal(nextBlacklistStatus("ACTIVE", "dispute").ok, true);
});

test("blacklist: only ACTIVE hard-blocks; pending and disputed show an amber warning", () => {
  assert.equal(summarizeClientCheck(["ACTIVE"]).blocking, true);
  assert.equal(summarizeClientCheck(["PENDING_REVIEW"]).blocking, false);
  assert.equal(summarizeClientCheck(["PENDING_REVIEW"]).level, "warning");
  assert.equal(summarizeClientCheck(["DISPUTED"]).level, "warning");
  assert.equal(summarizeClientCheck(["CLEARED"]).level, "clear");
  assert.equal(summarizeClientCheck([]).level, "clear");
});
