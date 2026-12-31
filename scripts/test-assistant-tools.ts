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

import type { Content, FunctionCall, GoogleGenAI } from "@google/genai";

import {
  assistantIdentityFromActor,
  canSeeAgencyPortfolio,
  normalizeKenyanPhone,
  samePhone,
  type AssistantIdentity,
} from "../src/lib/assistant/identity";
import { buildAssistantBranding } from "../src/lib/assistant/branding";
import {
  ASSISTANT_MODEL,
  ASSISTANT_MODEL_FALLBACKS,
  DEFAULT_ASSISTANT_MODEL,
  resetAssistantModelState,
  resolveAssistantModel,
  runAssistantTurn,
  setAssistantModelClientForTests,
  thinkingConfigFor,
} from "../src/lib/assistant/engine";
import {
  classifyAgentReportDelivery,
  resolveAgentReportDestination,
} from "../src/lib/assistant/agent-report";
import { safeProviderMessage } from "../src/lib/assistant/tools";
import {
  WHATSAPP_TEXT_LIMIT,
  buildTextMessagePayload,
  sanitizeWhatsAppTextBody,
  type SendWhatsAppTextResult,
} from "../src/lib/whatsapp-send";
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

  // Tenant: own invoice/balance reads + own invoice lookup + own receipt only.
  // `get_my_invoice` / `get_my_balance` are the `(agencyId, tenantId)`-scoped
  // self-service reads added with the WhatsApp multi-tenant work.
  assert.deepEqual(names({ role: "tenant", tenantId: "t1" }), [
    "get_my_balance",
    "get_my_invoice",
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

// ---- Engine: model recovery + round-2 tool-call history -------------------
//
// Grew out of a live outage: `gemini-2.5-flash` was retired for new API keys,
// every generateContent answered 404 NOT_FOUND, and the widget showed the
// generic "something went wrong on my side" bubble. These tests exercise the
// real engine loop against a stub client, so both the model fallback and the
// verbatim `candidate.content` echo (functionCall + thoughtSignature → round 2)
// are pinned without a network call.

// A key only has to *exist*: the stub client never reaches Google.
process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || "test-key-not-real";

const deskBranding = buildAssistantBranding({
  id: "ambua-nest-agency",
  name: "Ambua Nest Realty",
  isPlatformOwner: true,
  isPrimary: true,
  phone: "+254718654762",
  secondaryPhone: "0718654762",
});

/** Unverified visitor: no financial tool is offered, so no query ever runs. */
const guestIdentity: AssistantIdentity = identity({
  verified: false,
  source: "none",
  role: "guest",
  actorName: "",
  staffUserId: "",
  staffRole: "",
  scopeSummary: "Public site",
});

interface RecordedRequest {
  model: string;
  contents: Content[];
  thinkingConfig?: { thinkingBudget?: number };
}

interface StubResponse {
  text?: string;
  functionCalls?: FunctionCall[];
  candidates?: Array<{ content?: Content }>;
}

/** Installs a stub SDK client and records every request the engine makes. */
function stubGemini(
  handler: (request: RecordedRequest) => StubResponse | Error
): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  const stub = {
    models: {
      generateContent: async (params: {
        model: string;
        contents: Content[];
        config?: { thinkingConfig?: { thinkingBudget?: number } };
      }) => {
        const recorded: RecordedRequest = {
          model: params.model,
          contents: params.contents,
          thinkingConfig: params.config?.thinkingConfig,
        };
        requests.push(recorded);
        const result = handler(recorded);
        if (result instanceof Error) throw result;
        return result;
      },
    },
  };
  setAssistantModelClientForTests(stub as unknown as GoogleGenAI);
  return requests;
}

/** Matches the ApiError shape Render logged, status carried in the body. */
function apiError(status: number, body: unknown): Error {
  const error = new Error(
    `Error [ApiError]: ${JSON.stringify({ error: body })}`
  );
  (error as Error & { status?: number }).status = status;
  return error;
}

function runTurn(content: string) {
  return runAssistantTurn({
    identity: guestIdentity,
    branding: deskBranding,
    messages: [{ role: "user", content }],
    pathname: "/",
    period: "2026-12",
    liveUnits: "",
  });
}

test("the desk defaults to gemini-3.5-flash-lite and honours GEMINI_MODEL", () => {
  assert.equal(DEFAULT_ASSISTANT_MODEL, "gemini-3.5-flash-lite");
  assert.equal(ASSISTANT_MODEL_FALLBACKS[0], "gemini-3.5-flash-lite");
  assert.equal(ASSISTANT_MODEL_FALLBACKS.includes("gemini-flash-latest"), true);
  // No GEMINI_MODEL / ASSISTANT_MODEL in the test env: the default applies and
  // the retired 2.5 model is nowhere in the chain.
  assert.equal(ASSISTANT_MODEL, DEFAULT_ASSISTANT_MODEL);
  assert.equal(ASSISTANT_MODEL.includes("2.5"), false);
  resetAssistantModelState();
  assert.equal(resolveAssistantModel(), DEFAULT_ASSISTANT_MODEL);
});

test("a retired model (404 NOT_FOUND) retries on a supported one", async () => {
  resetAssistantModelState();
  const retired = apiError(404, {
    code: 404,
    message:
      "This model models/gemini-3.5-flash-lite is no longer available to new users. Please update your code to use models/gemini-flash-latest for the latest features and improvements.",
    status: "NOT_FOUND",
  });
  const requests = stubGemini((request) =>
    request.model === ASSISTANT_MODEL
      ? retired
      : {
          candidates: [
            { content: { role: "model", parts: [{ text: "Hello from the desk." }] } },
          ],
          text: "Hello from the desk.",
        }
  );

  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    const turn = await runTurn("hi");
    assert.equal(turn.provider, "gemini");
    assert.equal(turn.error, undefined);
    assert.equal(turn.reply, "Hello from the desk.");
    assert.equal(requests.length, 2, "exactly one fallback attempt");
    assert.equal(requests[0].model, ASSISTANT_MODEL);
    assert.notEqual(requests[1].model, ASSISTANT_MODEL);
    // The replacement is a member of the declared fallback chain.
    assert.equal(
      (ASSISTANT_MODEL_FALLBACKS as readonly string[]).includes(requests[1].model),
      true
    );
    // The 404 is remembered: the next turn skips the dead model entirely.
    assert.notEqual(resolveAssistantModel(), ASSISTANT_MODEL);
    assert.equal(errors.length > 0, true, "the 404 is logged for Render");
  } finally {
    console.error = original;
    setAssistantModelClientForTests(null);
    resetAssistantModelState();
  }
});

test("the default model never receives thinkingConfig, so no rejected round-trip", async () => {
  resetAssistantModelState();
  const badKnob = apiError(400, {
    code: 400,
    message: "thinking_config is not supported for this model",
    status: "INVALID_ARGUMENT",
  });
  const requests = stubGemini((request) =>
    request.thinkingConfig
      ? badKnob
      : {
          candidates: [
            { content: { role: "model", parts: [{ text: "Noted." }] } },
          ],
          text: "Noted.",
        }
  );

  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  try {
    const turn = await runTurn("hello");
    assert.equal(turn.provider, "gemini");
    assert.equal(turn.reply, "Noted.");
    assert.equal(requests.length, 1, "no wasted first attempt");
    assert.equal(requests[0].thinkingConfig, undefined);
    assert.equal(
      errors.some((line) => line.includes("rejected thinkingConfig")),
      false,
      "the retry-without-thinking log never fires for this model"
    );
  } finally {
    console.error = original;
    setAssistantModelClientForTests(null);
    resetAssistantModelState();
  }
});

test("round 2 echoes candidate.content verbatim, signature parts included", async () => {
  resetAssistantModelState();
  const modelTurn: Content = {
    role: "model",
    parts: [
      { text: "Checking your invoice.", thought: false },
      {
        functionCall: {
          id: "call-1",
          name: "lookup_tenant_invoice",
          args: { tenant: "self" },
        },
        thoughtSignature: "sig-abc123",
      },
    ],
  };
  let round = 0;
  const requests = stubGemini(() => {
    round += 1;
    if (round === 1) {
      return {
        candidates: [{ content: modelTurn }],
        functionCalls: [
          {
            id: "call-1",
            name: "lookup_tenant_invoice",
            args: { tenant: "self" },
          },
        ],
      };
    }
    return {
      candidates: [
        { content: { role: "model", parts: [{ text: "Your invoice is ready." }] } },
      ],
      text: "Your invoice is ready.",
    };
  });

  try {
    const turn = await runTurn("send my invoice");
    assert.equal(turn.reply, "Your invoice is ready.");
    assert.equal(turn.toolCalls.length, 1);
    assert.equal(turn.toolCalls[0].name, "lookup_tenant_invoice");
    assert.equal(requests.length, 2, "round 2 happened");

    const second = requests[1].contents;
    // ...[user], [model turn], [functionResponse turn]
    const echoedModelTurn = second[second.length - 2];
    const answeredTurn = second[second.length - 1];

    // The model turn is the one Gemini produced — including thoughtSignature.
    assert.deepEqual(echoedModelTurn, modelTurn);
    assert.equal(
      echoedModelTurn.parts?.some((part) => part.thoughtSignature === "sig-abc123"),
      true
    );

    // Round 2 answers as a user turn carrying the matching call id.
    assert.equal(answeredTurn.role, "user");
    assert.equal(answeredTurn.parts?.length, 1);
    assert.equal(
      answeredTurn.parts?.[0]?.functionResponse?.name,
      "lookup_tenant_invoice"
    );
    assert.equal(answeredTurn.parts?.[0]?.functionResponse?.id, "call-1");
  } finally {
    setAssistantModelClientForTests(null);
    resetAssistantModelState();
  }
});

/* ----------------------------------------------------------------------------
 * send_agent_report_whatsapp — recipient resolution, body hygiene, failure
 * classification and the Graph payload shape.
 * ------------------------------------------------------------------------- */

const SHARED_CODE_DESTINATION = {
  identityPhone: "",
  staffPhone: "",
  workspacePhone: "0711 456 789",
  agencyId: "agency-lakeview",
  brandingAgencyId: "agency-lakeview",
  brandingIsPlatform: false,
};

test("shared-code dashboard admin: recipient falls back to the workspace primary contact", () => {
  const dest = resolveAgentReportDestination(SHARED_CODE_DESTINATION);
  assert.deepEqual(dest, { phone: "254711456789", source: "workspace", reason: "ok" });
});

test("the signed-in staff member's own phone beats the workspace contact", () => {
  const dest = resolveAgentReportDestination({
    ...SHARED_CODE_DESTINATION,
    staffPhone: "0711 000 111",
  });
  assert.deepEqual(dest, { phone: "254711000111", source: "staff", reason: "ok" });
});

test("the verified identity phone beats both staff and workspace numbers", () => {
  const dest = resolveAgentReportDestination({
    ...SHARED_CODE_DESTINATION,
    identityPhone: "+254 733 222 333",
    staffPhone: "0711 000 111",
  });
  assert.equal(dest.source, "identity");
  assert.equal(dest.phone, "254733222333");
});

test("no phone anywhere reports no_phone rather than inventing a destination", () => {
  const dest = resolveAgentReportDestination({
    ...SHARED_CODE_DESTINATION,
    workspacePhone: "",
  });
  assert.deepEqual(dest, { phone: "", source: "", reason: "no_phone" });
});

test("an unusable workspace number is treated as missing, not sent as-is", () => {
  const dest = resolveAgentReportDestination({
    ...SHARED_CODE_DESTINATION,
    workspacePhone: "12345",
  });
  assert.equal(dest.phone, "");
  assert.equal(dest.reason, "no_phone");
});

test("a workspace fallback from another agency's branding row is refused", () => {
  const dest = resolveAgentReportDestination({
    ...SHARED_CODE_DESTINATION,
    brandingAgencyId: "agency-other",
  });
  assert.equal(dest.phone, "");
  assert.equal(dest.reason, "branding_scope_mismatch");
});

test("a platform fallback is never used as a destination for an external agency (PR #97)", () => {
  // 0722712935 is the seeded Ambua Nest number from platform-contact.ts.
  const dest = resolveAgentReportDestination({
    ...SHARED_CODE_DESTINATION,
    workspacePhone: "0722712935",
  });
  assert.equal(dest.phone, "");
  assert.equal(dest.reason, "branding_scope_mismatch");
});

test("a missing agency id never matches a branding row", () => {
  const dest = resolveAgentReportDestination({
    ...SHARED_CODE_DESTINATION,
    agencyId: "",
    brandingAgencyId: "",
  });
  assert.equal(dest.reason, "branding_scope_mismatch");
});

test("a successful send is classified as delivered", () => {
  const verdict = classifyAgentReportDelivery(sendResult({ status: "sent", provider: "cloud" }));
  assert.equal(verdict.delivered, true);
  assert.equal(verdict.reason, "sent");
});

test("a manual/queued result is never reported as delivered", () => {
  const verdict = classifyAgentReportDelivery(
    sendResult({
      status: "queued",
      provider: "manual",
      error: "This agency has not connected its own WhatsApp Business number.",
    })
  );
  assert.equal(verdict.delivered, false);
  assert.equal(verdict.reason, "whatsapp_not_configured");
});

test("Meta 131047 is classified as the 24-hour window closing", () => {
  const verdict = classifyAgentReportDelivery(
    sendResult({
      status: "failed",
      provider: "cloud",
      errorCode: 131047,
      httpStatus: 400,
      error: "Re-engagement message",
    })
  );
  assert.equal(verdict.delivered, false);
  assert.equal(verdict.reason, "whatsapp_window_closed");
});

test("a generic Graph rejection keeps its HTTP status and reason", () => {
  const verdict = classifyAgentReportDelivery(
    sendResult({
      status: "failed",
      provider: "cloud",
      errorCode: 100,
      httpStatus: 400,
      error: "(#100) Invalid parameter",
    })
  );
  assert.equal(verdict.reason, "meta_rejected");
  assert.match(verdict.message, /Invalid parameter/);
});

test("the Graph error body never carries an access token into the message", () => {
  const leaked = safeProviderMessage(
    "Bearer EAAGm0PX4ZCpsBAOabcdefghijklmnop failed EAAGm0PX4ZCpsBAOzzzzzzzzzzzz"
  );
  assert.equal(leaked.includes("EAAG"), false);
  assert.match(leaked, /\[redacted\]/);
  assert.equal(safeProviderMessage("x".repeat(1000)).length, 300);
});

test("report bodies lose NUL/control characters but keep newlines and tabs", () => {
  const cleaned = sanitizeWhatsAppTextBody("Plot A\u0000\u0007\n\tRent\u007F\r\nTotal\n\n\n\n9");
  assert.equal(cleaned, "Plot A\n\tRent\nTotal\n\n9");
});

test("report bodies stay well under WhatsApp's 4096-character limit", () => {
  const huge = "Line of report text\n".repeat(400);
  const cleaned = sanitizeWhatsAppTextBody(huge);
  assert.ok(cleaned.length < WHATSAPP_TEXT_LIMIT, `got ${cleaned.length}`);
  assert.ok(cleaned.endsWith("…"));
  assert.equal(sanitizeWhatsAppTextBody(null), "");
});

test("the Graph text payload matches the v21+ shape exactly", () => {
  const payload = buildTextMessagePayload("254722712935", "Hello");
  assert.deepEqual(payload, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: "254722712935",
    type: "text",
    text: { preview_url: false, body: "Hello" },
  });
});

test("thinkingConfig is never sent to gemini-3.5-flash-lite", () => {
  assert.equal(thinkingConfigFor("gemini-3.5-flash-lite"), undefined);
  assert.equal(thinkingConfigFor("gemini-3.5-flash-lite-preview"), undefined);
  // Other Flash models keep thinking off explicitly.
  assert.deepEqual(thinkingConfigFor("gemini-flash-latest"), { thinkingBudget: 0 });
  assert.equal(thinkingConfigFor("gemini-2.5-pro"), undefined);
});

function sendResult(overrides: Partial<SendWhatsAppTextResult>): SendWhatsAppTextResult {
  return {
    status: "failed",
    waMessageId: "",
    logId: "log-1",
    error: "",
    errorCode: 0,
    provider: "cloud",
    waLinkTo: "",
    body: "",
    ...overrides,
  };
}
