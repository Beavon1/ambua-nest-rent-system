/**
 * WhatsApp Zuri unified flow — pure unit tests (no database, no network).
 *
 * Covers the deterministic brain in `src/lib/whatsapp-zuri.ts` (role
 * priority, intent classification, menus, short per-phone state, follow-up
 * resolution) plus the interactive payload builders in `whatsapp-send.ts`
 * and wiring guards on the webhook handler itself. DB-backed role matching
 * and OTP behaviour are covered by `test-whatsapp-multitenant.ts`.
 *
 * Run: npm run test:whatsapp-zuri
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  buildZuriMenu,
  classifyZuriIntent,
  extractListingCode,
  extractRequestCode,
  getWhatsAppConversationState,
  isGreetingOrMenu,
  isHumanHandoffRequest,
  parseBudgetKes,
  parseOrdinalReference,
  resetWhatsAppConversationStateForTests,
  resolveListingFromFollowUp,
  resolveNumericMenuIntent,
  resolveZuriRole,
  updateWhatsAppConversationState,
  ZURI_ROLE_PRIORITY,
  ZURI_STATE_TTL_MS,
} from "../src/lib/whatsapp-zuri";
import {
  buildInteractiveButtonsPayload,
  buildInteractiveListPayload,
} from "../src/lib/whatsapp-send";

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
const read = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");

// ---------------------------------------------------------------------------
// 1. Auto-role resolution priority
// ---------------------------------------------------------------------------

test("role priority is Platform Owner → Partner Agency Owner → Landlord → Tenant → Scout → House Hunter", () => {
  assert.deepEqual([...ZURI_ROLE_PRIORITY], [
    "platform_owner",
    "partner_agency_owner",
    "landlord",
    "tenant",
    "verified_scout",
    "house_hunter",
  ]);
  const base = { platformOwner: false, landlord: false, tenantCount: 0, verifiedScout: false };
  assert.equal(resolveZuriRole(base).role, "house_hunter");
  assert.equal(resolveZuriRole({ ...base, verifiedScout: true }).role, "verified_scout");
  assert.equal(
    resolveZuriRole({ ...base, verifiedScout: true, tenantCount: 1 }).role,
    "tenant"
  );
  assert.equal(
    resolveZuriRole({ ...base, verifiedScout: true, tenantCount: 1, landlord: true }).role,
    "landlord"
  );
  assert.equal(
    resolveZuriRole({
      platformOwner: true,
      landlord: true,
      tenantCount: 2,
      verifiedScout: true,
    }).role,
    "platform_owner"
  );
  // Partner Agency Owner outranks landlord/tenant/scout but never the
  // platform owner, and is strictly own-agency (no switch/approvals menu).
  assert.equal(
    resolveZuriRole({
      ...base,
      partnerAgencyOwner: true,
      landlord: true,
      tenantCount: 1,
      verifiedScout: true,
    }).role,
    "partner_agency_owner"
  );
  assert.equal(
    resolveZuriRole({ ...base, partnerAgencyOwner: true, platformOwner: true }).role,
    "platform_owner"
  );
});

test("multiple role matches or multiple tenancies flag the OTP/link prompt", () => {
  assert.equal(
    resolveZuriRole({ platformOwner: false, landlord: true, tenantCount: 1, verifiedScout: false })
      .needsLinkPrompt,
    true
  );
  assert.equal(
    resolveZuriRole({ platformOwner: false, landlord: false, tenantCount: 2, verifiedScout: false })
      .needsLinkPrompt,
    true
  );
  assert.equal(
    resolveZuriRole({ platformOwner: false, landlord: false, tenantCount: 1, verifiedScout: false })
      .needsLinkPrompt,
    false
  );
  assert.deepEqual(
    resolveZuriRole({ platformOwner: false, landlord: true, tenantCount: 1, verifiedScout: true })
      .matchedRoles,
    ["landlord", "tenant", "verified_scout"]
  );
});

// ---------------------------------------------------------------------------
// 2. Greetings, handoff, retry
// ---------------------------------------------------------------------------

test("bare greetings and menu taps are greetings; greetings with an ask are not", () => {
  for (const text of ["hi", "Hi!", "mambo", "habari", "hello there", "menu", "show menu"]) {
    assert.equal(isGreetingOrMenu(text), true, text);
    assert.equal(classifyZuriIntent(text), "greeting", text);
  }
  assert.equal(isGreetingOrMenu("hi, what is my balance?"), false);
  assert.equal(classifyZuriIntent("hi, what is my balance?"), "tenant_balance");
});

test("human handoff wording is recognised without matching 'agency'", () => {
  for (const text of ["talk to Beavon", "agent", "speak to a human", "live agent please"]) {
    assert.equal(isHumanHandoffRequest(text), true, text);
    assert.equal(classifyZuriIntent(text), "handoff", text);
  }
  assert.equal(isHumanHandoffRequest("which agency is this?"), false);
  assert.equal(classifyZuriIntent("retry"), "retry");
  assert.equal(classifyZuriIntent("try again"), "retry");
});

// ---------------------------------------------------------------------------
// 3. Intent classification per role tooling
// ---------------------------------------------------------------------------

test("owner, landlord and tenant intents classify directly", () => {
  assert.equal(classifyZuriIntent("executive brief please"), "executive_brief");
  assert.equal(classifyZuriIntent("scout approvals"), "scout_approvals");
  assert.equal(classifyZuriIntent("approve the first scout"), "approve_scout");
  assert.equal(classifyZuriIntent("switch agency"), "agency_switch");
  assert.equal(classifyZuriIntent("occupancy this month?"), "occupancy_snapshot");
  assert.equal(classifyZuriIntent("collections rollup"), "collections_snapshot");
  assert.equal(classifyZuriIntent("what is my payout status?"), "payout_status");
  assert.equal(classifyZuriIntent("my arrears?"), "tenant_balance");
  assert.equal(classifyZuriIntent("what do I owe?"), "tenant_balance");
  assert.equal(classifyZuriIntent("how do I pay rent?"), "payment_guidance");
  assert.equal(classifyZuriIntent("there is a leak in the kitchen"), "maintenance");
});

test("scout and house-hunter intents classify directly", () => {
  assert.equal(classifyZuriIntent("open requests"), "open_client_requests");
  assert.equal(classifyZuriIntent("claim REQ-ELD-042"), "claim_request_slot");
  assert.equal(classifyZuriIntent("unit matching"), "unit_matching");
  assert.equal(classifyZuriIntent("bedsitter in Langas under 15k"), "listing_search");
  assert.equal(classifyZuriIntent("viewing fee for ANR-ELD-013"), "viewing_fee");
  assert.equal(classifyZuriIntent("book a viewing for ANR-ELD-013"), "viewing_booking");
  assert.equal(classifyZuriIntent("details for ANR-ELD-013"), "listing_details");
  assert.equal(classifyZuriIntent("link"), "link_account");
});

test("menu button titles classify to the same intents as their ids", () => {
  assert.equal(classifyZuriIntent("My Balance"), "tenant_balance");
  assert.equal(classifyZuriIntent("How to Pay"), "payment_guidance");
  assert.equal(classifyZuriIntent("Report Repair"), "maintenance");
  assert.equal(classifyZuriIntent("Find a House"), "listing_search");
  assert.equal(classifyZuriIntent("Viewing Fees"), "viewing_fee");
  assert.equal(
    classifyZuriIntent("anything", { interactiveId: "zuri_tenant_balance" }),
    "tenant_balance"
  );
  assert.equal(
    classifyZuriIntent("anything", { interactiveId: "zuri_executive_brief" }),
    "executive_brief"
  );
});

test("budget, ordinal and code extraction", () => {
  assert.equal(parseBudgetKes("bedsitter under 15k"), 15000);
  assert.equal(parseBudgetKes("KES 20,000 max"), 20000);
  assert.equal(parseBudgetKes("below 25000"), 25000);
  assert.equal(parseBudgetKes("2 bedroom in Eldoret"), null);
  assert.equal(parseOrdinalReference("book the second one"), 2);
  assert.equal(parseOrdinalReference("claim #3"), 3);
  assert.equal(parseOrdinalReference("the 1st request"), 1);
  assert.equal(parseOrdinalReference("show me houses"), null);
  assert.equal(extractListingCode("is anr-eld-013 free?"), "ANR-ELD-013");
  assert.equal(extractRequestCode("claim req-eld-042 please"), "REQ-ELD-042");
});

// ---------------------------------------------------------------------------
// 4. Role menus + interactive payloads
// ---------------------------------------------------------------------------

test("every role gets a concise Ambua Nest Realty menu within Meta limits", () => {
  const forbiddenBrand = ["Eldoret", "House", "Finder"].join(" ");
  for (const role of ZURI_ROLE_PRIORITY) {
    const menu = buildZuriMenu({ role, agencyName: "Ambua Nest Realty", actorName: "Beavon A" });
    assert.match(menu.bodyText, /Ambua Nest Realty/);
    assert.equal(menu.bodyText.includes(forbiddenBrand), false);
    assert.ok(menu.options.length >= 3, role);
    for (const option of menu.options) {
      assert.ok(option.title.length <= 20, `${role}:${option.title}`);
      assert.ok(option.id.startsWith("zuri_"), option.id);
    }
    assert.equal(menu.useList, menu.options.length > 3, role);
  }
  const platform = buildZuriMenu({ role: "platform_owner", agencyName: "Ambua Nest Realty" });
  assert.equal(platform.options.length, 4);
  assert.equal(platform.useList, true);
  const tenant = buildZuriMenu({ role: "tenant", agencyName: "Ambua Nest Realty" });
  assert.equal(tenant.useList, false);
  assert.deepEqual(
    tenant.options.map((o) => o.intent),
    ["tenant_balance", "payment_guidance", "maintenance"]
  );
  // Partner Agency Owner: exactly the three own-agency reports — never
  // Scout Approvals or Agency Switch (platform_owner only).
  const partner = buildZuriMenu({ role: "partner_agency_owner", agencyName: "Ambua Nest Realty" });
  assert.deepEqual(
    partner.options.map((o) => o.intent),
    ["executive_brief", "occupancy_snapshot", "collections_snapshot"]
  );
  assert.equal(partner.useList, false);
});

test("bare numeric replies only map an active, same-role, non-expired menu", () => {
  const now = 1_700_000_000_000;
  const state = {
    lastMenuOptionIds: ["zuri_executive_brief", "zuri_occupancy_snapshot", "zuri_collections_snapshot"],
    lastMenuRole: "partner_agency_owner" as const,
    lastMenuAt: now,
    pendingAction: "" as const,
  };
  assert.equal(resolveNumericMenuIntent("1", state, "partner_agency_owner", now + 1000), "executive_brief");
  assert.equal(resolveNumericMenuIntent(" 2 ", state, "partner_agency_owner", now + 1000), "occupancy_snapshot");
  assert.equal(resolveNumericMenuIntent("3", state, "partner_agency_owner", now + 1000), "collections_snapshot");
  // No fourth option on the partner menu, and multi-digit/unit-like text never maps.
  assert.equal(resolveNumericMenuIntent("4", state, "partner_agency_owner", now + 1000), null);
  assert.equal(resolveNumericMenuIntent("12", state, "partner_agency_owner", now + 1000), null);
  assert.equal(resolveNumericMenuIntent("1234", state, "partner_agency_owner", now + 1000), null);
  assert.equal(resolveNumericMenuIntent("ANR-ELD-001", state, "partner_agency_owner", now + 1000), null);
  // Role change, pending multi-turn step, and 2-hour expiry all fail closed.
  assert.equal(resolveNumericMenuIntent("1", state, "platform_owner", now + 1000), null);
  assert.equal(
    resolveNumericMenuIntent("1", { ...state, pendingAction: "link_unit" as const }, "partner_agency_owner", now + 1000),
    null
  );
  assert.equal(
    resolveNumericMenuIntent("1", state, "partner_agency_owner", now + ZURI_STATE_TTL_MS + 1),
    null
  );
  assert.equal(resolveNumericMenuIntent("1", null, "partner_agency_owner", now), null);
});

test("interactive payload builders emit Graph v21+ button/list shapes", () => {
  const buttons = buildInteractiveButtonsPayload({
    msisdn: "254722712935",
    bodyText: "Hello. Tap an option:",
    buttons: [
      { id: "zuri_tenant_balance", title: "My Balance" },
      { id: "zuri_payment_guidance", title: "How to Pay" },
    ],
  }) as { type: string; interactive: { type: string; action: { buttons: Array<{ reply: { id: string; title: string } }> } } };
  assert.equal(buttons.type, "interactive");
  assert.equal(buttons.interactive.type, "button");
  assert.equal(buttons.interactive.action.buttons[0].reply.id, "zuri_tenant_balance");

  const list = buildInteractiveListPayload({
    msisdn: "254722712935",
    bodyText: "Owner desk",
    buttonText: "Options",
    sections: [
      {
        title: "Ambua Nest Realty",
        rows: [{ id: "zuri_executive_brief", title: "Executive Brief", description: "Occupancy & collections" }],
      },
    ],
  }) as { interactive: { type: string; action: { sections: Array<{ rows: Array<{ id: string }> }> } } };
  assert.equal(list.interactive.type, "list");
  assert.equal(list.interactive.action.sections[0].rows[0].id, "zuri_executive_brief");
});

// ---------------------------------------------------------------------------
// 5. Short per-phone conversational state
// ---------------------------------------------------------------------------

test("state is keyed per agency+phone across Kenyan spellings and expires", () => {
  resetWhatsAppConversationStateForTests();
  const t0 = 1_700_000_000_000;
  updateWhatsAppConversationState(
    "agency-a",
    "0722712935",
    { activeRole: "house_hunter", lastListingCodes: ["ANR-ELD-001", "ANR-ELD-002"] },
    t0
  );
  const readBack = getWhatsAppConversationState("agency-a", "+254 722 712 935", t0 + 1000);
  assert.deepEqual(readBack?.lastListingCodes, ["ANR-ELD-001", "ANR-ELD-002"]);
  // Another workspace never shares the entry.
  assert.equal(getWhatsAppConversationState("agency-b", "0722712935", t0 + 1000), null);
  // Stale entries expire.
  assert.equal(
    getWhatsAppConversationState("agency-a", "0722712935", t0 + ZURI_STATE_TTL_MS + 1),
    null
  );
  // Non-Kenyan / missing numbers never create state.
  assert.equal(updateWhatsAppConversationState("agency-a", "12345", { activeRole: "tenant" }), null);
  resetWhatsAppConversationStateForTests();
});

test("follow-ups resolve against the last shown listings", () => {
  const state = {
    lastListingCodes: ["ANR-ELD-001", "ANR-ELD-002", "ANR-ELD-003"],
    lastListingCode: "ANR-ELD-002",
  };
  assert.equal(resolveListingFromFollowUp("book the second one", state), "ANR-ELD-002");
  assert.equal(resolveListingFromFollowUp("book ANR-ELD-003", state), "ANR-ELD-003");
  assert.equal(resolveListingFromFollowUp("book that one", state), "ANR-ELD-002");
  assert.equal(resolveListingFromFollowUp("book the ninth one", state), null);
  assert.equal(classifyZuriIntent("book the second one"), "follow_up");
});

// ---------------------------------------------------------------------------
// 6. Webhook wiring guards (guardrails untouched, no secrets/PII logged)
// ---------------------------------------------------------------------------

test("handler wires the unified Zuri flow and keeps the routing/OTP guards", () => {
  const handler = read("src/lib/whatsapp-webhook-handler.ts");
  for (const fragment of [
    "resolveZuriMatches",
    "resolveInboundChannel",
    "unknown_number",
    "decideOtpStepUp",
    "verifyWhatsAppOtpChallenge",
    "issueWhatsAppOtpChallenge",
    "classifyZuriIntent",
    "buildZuriMenu",
    "sendWhatsAppInteractive",
    "getWhatsAppConversationState",
    "updateWhatsAppConversationState",
    "buildAgentPortfolioReport",
    "buildLandlordReport",
    "buildTenantInvoiceReport",
    "createMaintenanceTicket",
    "routeNewRepairTicket",
    "canScoutClaimRequest",
    "createViewingBooking",
    "getPublicAssistantListings",
    "PLATFORM_SEND_MONEY_PHONE",
    "ownerTargetAgencyId",
    "partnerDeskStepUp",
    "lastMenuOptionIds",
    "resolveNumericMenuIntent",
    "agency_suspended_blocked",
    "sandboxOnly",
    'process.env.NODE_ENV === "production"',
    "return !production",
  ]) {
    assert.ok(handler.includes(fragment), `handler missing: ${fragment}`);
  }
  const forbiddenBrand = ["Eldoret", "House", "Finder"].join(" ");
  assert.equal(handler.includes(forbiddenBrand), false, "handler must not surface the old trading name");
  assert.equal(/console\.\w+\([^)]*issued\.code/.test(handler), false, "OTP codes must never be logged");
  assert.equal(/console\.\w+\([^)]*accessToken/.test(handler), false, "tokens must never be logged");
});

test("platform channel guardrails stay in the send/config layer", () => {
  const send = read("src/lib/whatsapp-send.ts");
  assert.match(send, /v21\.0/);
  const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  assert.ok(pkg.scripts.start?.includes("--max-old-space-size=384"));
});
