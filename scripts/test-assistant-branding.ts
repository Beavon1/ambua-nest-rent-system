/**
 * Assistant branding, language and rate-card tests.
 *
 * These pin the two rules that make the desk safe to run for every agency on
 * the platform:
 *
 *   1. English only — every welcome, chip and prompt is English, even though
 *      Swahili/Sheng input is still recognised.
 *   2. Brand isolation — another agency's desk never sees Ambua Nest Realty's
 *      name, TikTok handle, portal host, Till 9597373, Paybill 247247/407352,
 *      viewing fees or house-hunting rate card; Ambua Nest's own desk always
 *      does, and always gets its official rate card.
 *
 * Pure imports only (no database, no Gemini key). The final cases read the
 * wiring files so a refactor cannot silently drop branding or reintroduce the
 * HTTP self-fetch loop.
 *
 * Run with: npm run test:assistant-branding
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  DEFAULT_QUICK_REPLIES,
  PLATFORM_AGENCY_NAME,
  PLATFORM_HOUSE_FINDER_NAME,
  WELCOME_PUBLIC,
  buildAssistantBranding,
  deskContactPhrase,
  isPlatformAgency,
  phoneDedupeKey,
  platformBranding,
  whatsAppHref,
  type AssistantBranding,
} from "../src/lib/assistant/branding";
import { buildSystemInstruction } from "../src/lib/assistant/prompt";
import {
  adminTenantActionReply,
  isTenantSelfServiceRequest,
} from "../src/lib/assistant/intent";
import {
  SCOUTING_FEE_TIERS,
  VIEWING_FEE_TIERS,
  quoteScoutingFee,
  quoteViewingFee,
  renderRateCardPrompt,
} from "../src/lib/assistant/rate-card";

const ROOT = path.join(import.meta.dirname, "..");
const readRepo = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

/** The exact strings that must never reach another agency's conversation. */
const PLATFORM_MARKERS = [
  "Ambua Nest",
  PLATFORM_HOUSE_FINDER_NAME,
  "@ambuanestrealty",
  "portal.ambuanestrealty.co.ke",
  "9597373",
  "247247",
  "407352",
  "Beavon Atambo",
  "0722712935",
];

/** English-only guard: no Swahili/Sheng words in customer-facing text. */
const SWAHILI_WORDS = [
  "habari",
  "karibu",
  "sawa",
  "niaje",
  "mambo",
  "poa",
  "ndio",
  "yangu",
  "nipee",
  "tafuta",
  "tafadhali",
  "asante",
  "kodi",
  "nyumba",
  "malipo",
  "salio",
  "deni",
  "keja",
];

function assertEnglish(text: string, label: string) {
  const lower = text.toLowerCase();
  for (const word of SWAHILI_WORDS) {
    assert.equal(
      new RegExp(`\\b${word}\\b`, "i").test(lower),
      false,
      `${label} must be English only, found "${word}": ${text}`
    );
  }
}

function assertNoPlatformMarkers(text: string, label: string) {
  for (const marker of PLATFORM_MARKERS) {
    assert.equal(
      text.includes(marker),
      false,
      `${label} leaked platform marker "${marker}"`
    );
  }
}

const OTHER_AGENCY_INPUT = {
  id: "lakeview-agency",
  slug: "lakeview",
  name: "Lakeview Property Management",
  displayName: "Lakeview Property Management",
  phone: "0733111222",
  secondaryPhone: "0733333444",
  email: "desk@lakeview.co.ke",
  address: "Kisumu Road, Eldoret",
  tillNumber: "445566",
  paybillNumber: "880099",
  penaltyAccountName: "LAKEVIEW",
  bankName: "Equity",
  bankAccountNumber: "0123456789",
  isPlatformOwner: false,
  isPrimary: false,
};

const PLATFORM_INPUT = {
  id: "ambua-nest-agency",
  slug: "ambua-nest",
  name: PLATFORM_AGENCY_NAME,
  displayName: PLATFORM_AGENCY_NAME,
  phone: "0722712935",
  isPlatformOwner: true,
  isPrimary: true,
};

function instructionFor(branding: AssistantBranding) {
  return buildSystemInstruction({
    branding,
    identity: {
      verified: false,
      role: "guest",
      actorName: "Unverified Visitor",
      scopeSummary: "Public information only",
    },
    pathname: "/",
    liveUnits: "",
  });
}

// ---- Ambua Nest Realty ---------------------------------------------------

test("the platform workspace keeps Ambua Nest Realty branding and rails", () => {
  const branding = buildAssistantBranding(PLATFORM_INPUT);
  assert.equal(branding.isPlatform, true);
  assert.equal(branding.agencyName, PLATFORM_AGENCY_NAME);
  assert.equal(branding.till, "9597373");
  assert.equal(branding.paybill, "247247");
  assert.equal(branding.paybillAccount, "407352");
  assert.equal(branding.sendMoneyPhone, "0722712935");
  assert.ok(branding.deskPhones.includes("0718654762"));
  assert.ok(branding.deskPhones.includes("0719682059"));
  const rails = branding.paymentLines.join("\n");
  assert.match(rails, /Till: 9597373/);
  assert.match(rails, /Paybill: 247247 · Account number: 407352/);
  assert.match(rails, /Beavon Atambo/);
});

test("the public welcome and chips are the approved English wording", () => {
  const branding = platformBranding();
  assert.equal(
    branding.welcome,
    "Hello! 👋 Welcome to our property & rent desk. Looking for a house, or need your rent invoice or property report? Let me know how I can help."
  );
  assert.equal(branding.welcome, WELCOME_PUBLIC);
  assert.deepEqual(branding.quickReplies, [
    "Available bedsitters in Eldoret",
    "Send my rent invoice",
    "How are my plots doing this month?",
  ]);
  assert.deepEqual(branding.quickReplies, [...DEFAULT_QUICK_REPLIES]);
  assertEnglish(branding.welcome, "welcome");
  for (const chip of branding.quickReplies) assertEnglish(chip, "quick reply");
});

test("the platform prompt carries the official rate card, rails and policies", () => {
  const prompt = instructionFor(platformBranding());
  for (const expected of [
    "9597373",
    "247247",
    "407352",
    "0722712935",
    "0718654762",
    "0719682059",
    "@ambuanestrealty",
    PLATFORM_HOUSE_FINDER_NAME,
    "portal.ambuanestrealty.co.ke",
    "PROPERTY VIEWING FEES",
    "CUSTOM HOUSE-HUNTING",
    "Commitment Fee",
    "single rooms",
    "English ONLY",
    "Never reply in Swahili or Sheng",
  ]) {
    assert.ok(prompt.includes(expected), `platform prompt is missing "${expected}"`);
  }
  // Every printed viewing tier and scouting tier must be quotable verbatim.
  for (const tier of VIEWING_FEE_TIERS) {
    assert.ok(prompt.includes(tier.label), `missing viewing tier "${tier.label}"`);
  }
  for (const tier of SCOUTING_FEE_TIERS) {
    assert.ok(
      prompt.includes(tier.label),
      `missing scouting tier "${tier.label}"`
    );
  }
  // Policies the desk must be able to state.
  assert.match(prompt, /transport expenses and time\/displacement costs/);
  assert.match(prompt, /not to give notice to their current landlord/);
  // Quote only the matching tier.
  assert.match(prompt, /Quote ONLY the tier that matches/);
});

// ---- Any other agency ----------------------------------------------------

test("another agency is branded with its own name, contacts and rails", () => {
  const branding = buildAssistantBranding(OTHER_AGENCY_INPUT);
  assert.equal(branding.isPlatform, false);
  assert.equal(branding.agencyName, "Lakeview Property Management");
  assert.equal(
    branding.welcome,
    "Hello! 👋 Welcome to Lakeview Property Management. How can I help you today?"
  );
  assertEnglish(branding.welcome, "agency welcome");
  assert.equal(branding.headerTitle, "Lakeview Property Management Desk");
  assert.equal(branding.initials, "LP");
  assert.deepEqual(branding.deskPhones, ["0733111222", "0733333444"]);
  assert.equal(branding.till, "445566");
  assert.equal(branding.paybill, "880099");
  assert.match(branding.paymentLines.join("\n"), /Till: 445566/);
  assert.match(branding.paymentLines.join("\n"), /Paybill: 880099 · Account: LAKEVIEW/);
  assert.match(branding.paymentLines.join("\n"), /Equity/);

  // Nothing at all about the platform brand or its money.
  assertNoPlatformMarkers(JSON.stringify(branding), "agency branding");
});

test("another agency's prompt never carries the platform rate card or rails", () => {
  const branding = buildAssistantBranding(OTHER_AGENCY_INPUT);
  const prompt = instructionFor(branding);

  assertNoPlatformMarkers(prompt, "agency prompt");
  assert.equal(prompt.includes("PROPERTY VIEWING FEES"), false);
  assert.equal(prompt.includes("CUSTOM HOUSE-HUNTING"), false);
  // "Commitment Fee" only exists on the platform rate card; an outside agency
  // must not be given Ambua Nest's scouting terms.
  assert.equal(prompt.includes("Commitment Fee"), false);

  assert.ok(prompt.includes("Lakeview Property Management"));
  assert.ok(prompt.includes("0733111222"));

  // The platform marketplace feed is not this agency's stock.
  const withFeed = buildSystemInstruction({
    branding,
    identity: {
      verified: false,
      role: "guest",
      actorName: "Unverified Visitor",
      scopeSummary: "Public information only",
    },
    pathname: "/",
    liveUnits: "- ID: house-123 | Title: Bedsitter Kesses | Rent: KES 4,500",
  });
  assert.equal(withFeed.includes("house-123"), false);
  assert.match(withFeed, /not available in this workspace/);
  assert.ok(prompt.includes("Till: 445566"));
  assert.ok(prompt.includes("English ONLY"));
  assert.match(prompt, /BRAND ISOLATION/);
});

test("another agency that never set its own number is quoted none", () => {
  const branding = buildAssistantBranding({
    id: "quiet-agency",
    name: "Quiet Homes",
    // The seeded platform default — must be suppressed, not inherited.
    phone: "0722712935",
    secondaryPhone: "0718442910",
    paybillNumber: "",
    tillNumber: "",
    isPlatformOwner: false,
    isPrimary: false,
  });
  assert.deepEqual(branding.deskPhones, []);
  assert.deepEqual(branding.paymentLines, []);
  assert.equal(
    deskContactPhrase(branding),
    "contact the desk on this chat"
  );

  const prompt = instructionFor(branding);
  assertNoPlatformMarkers(prompt, "quiet agency prompt");
  assert.match(prompt, /not published in this workspace/);
  assert.match(prompt, /Never invent a Till, Paybill/);
});

test("the primary workspace flag wins even if the name was edited", () => {
  assert.equal(
    isPlatformAgency({
      id: "x",
      name: "Some Other Name",
      isPrimary: true,
      isPlatformOwner: false,
    }),
    true
  );
  // …and a renamed platform workspace still resolves by slug.
  assert.equal(
    isPlatformAgency({ id: "y", slug: "ambua-nest", name: "Renamed" }),
    true
  );
  assert.equal(
    isPlatformAgency({ id: "z", name: "Lakeview Property Management" }),
    false
  );
});

test("desk contact phrasing never borrows a number", () => {
  const platform = platformBranding();
  assert.match(deskContactPhrase(platform), /0722712935/);
  assert.equal(whatsAppHref("0722712935"), "https://wa.me/254722712935");
  assert.equal(whatsAppHref("+254 733 111 222"), "https://wa.me/254733111222");
  assert.equal(whatsAppHref(""), "");
});

// ---- Rate card numbers ---------------------------------------------------

test("viewing fees follow the printed tiers exactly", () => {
  assert.equal(quoteViewingFee("bedsitter", 4_999)?.fee, 1_500);
  assert.equal(quoteViewingFee("bedsitter", 5_000)?.fee, 2_000);
  assert.equal(quoteViewingFee("bedsitter", 9_000)?.fee, 2_000);
  assert.equal(quoteViewingFee("one_bedroom", 19_999)?.fee, 2_500);
  assert.equal(quoteViewingFee("one_bedroom", 20_000)?.fee, 3_000);
  assert.equal(quoteViewingFee("one_bedroom", 29_999)?.fee, 3_000);
  assert.equal(quoteViewingFee("two_bedroom", 30_000)?.fee, 4_500);
  assert.equal(quoteViewingFee("two_bedroom", 39_999)?.fee, 4_500);
  assert.equal(quoteViewingFee("shop", 40_000)?.fee, 6_000);
  assert.equal(quoteViewingFee("shop", 49_999)?.fee, 6_000);
  assert.equal(quoteViewingFee("shop", 50_000)?.fee, 7_500);
  assert.equal(quoteViewingFee("one_bedroom", 69_999)?.fee, 7_500);
  // Above the printed card the desk quotes separately.
  assert.equal(quoteViewingFee("two_bedroom", 70_000), null);
  // A cheap 2-bedroom falls into the standard band, as the card reads.
  assert.equal(quoteViewingFee("two_bedroom", 15_000)?.fee, 2_500);
});

test("custom house-hunting fees follow the printed budget tiers", () => {
  const cases: Array<[number, number, number, number, number]> = [
    // budget, standard, discounted, commitment, balance
    [0, 1_500, 1_000, 500, 500],
    [4_999, 1_500, 1_000, 500, 500],
    [5_000, 2_000, 2_000, 1_000, 1_000],
    [11_999, 2_000, 2_000, 1_000, 1_000],
    [12_000, 2_500, 2_500, 1_000, 1_500],
    [19_999, 2_500, 2_500, 1_000, 1_500],
    [20_000, 3_000, 2_500, 1_500, 1_000],
    [29_999, 3_000, 2_500, 1_500, 1_000],
    [30_000, 4_500, 4_000, 1_500, 2_500],
    [39_999, 4_500, 4_000, 1_500, 2_500],
    [40_000, 6_000, 5_500, 1_500, 4_000],
    [49_999, 6_000, 5_500, 1_500, 4_000],
    [50_000, 7_500, 7_000, 1_500, 5_500],
    [69_999, 7_500, 7_000, 1_500, 5_500],
  ];
  for (const [budget, standard, discounted, commitment, balance] of cases) {
    const tier = quoteScoutingFee(budget);
    assert.ok(tier, `no tier for budget ${budget}`);
    assert.equal(tier.standard, standard, `standard @ ${budget}`);
    assert.equal(tier.discounted, discounted, `discounted @ ${budget}`);
    assert.equal(tier.commitment, commitment, `commitment @ ${budget}`);
    assert.equal(tier.balance, balance, `balance @ ${budget}`);
    // The two instalments must always add up to the discounted fee.
    assert.equal(
      tier.commitment + tier.balance,
      tier.discounted,
      `instalments @ ${budget}`
    );
  }
  assert.equal(quoteScoutingFee(70_000), null);
});

test("the rendered rate card is English and free of rival branding", () => {
  const card = renderRateCardPrompt();
  assertEnglish(card, "rate card");
  assert.match(card, /PROPERTY VIEWING FEES/);
  assert.match(card, /CUSTOM HOUSE-HUNTING/);
  assert.equal(card.includes("Swahili"), false);
});

// ---- Wiring: speed, branding and no self-fetch ---------------------------

test("the engine keeps thinking off, a deadline, and workspace branding", () => {
  const engine = readRepo("src/lib/assistant/engine.ts");
  assert.match(engine, /thinkingBudget:\s*0/);
  assert.match(engine, /AbortSignal\.timeout/);
  assert.match(engine, /buildSystemInstruction\(/);
  assert.match(engine, /branding: input\.branding/);
  assert.match(engine, /gemini-3\.5-flash-lite/);
  // The retired model must never be *selected* again.
  assert.equal(/model:\s*"gemini-2\.5-flash"/.test(engine), false);
  assert.equal(/\|\|\s*"gemini-2\.5-flash"/.test(engine), false);
  // No leftover hard-coded platform desk number in the fallbacks.
  assert.equal(engine.includes("0722712935"), false);
});

test("the desk model is GEMINI_MODEL with gemini-3.5-flash-lite as the default", () => {
  const engine = readRepo("src/lib/assistant/engine.ts");
  // Env override first, then the retired ASSISTANT_MODEL name, then the default.
  assert.match(engine, /process\.env\.GEMINI_MODEL/);
  assert.match(engine, /process\.env\.ASSISTANT_MODEL/);
  assert.match(engine, /DEFAULT_ASSISTANT_MODEL = "gemini-3\.5-flash-lite"/);
  assert.match(engine, /"gemini-flash-latest"/);
});

test("a 404 NOT_FOUND retries once on a supported model instead of falling back", () => {
  const engine = readRepo("src/lib/assistant/engine.ts");
  // The 404 classifier must read the status out of the SDK error AND out of the
  // raw body text (`{"error":{"code":404,...,"status":"NOT_FOUND"}}`).
  assert.match(engine, /function isNotFound\(error: unknown\)/);
  assert.match(engine, /NOT_FOUND/);
  assert.match(engine, /const status = errorStatus\(error\)/);
  assert.match(engine, /return status === 404/);
  assert.match(engine, /nextModelAfter404/);
  assert.match(engine, /retiredModels\.add\(model\)/);
  // The old code only knew how to repair a 400; a 404 must be repairable too.
  assert.match(engine, /if \(fallbackModel\)/);
});

test("round 2 echoes the model's candidate.content verbatim, signatures included", () => {
  const engine = readRepo("src/lib/assistant/engine.ts");
  // Function calls are read from candidate.content.parts, so thoughtSignature
  // parts survive into the echoed model turn.
  assert.match(engine, /candidates\?\.\[0\]\?\.content/);
  assert.match(engine, /contents\.push\(candidateContent\)/);
  assert.match(engine, /candidateParts/);
  assert.match(engine, /thoughtSignature/);
  // The functionResponse turn is still a user turn with one part per call.
  assert.match(engine, /contents\.push\(\{ role: "user", parts: responseParts \}\)/);
});

test("the listings feed reads PostgreSQL instead of fetching itself", () => {
  const listings = readRepo("src/lib/assistant/listings.ts");
  assert.equal(/await\s+fetch\(|\bfetch\(/.test(listings), false);
  assert.match(listings, /withDatabaseReady/);
  assert.match(listings, /LIVE_UNITS_TTL_MS/);
});

test("both chat routes resolve branding from the verified workspace", () => {
  const assistantRoute = readRepo("src/app/api/assistant/route.ts");
  assert.match(assistantRoute, /assistantBrandingForIdentity/);
  assert.match(assistantRoute, /runAssistantTurn\(\{[\s\S]*branding/);
  assert.equal(assistantRoute.includes("0722712935"), false);
  assert.equal(assistantRoute.includes("Sawa"), false);
  assert.equal(assistantRoute.includes("Karibu"), false);

  const whatsappRoute = readRepo("src/app/api/whatsapp/ai/route.ts");
  assert.match(
    whatsappRoute,
    /resolveAssistantBrandingForRequest\(\{ whatsappAgencyId: identity\.agencyId \}\)/
  );
  assert.match(whatsappRoute, /runAssistantTurn\(\{[\s\S]*branding/);
});

test("the widget ships English starter chips and no hard-coded brand copy", () => {
  const widget = readRepo("src/components/PortalAiAssistant.tsx");
  assert.match(widget, /DEFAULT_QUICK_REPLIES/);
  assert.match(widget, /WELCOME_PUBLIC/);
  assert.match(widget, /\/api\/assistant\/branding/);
  for (const chip of DEFAULT_QUICK_REPLIES) {
    assert.equal(widget.includes(chip), false, "chips come from the server module");
  }
  for (const word of ["Habari", "Karibu", "Natafuta", "Nipee", "Sawa"]) {
    assert.equal(widget.includes(word), false, `widget still contains "${word}"`);
  }
});

test("the OTP text uses the workspace name, not the platform's", () => {
  const otp = readRepo("src/lib/assistant/otp.ts");
  assert.match(otp, /agencyName/);
  assert.equal(/Ambua Nest security check/.test(otp), false);
});

test("desk phones never repeat the same number in different spellings", () => {
  const branding = buildAssistantBranding({
    id: "ambua-nest-agency",
    name: "Ambua Nest Realty",
    isPlatformOwner: true,
    isPrimary: true,
    phone: "+254718654762",
    secondaryPhone: "0718654762",
  });
  const phrase = deskContactPhrase(branding);
  const hits = [
    ...phrase.matchAll(/0718654762|\+254718654762|254718654762/g),
  ];
  assert.equal(hits.length, 1, `expected one desk number, got: ${phrase}`);
  assert.equal(phoneDedupeKey("+254 718 654 762"), phoneDedupeKey("0718654762"));
  assert.equal(
    deskContactPhrase({
      ...branding,
      deskPhones: ["0718654762", "+254718654762", "0722712935"],
    }),
    "call or WhatsApp the desk on 0718654762 or 0722712935"
  );
});

test("an agency admin asking for a tenant's own invoice gets a clarification", () => {
  assert.equal(isTenantSelfServiceRequest("Send my rent invoice"), true);
  assert.equal(isTenantSelfServiceRequest("what is my balance"), true);
  // Named-tenant and report requests stay with the tools.
  assert.equal(
    isTenantSelfServiceRequest("send the invoice for Grace Wanjiku Kamau"),
    false
  );
  assert.equal(isTenantSelfServiceRequest("pull my plot report"), false);

  const branding = buildAssistantBranding({
    id: "ambua-nest-agency",
    name: "Ambua Nest Realty",
    isPlatformOwner: true,
    isPrimary: true,
    phone: "+254718654762",
    secondaryPhone: "0718654762",
  });
  const reply = adminTenantActionReply(
    {
      verified: true,
      source: "session",
      agencyId: "ambua-nest-agency",
      role: "admin",
      actorName: "Beavon",
      landlordName: "",
      tenantId: "",
      staffUserId: "",
      staffRole: "",
      phone: "",
      scopeSummary: "Dashboard session (Beavon)",
    },
    branding
  );
  assert.match(reply, /signed in as the agency admin/);
  assert.match(reply, /plot report/);
  assert.match(reply, /specific tenant/);
  assert.equal((reply.match(/0718654762|254718654762/g) ?? []).length <= 1, true);
});

test("thinking is switched off only on Flash models and retried once on a 400", () => {
  const engine = readRepo("src/lib/assistant/engine.ts");
  assert.match(engine, /\/flash\/i\.test\(model\)/);
  assert.match(engine, /isInvalidArgument\(error\)/);
  assert.match(engine, /console\.error\("\[\/api\/assistant\] error:", error\)/);
  const route = readRepo("src/app/api/assistant/route.ts");
  assert.match(route, /console\.error\("\[\/api\/assistant\] error:", error\)/);
});
