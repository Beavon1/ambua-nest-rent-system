/**
 * Assistant tool-layer guard tests.
 *
 * No database and no Gemini key are required: these assertions cover the
 * decisions that must be right *before* any query runs — how a raw phone is
 * normalised, and which tools each role is even offered. A bug in either is a
 * cross-tenant data leak, so they are pinned here.
 *
 * Run with: npm run test:assistant-tools
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  assistantIdentityFromActor,
  canSeeAgencyPortfolio,
  normalizeKenyanPhone,
  samePhone,
  type AssistantIdentity,
} from "../src/lib/assistant/identity";
import type { ActorContext } from "../src/lib/rbac";

function identity(overrides: Partial<AssistantIdentity>): AssistantIdentity {
  return {
    verified: true,
    source: "session",
    agencyId: "agency-a",
    role: "admin",
    actorName: "Test",
    landlordName: "",
    tenantId: "",
    staffUserId: "",
    staffRole: "agency_owner",
    phone: "",
    scopeSummary: "test",
    ...overrides,
  };
}

test("normalizeKenyanPhone accepts every shape a tenant actually types", () => {
  const expected = "254722712935";
  for (const raw of [
    "0722712935",
    "722712935",
    "+254722712935",
    "254722712935",
    "254-722-712935",
    "0722 712 935",
    " 0722712935 ",
    "(0722) 712-935",
  ]) {
    assert.equal(normalizeKenyanPhone(raw), expected, `raw=${JSON.stringify(raw)}`);
  }
});

test("normalizeKenyanPhone rejects anything that cannot be a Kenyan mobile", () => {
  for (const raw of ["", "  ", "072271293", "07227129351", "0207227129", "abc", "12345", "+447700900123"]) {
    assert.equal(normalizeKenyanPhone(raw), "", `raw=${JSON.stringify(raw)}`);
  }
});

test("normalizeKenyanPhone handles the 01xx Airtel/Telkom range", () => {
  assert.equal(normalizeKenyanPhone("0110000000"), "254110000000");
  assert.equal(normalizeKenyanPhone("+254110000000"), "254110000000");
});

test("samePhone matches across notations and refuses strangers", () => {
  assert.equal(samePhone("0722712935", "254722712935"), true);
  assert.equal(samePhone("+254 722 712 935", "0722712935"), true);
  assert.equal(samePhone("0722712935", "0722712936"), false);
  // Two unparseable numbers must never be treated as a match — the classic
  // "" === "" bypass.
  assert.equal(samePhone("", ""), false);
  assert.equal(samePhone("abc", "xyz"), false);
  assert.equal(samePhone(null, undefined), false);
});

test("an unverified caller can never see the agency portfolio", () => {
  assert.equal(canSeeAgencyPortfolio(identity({ verified: false })), false);
  assert.equal(canSeeAgencyPortfolio(identity({ role: "tenant" })), false);
  assert.equal(canSeeAgencyPortfolio(identity({ role: "landlord" })), false);
  assert.equal(canSeeAgencyPortfolio(identity({ role: "guest" })), false);
});

test("a field agent is admin for reads but cannot see commission/payouts", () => {
  assert.equal(
    canSeeAgencyPortfolio(identity({ role: "admin", staffRole: "field_agent" })),
    false
  );
  assert.equal(
    canSeeAgencyPortfolio(identity({ role: "admin", staffRole: "office_manager" })),
    true
  );
  assert.equal(
    canSeeAgencyPortfolio(identity({ role: "admin", staffRole: "agency_owner" })),
    true
  );
  // Legacy shared-code owner login carries no staffRole.
  assert.equal(
    canSeeAgencyPortfolio(identity({ role: "admin", staffRole: "" })),
    true
  );
});

test("tool declarations are withheld by role", async () => {
  const { buildToolDeclarations } = await import("../src/lib/assistant/tools");
  const names = (overrides: Partial<AssistantIdentity>) =>
    buildToolDeclarations(identity(overrides))
      .map((d) => d.name ?? "")
      .sort();

  // Unverified visitor: no financial tool is offered at all.
  assert.deepEqual(names({ verified: false, role: "guest" }), []);

  // Tenant: own invoice + own receipt only.
  assert.deepEqual(names({ role: "tenant", tenantId: "t1" }), [
    "lookup_tenant_invoice",
    "send_tenant_receipt_whatsapp",
  ]);

  // Landlord: own statement only.
  assert.deepEqual(names({ role: "landlord", landlordName: "Benedict Nyatangi" }), [
    "lookup_landlord_report",
    "send_landlord_report_whatsapp",
  ]);

  // Owner: everything.
  assert.deepEqual(names({ role: "admin", staffRole: "agency_owner" }), [
    "lookup_agent_portfolio_report",
    "lookup_landlord_report",
    "lookup_tenant_invoice",
    "send_agent_report_whatsapp",
    "send_landlord_report_whatsapp",
    "send_tenant_receipt_whatsapp",
  ]);

  // Field agent: no portfolio/payout tools.
  const fieldAgent = names({ role: "admin", staffRole: "field_agent" });
  assert.equal(fieldAgent.includes("lookup_agent_portfolio_report"), false);
  assert.equal(fieldAgent.includes("send_agent_report_whatsapp"), false);
  assert.equal(fieldAgent.includes("lookup_tenant_invoice"), true);
});

test("no tool declaration exposes an identity field as a parameter", async () => {
  const { buildToolDeclarations } = await import("../src/lib/assistant/tools");
  const forbidden = [
    "agency_id",
    "agencyId",
    "workspace_id",
    "workspaceId",
    "role",
    "tenant_id",
    "tenantId",
    "landlord_name ",
    "phone ",
    "to",
    "recipient",
  ];

  const declarations = buildToolDeclarations(
    identity({ role: "admin", staffRole: "agency_owner" })
  );
  for (const declaration of declarations) {
    const schema = declaration.parametersJsonSchema as
      | { properties?: Record<string, unknown> }
      | undefined;
    const params = Object.keys(schema?.properties ?? {});
    for (const param of params) {
      // Only explicitly-scoped *lookup hints* are allowed, and they are always
      // re-resolved against the scoped payload inside the executor.
      assert.ok(
        ["tenant_phone", "landlord_name", "payment_id"].includes(param),
        `tool ${declaration.name} exposes unexpected parameter "${param}"`
      );
      assert.equal(
        forbidden.includes(param),
        false,
        `tool ${declaration.name} exposes identity parameter "${param}"`
      );
    }
  }
});

test("OTP fails closed when ASSISTANT_OTP_SECRET is missing", async () => {
  const previous = process.env.ASSISTANT_OTP_SECRET;
  delete process.env.ASSISTANT_OTP_SECRET;
  const { isOtpConfigured, verifyOtpChallenge } = await import(
    "../src/lib/assistant/otp"
  );
  assert.equal(isOtpConfigured(), false);

  // No database call is reached: the guard returns before any query.
  const result = await verifyOtpChallenge({ challengeId: "otp-x", code: "1234" });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "not_configured");

  if (previous === undefined) delete process.env.ASSISTANT_OTP_SECRET;
  else process.env.ASSISTANT_OTP_SECRET = previous;
});

test("OTP is enabled only with a secret of adequate length", async () => {
  const previous = process.env.ASSISTANT_OTP_SECRET;
  const { isOtpConfigured } = await import("../src/lib/assistant/otp");

  process.env.ASSISTANT_OTP_SECRET = "too-short";
  assert.equal(isOtpConfigured(), false, "a short secret must stay disabled");

  process.env.ASSISTANT_OTP_SECRET = "a".repeat(32);
  assert.equal(isOtpConfigured(), true);

  if (previous === undefined) delete process.env.ASSISTANT_OTP_SECRET;
  else process.env.ASSISTANT_OTP_SECRET = previous;
});

test("generateOtpCode is always exactly 4 digits, leading zeros included", async () => {
  const { generateOtpCode, OTP_CODE_LENGTH } = await import(
    "../src/lib/assistant/otp"
  );
  const seen = new Set<string>();
  for (let i = 0; i < 500; i += 1) {
    const code = generateOtpCode();
    assert.equal(code.length, OTP_CODE_LENGTH, `code=${code}`);
    assert.match(code, /^\d{4}$/);
    seen.add(code);
  }
  // 500 draws from 10,000 values should produce plenty of variety; a constant
  // would mean the RNG is not wired up.
  assert.ok(seen.size > 50, `only ${seen.size} distinct codes in 500 draws`);
});

test("an empty or malformed OTP session resolves to nobody", async () => {
  const { resolveOtpSessionIdentity } = await import("../src/lib/assistant/otp");
  assert.equal(await resolveOtpSessionIdentity(""), null);
  assert.equal(await resolveOtpSessionIdentity("   "), null);
  // Too short to be one of our 32-byte tokens.
  assert.equal(await resolveOtpSessionIdentity("abc"), null);
});

function actor(overrides: Partial<ActorContext>): ActorContext {
  return {
    authenticated: true,
    role: "admin",
    agencyId: "agency-a",
    userId: "",
    staffRole: "",
    agencyExplicit: true,
    landlordName: "",
    caretakerName: "",
    tenantId: "",
    actorName: "",
    sessionId: "",
    expiresAt: "",
    ...overrides,
  };
}

test("a logged-in dashboard session auto-verifies without OTP", () => {
  // Agency owner / legacy shared-code login.
  const owner = assistantIdentityFromActor(
    actor({ actorName: "Beavon", staffRole: "" })
  );
  assert.equal(owner?.verified, true);
  assert.equal(owner?.source, "session");
  assert.equal(owner?.agencyId, "agency-a");
  assert.equal(owner?.role, "admin");
  assert.equal(owner?.staffRole, "agency_owner");

  // Team member (office manager) — verified for the same workspace.
  const manager = assistantIdentityFromActor(
    actor({ actorName: "Daniel", userId: "user-1", staffRole: "office_manager" })
  );
  assert.equal(manager?.verified, true);
  assert.equal(manager?.role, "admin");
  assert.equal(manager?.staffUserId, "user-1");
  assert.equal(manager?.staffRole, "office_manager");

  // Landlord and tenant portal sessions carry their own scope.
  const landlord = assistantIdentityFromActor(
    actor({ role: "landlord", landlordName: "Benedict Nyatangi" })
  );
  assert.equal(landlord?.verified, true);
  assert.equal(landlord?.role, "landlord");
  assert.equal(landlord?.landlordName, "Benedict Nyatangi");

  const tenant = assistantIdentityFromActor(
    actor({ role: "tenant", tenantId: "ten-1", actorName: "Grace" })
  );
  assert.equal(tenant?.verified, true);
  assert.equal(tenant?.role, "tenant");
  assert.equal(tenant?.tenantId, "ten-1");
});

test("caretaker, scout and signed-out sessions get no financial scope", () => {
  assert.equal(
    assistantIdentityFromActor(actor({ role: "caretaker", caretakerName: "Dan" })),
    null
  );
  assert.equal(
    assistantIdentityFromActor(actor({ role: "scout_only", userId: "scout-1" })),
    null
  );
  assert.equal(
    assistantIdentityFromActor(actor({ authenticated: false })),
    null
  );
  // A session with no workspace is never verified.
  assert.equal(
    assistantIdentityFromActor(actor({ agencyId: "" })),
    null
  );
});
