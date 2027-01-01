/**
 * Public `/houses` house-hunter assistant tests.
 *
 * Pins the three guarantees of the Ambua Nest Desk on the public listings feed:
 *   1. Only house-hunter tools exist there (available units, listing facts,
 *      viewing/scouting fees, booking steps) — no landlord, tenant, payout or
 *      ledger tool can be declared or executed, even with a verified cookie.
 *   2. Active-listing context from a listing card is sanitized and rendered
 *      with exact public facts (code, area, rent, deposit, viewing fee).
 *   3. Ambua Nest Realty branding is retained and no OTP/financial verification
 *      is offered on the public feed.
 *
 * Pure imports only (no database, no Gemini key).
 *
 * Run with: npm run test:public-feed-assistant
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { FunctionDeclaration, GoogleGenAI } from "@google/genai";

import {
  formatListingContextForPrompt,
  isPublicFeedPath,
  sanitizePublicListingContext,
} from "../src/lib/assistant/public-context";
import {
  PUBLIC_TOOL_DECLARATIONS,
  PUBLIC_TOOL_NAMES,
  executePublicTool,
} from "../src/lib/assistant/public-tools";
import {
  PLATFORM_HOUSE_FINDER_NAME,
  PUBLIC_FEED_QUICK_REPLIES,
  WELCOME_PUBLIC_FEED,
  platformBranding,
} from "../src/lib/assistant/branding";
import { buildSystemInstruction } from "../src/lib/assistant/prompt";
import { createToolRuntime } from "../src/lib/assistant/tools";
import { runAssistantTurn, setAssistantModelClientForTests } from "../src/lib/assistant/engine";
import type { AssistantIdentity } from "../src/lib/assistant/identity";

const ROOT = path.join(import.meta.dirname, "..");
const readRepo = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

// Keep the public listing cache fresh so tool tests never attempt a DB connection.
(globalThis as typeof globalThis & {
  __ambuaNestAssistantLiveUnits?: { at: number; value: string; units: unknown[] };
}).__ambuaNestAssistantLiveUnits = { at: Date.now(), value: "", units: [] };

const verifiedAdmin: AssistantIdentity = {
  verified: true,
  source: "session",
  agencyId: "agency-a",
  role: "admin",
  actorName: "Beavon",
  landlordName: "",
  tenantId: "",
  staffUserId: "staff-1",
  staffRole: "agency_owner",
  phone: "",
  scopeSummary: "Dashboard session",
};

const activeContext = sanitizePublicListingContext({
  listingCode: "ANR-ELD-013",
  title: "1 Bedroom near Tamasha M-Pesa Till: 9597373",
  area: "Kisumu Road",
  rentKes: 12000,
  depositKes: 12000,
  viewingFeeKes: 2000,
  availabilityStatus: "available",
});

// ---- Context sanitization -------------------------------------------------

test("public feed path detection covers /houses and its deep links", () => {
  assert.equal(isPublicFeedPath("/houses"), true);
  assert.equal(isPublicFeedPath("/houses/"), true);
  assert.equal(isPublicFeedPath("/houses?listing=ANR-ELD-013"), true);
  assert.equal(isPublicFeedPath("/portal/tenant/abc"), false);
  assert.equal(isPublicFeedPath("/dashboard"), false);
});

test("active listing context keeps public facts and strips internal payment copy", () => {
  assert.ok(activeContext);
  assert.equal(activeContext.listingCode, "ANR-ELD-013");
  assert.equal(activeContext.area, "Kisumu Road");
  assert.equal(activeContext.rentKes, 12000);
  assert.equal(activeContext.depositKes, 12000);
  assert.equal(activeContext.viewingFeeKes, 2000);
  assert.equal(activeContext.availabilityStatus, "available");
  assert.equal(activeContext.title.includes("9597373"), false);
  assert.equal(activeContext.title.includes("Till"), false);

  const prompt = formatListingContextForPrompt(activeContext);
  for (const expected of ["ANR-ELD-013", "Kisumu Road", "KES 12,000", "Viewing fee: KES 2,000", "/houses?listing=ANR-ELD-013"]) {
    assert.ok(prompt.includes(expected), `prompt missing ${expected}`);
  }
});

test("invalid or hostile listing context is rejected", () => {
  assert.equal(sanitizePublicListingContext(null), null);
  assert.equal(sanitizePublicListingContext({ listingCode: "NOT-A-CODE" }), null);
  const cleaned = sanitizePublicListingContext({ listingCode: "ANR-ELD-013", rentKes: -5, viewingFeeKes: "free" });
  assert.equal(cleaned?.rentKes, null);
  assert.equal(cleaned?.viewingFeeKes, null);
});

// ---- Tool scoping ---------------------------------------------------------

test("public feed declares only the four house-hunter tools, never financial tools", () => {
  const declared = PUBLIC_TOOL_DECLARATIONS.map((d) => d.name);
  assert.deepEqual(declared, [...PUBLIC_TOOL_NAMES]);
  for (const name of declared) {
    assert.equal(/invoice|balance|receipt|landlord|tenant|payout|ledger|commission|portfolio/i.test(name ?? ""), false);
  }
  for (const declaration of PUBLIC_TOOL_DECLARATIONS) {
    const schema = declaration.parametersJsonSchema as { properties?: Record<string, unknown> } | undefined;
    for (const param of Object.keys(schema?.properties ?? {})) {
      assert.equal(/agency|workspace|role|tenant|landlord|phone|to$|recipient/i.test(param), false);
    }
  }
});

test("the public feed runtime ignores verified admin credentials", async () => {
  const runtime = createToolRuntime(verifiedAdmin, "2027-01", platformBranding(), {
    surface: "public_feed",
    listingContext: activeContext,
  });
  assert.deepEqual(
    runtime.declarations.map((d) => d.name).sort(),
    [...PUBLIC_TOOL_NAMES].sort()
  );
  for (const forbidden of [
    "lookup_landlord_report",
    "send_landlord_report_whatsapp",
    "lookup_agent_portfolio_report",
    "send_agent_report_whatsapp",
    "get_my_invoice",
    "get_my_balance",
    "lookup_tenant_invoice",
    "send_tenant_receipt_whatsapp",
  ]) {
    const result = await runtime.execute(forbidden, {});
    assert.equal(result.data.error, "not_permitted", `${forbidden} must be refused`);
  }
});

test("public listing tools answer using the active card and the rate card", async () => {
  const context = { branding: platformBranding(), listingContext: activeContext };

  const details = await executePublicTool("get_listing_details", {}, context);
  assert.equal(details.data.listingCode, "ANR-ELD-013");
  assert.equal(details.data.monthlyRentKes, 12000);
  assert.equal(details.data.viewingFeeKes, 2000);

  const fee = await executePublicTool("quote_house_hunter_fee", { service: "viewing" }, context);
  assert.equal(fee.data.exactListingFee, true);
  assert.equal(fee.data.viewingFeeKes, 2000);

  const scouting = await executePublicTool("quote_house_hunter_fee", { service: "scouting", monthly_budget_kes: 12000 }, context);
  assert.equal(scouting.data.ok, true);
  assert.equal(scouting.data.commitmentFeeKes, 1000);

  const steps = await executePublicTool("get_viewing_and_scouting_steps", {}, context);
  assert.match(String(steps.data.bookingSteps), /Book Viewing/);
  assert.match(String(steps.data.scoutingSteps), /House Request/);

  const blocked = await executePublicTool("lookup_landlord_report", {}, context);
  assert.equal(blocked.data.error, "not_permitted");
});

// ---- Prompt + engine wiring -----------------------------------------------

test("the public feed prompt scopes the desk and includes active listing facts", () => {
  const prompt = buildSystemInstruction({
    branding: platformBranding(),
    identity: {
      verified: false,
      role: "guest",
      actorName: "Public House Hunter",
      scopeSummary: "Public listings feed",
    },
    pathname: "/houses",
    liveUnits: "- Code: ANR-ELD-013 | Rent: KES 12000/mo",
    publicFeed: true,
    listingContext: activeContext,
  });
  assert.match(prompt, /PUBLIC LISTINGS FEED SCOPE/);
  assert.match(prompt, /ACTIVE LISTING ON SCREEN/);
  assert.match(prompt, /ANR-ELD-013/);
  assert.match(prompt, /Viewing fee: KES 2,000/);
  assert.equal(prompt.includes('role="admin"'), false);
  assert.equal(prompt.includes("Verified caller"), false);
});

test("runAssistantTurn passes only public tools on the feed even for a verified identity", async () => {
  process.env.GEMINI_API_KEY = "test-key";
  const recorded: Array<{ tools?: Array<{ functionDeclarations?: FunctionDeclaration[] }>; systemInstruction?: string }> = [];
  const stub = {
    models: {
      generateContent: async (params: {
        config?: {
          tools?: Array<{ functionDeclarations?: FunctionDeclaration[] }>;
          systemInstruction?: string;
        };
      }) => {
        recorded.push({
          tools: params.config?.tools,
          systemInstruction: params.config?.systemInstruction,
        });
        return {
          candidates: [{ content: { role: "model", parts: [{ text: "ANR-ELD-013 is available at KES 12,000 a month with a KES 2,000 viewing fee." }] } }],
          text: "ANR-ELD-013 is available at KES 12,000 a month with a KES 2,000 viewing fee.",
        };
      },
    },
  };
  setAssistantModelClientForTests(stub as unknown as GoogleGenAI);
  try {
    const turn = await runAssistantTurn({
      identity: verifiedAdmin,
      branding: platformBranding(),
      messages: [{ role: "user", content: "Tell me about this listing" }],
      pathname: "/houses",
      period: "2027-01",
      liveUnits: "",
      publicFeed: true,
      listingContext: activeContext,
    });
    assert.equal(turn.provider, "gemini");
    assert.equal(recorded.length, 1);
    const names = (recorded[0].tools?.[0]?.functionDeclarations ?? []).map((d) => d.name);
    assert.deepEqual(names.sort(), [...PUBLIC_TOOL_NAMES].sort());
    assert.match(String(recorded[0].systemInstruction), /PUBLIC LISTINGS FEED SCOPE/);
    assert.match(String(recorded[0].systemInstruction), /ANR-ELD-013/);
  } finally {
    setAssistantModelClientForTests(null);
    delete process.env.GEMINI_API_KEY;
  }
});

// ---- Branding + wiring ----------------------------------------------------

test("the public feed keeps Ambua Nest Desk branding and house-hunter copy", () => {
  assert.equal(platformBranding().headerTitle, "Ambua Nest Desk");
  assert.equal(platformBranding().agencyName, "Ambua Nest Realty");
  assert.match(WELCOME_PUBLIC_FEED, /Ambua Nest Desk/);
  assert.equal(WELCOME_PUBLIC_FEED.includes("invoice"), false);
  assert.equal(WELCOME_PUBLIC_FEED.includes(PLATFORM_HOUSE_FINDER_NAME), false);
  assert.equal(PUBLIC_FEED_QUICK_REPLIES.some((q) => /invoice|plot|report/i.test(q)), false);

  const layout = readRepo("src/app/houses/layout.tsx");
  assert.match(layout, /<PortalAiAssistant publicFeed\s*\/>/);
  const widget = readRepo("src/components/PortalAiAssistant.tsx");
  assert.match(widget, /surface:\s*"public_feed"/);
  assert.match(widget, /--anr-feed-actions-height/);
  assert.match(widget, /isPublicFeedPath/);
  const feed = readRepo("src/components/marketplace/HouseFeed.tsx");
  assert.match(feed, /setFeedAssistantContext/);
  assert.match(feed, /data-listing-actions/);
  const route = readRepo("src/app/api/assistant/route.ts");
  assert.match(route, /sanitizePublicListingContext/);
  assert.match(route, /publicFeed/);
  assert.equal(new RegExp(PLATFORM_HOUSE_FINDER_NAME, "i").test(widget), false);
});
