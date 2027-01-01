import {
  GoogleGenAI,
  type Content,
  type FunctionCall,
  type Part,
} from "@google/genai";
import { createToolRuntime } from "./tools";
import type { AssistantIdentity } from "./identity";
import type { PublicListingContext } from "./public-context";
import { deskContactPhrase, type AssistantBranding } from "./branding";
import { buildSystemInstruction } from "./prompt";
import {
  adminTenantActionReply,
  isTenantSelfServiceRequest,
} from "./intent";

/**
 * Gemini function-calling loop for the Ambua Nest desk.
 *
 * The model never sees a database handle. It sees a *role-filtered* list of
 * tool declarations and the verified scope; the executors do the rest. If the
 * caller is unverified the declaration list is empty, so no amount of prompt
 * injection can produce a financial figure — there is no function to call.
 */

/**
 * Fast model by default.
 *
 * `gemini-2.5-flash` was retired for new API keys, which is why the desk fell
 * back to "Sorry, something went wrong on my side": every call returned
 * `404 NOT_FOUND — This model models/gemini-2.5-flash is no longer available to
 * new users. Please update your code to use models/gemini-3.5-flash-lite`.
 * The desk now runs on `gemini-3.5-flash-lite`, overridable per deployment with
 * `GEMINI_MODEL` (the older `ASSISTANT_MODEL` name is still honoured).
 */
export const DEFAULT_ASSISTANT_MODEL = "gemini-3.5-flash-lite";

/**
 * Replacements tried, in order, when the configured model answers 404
 * NOT_FOUND (retired / renamed / not enabled for this key). The first entry is
 * the same fast model the desk wants; the second is Google's rolling alias so a
 * future retirement cannot take the widget down again.
 */
export const ASSISTANT_MODEL_FALLBACKS = [
  "gemini-3.5-flash-lite",
  "gemini-flash-latest",
] as const;

export const ASSISTANT_MODEL =
  (process.env.GEMINI_MODEL ?? "").trim() ||
  (process.env.ASSISTANT_MODEL ?? "").trim() ||
  DEFAULT_ASSISTANT_MODEL;

/**
 * Upstream capability memory, per process.
 *
 *   * `retiredModels` — models the API has already 404'd, so later turns go
 *     straight to the working replacement instead of paying for the failed hop.
 *   * `thinkingUnsupported` — models that rejected `thinkingConfig` with a 400,
 *     so the optional knob is not sent to them again.
 */
const retiredModels = new Set<string>();
const thinkingUnsupported = new Set<string>();

/** The model to try first right now (skips any model already 404'd). */
export function resolveAssistantModel(): string {
  if (!retiredModels.has(ASSISTANT_MODEL)) return ASSISTANT_MODEL;
  return (
    ASSISTANT_MODEL_FALLBACKS.find((model) => !retiredModels.has(model)) ??
    ASSISTANT_MODEL_FALLBACKS[0]
  );
}

/** Next untried replacement after a 404, or null when every one is exhausted. */
function nextModelAfter404(model: string): string | null {
  for (const candidate of ASSISTANT_MODEL_FALLBACKS) {
    if (candidate === model || retiredModels.has(candidate)) continue;
    return candidate;
  }
  return null;
}

/** Test hook: forget capability probes so a suite can re-exercise both paths. */
export function resetAssistantModelState(): void {
  retiredModels.clear();
  thinkingUnsupported.clear();
}

/**
 * Whole-turn ceiling for Gemini calls. A stalled upstream request must never
 * leave the widget on "typing…" indefinitely.
 */
export const ASSISTANT_TIMEOUT_MS = 15_000;

const MAX_OUTPUT_TOKENS = 450;
const MAX_TOOL_ROUNDS = 4;

export interface AssistantChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AssistantTurnInput {
  identity: AssistantIdentity;
  /**
   * Branding of the workspace this turn belongs to. Resolved server-side from
   * the verified `agencyId`; another agency's turn never sees Ambua Nest
   * Realty's name, rates or payment rails.
   */
  branding: AssistantBranding;
  messages: AssistantChatMessage[];
  pathname: string;
  period: string;
  /** Live public listings, already formatted; "" when none. */
  liveUnits: string;
  /** True on the public `/houses` feed: house-hunter tools only. */
  publicFeed?: boolean;
  /** Sanitized snapshot of the card currently on screen. */
  listingContext?: PublicListingContext | null;
}

export interface AssistantTurnResult {
  reply: string;
  toolCalls: Array<{ name: string; summary: string }>;
  provider: "gemini" | "fallback";
  error?: string;
}

/**
 * Gemini rejects a request whose `contents` contain an empty text part, a
 * model turn before the first user turn, or two identical roles in a row
 * (HTTP 400 INVALID_ARGUMENT). The widget can send any of those, so the
 * history is normalised here before it reaches the SDK.
 */
function toContents(messages: AssistantChatMessage[]): Content[] {
  const out: Content[] = [];
  for (const m of messages.slice(-12)) {
    const text = (m.content ?? "").trim();
    if (!text) continue;
    const role: "user" | "model" = m.role === "assistant" ? "model" : "user";
    const last = out[out.length - 1];
    if (last && last.role === role) {
      const prev = last.parts?.[0]?.text ?? "";
      last.parts = [{ text: `${prev}\n\n${text}` }];
      continue;
    }
    out.push({ role, parts: [{ text }] });
  }
  while (out.length > 0 && out[0].role !== "user") out.shift();
  return out;
}

/**
 * `thinkingBudget: 0` (thinking off) is only valid on Flash-tier models.
 * Pro models reject it with a 400, so it is sent only where it is supported.
 */
export function thinkingConfigFor(
  model: string
): { thinkingBudget: number } | undefined {
  // Known to reject `thinkingConfig` with a 400. Sending it first only adds a
  // wasted round-trip (~1–2s) to every turn, so it is never sent for these.
  if (THINKING_CONFIG_REJECTED_PREFIXES.some((prefix) => model.startsWith(prefix))) {
    return undefined;
  }
  return /flash/i.test(model) ? { thinkingBudget: 0 } : undefined;
}

/** Model-id prefixes that must never receive `thinkingConfig`. */
export const THINKING_CONFIG_REJECTED_PREFIXES: readonly string[] = [
  "gemini-3.5-flash-lite",
];

/**
 * HTTP-ish status of an SDK/API error. `ApiError` puts it on `status`; wrapped
 * or proxied errors often only carry it inside the JSON body in `message`, e.g.
 * `Error [ApiError]: {"error":{"code":404,"message":"...","status":"NOT_FOUND"}}`.
 */
function errorStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const e = error as {
    status?: unknown;
    code?: unknown;
    error?: { code?: unknown; status?: unknown };
    message?: unknown;
  };
  for (const candidate of [
    e.status,
    e.code,
    e.error?.code,
    e.error?.status,
  ]) {
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      return candidate;
    }
  }
  const message = String(e.message ?? "");
  const match = message.match(/"?code"?\s*[:=]\s*(\d{3})/);
  return match ? Number(match[1]) : null;
}

function isInvalidArgument(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { status?: unknown; code?: unknown; message?: unknown };
  return (
    e.status === 400 ||
    e.code === 400 ||
    errorStatus(error) === 400 ||
    /INVALID_ARGUMENT|"code":\s*400/.test(String(e.message ?? ""))
  );
}

/**
 * `404 NOT_FOUND` means the *model name* is not usable for this API key —
 * retired ("no longer available to new users"), renamed, or not enabled. The
 * only sensible repair is to retry with a supported model.
 */
function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const status = errorStatus(error);
  // A definitive non-404 status wins: a model that answered 400 is not retired.
  if (status !== null) return status === 404;
  return /NOT_FOUND|no longer available|is not found|does not exist/i.test(
    String((error as { message?: unknown }).message ?? "")
  );
}

let client: GoogleGenAI | null = null;
function ai(): GoogleGenAI {
  if (!client) {
    client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  }
  return client;
}

/**
 * Test seam. `scripts/test-assistant-tools.ts` swaps in a stub client to
 * exercise the 404 / 400 recovery paths and the round-2 tool history without a
 * network call. Application code never calls this: pass `null` to fall back to
 * the real SDK client.
 */
export function setAssistantModelClientForTests(
  next: GoogleGenAI | null
): void {
  client = next;
}

export function isAssistantModelConfigured(): boolean {
  return Boolean((process.env.GEMINI_API_KEY ?? "").trim());
}

/**
 * Runs one conversational turn, executing any tools the model asks for.
 * Throws only on programmer error; upstream failures degrade to a fallback
 * reply so the widget never goes silent.
 */
export async function runAssistantTurn(
  input: AssistantTurnInput
): Promise<AssistantTurnResult> {
  if (!isAssistantModelConfigured()) {
    return {
      reply: `The desk assistant is not switched on yet. Please ${deskContactPhrase(input.branding)} and we will help you.`,
      toolCalls: [],
      provider: "fallback",
      error: "GEMINI_API_KEY missing",
    };
  }

  const publicFeed = Boolean(input.publicFeed);

  // An agency admin is staff, not a tenant: answer tenant-only billing asks
  // directly instead of letting the model search for a tenant that does not
  // exist for this session. Never on the public listings feed.
  const lastUser = [...input.messages].reverse().find((m) => m.role === "user");
  if (
    !publicFeed &&
    input.identity.verified &&
    input.identity.role === "admin" &&
    lastUser &&
    isTenantSelfServiceRequest(lastUser.content)
  ) {
    return {
      reply: adminTenantActionReply(input.identity, input.branding),
      toolCalls: [],
      provider: "fallback",
    };
  }

  const runtime = createToolRuntime(input.identity, input.period, input.branding, {
    surface: publicFeed ? "public_feed" : "portal",
    listingContext: input.listingContext ?? null,
  });
  const declarations = runtime.declarations;
  const contents = toContents(input.messages);
  const toolCalls: Array<{ name: string; summary: string }> = [];
  if (contents.length === 0) {
    return {
      reply: "I am here. Please tell me a little more so I can help you.",
      toolCalls,
      provider: "gemini",
    };
  }

  const systemInstruction = buildSystemInstruction({
    branding: input.branding,
    // On the public feed the model must see the house-hunter scope, never a
    // verified landlord/tenant/admin identity from a session cookie.
    identity: publicFeed
      ? {
          ...input.identity,
          verified: false,
          role: "guest",
          actorName: "Public House Hunter",
          scopeSummary: "Public listings feed — house-hunter tools only",
        }
      : input.identity,
    pathname: input.pathname,
    liveUnits: input.liveUnits,
    publicFeed,
    listingContext: input.listingContext ?? null,
  });

  // One deadline covers every tool round, so a multi-round tool flow cannot
  // stretch the turn past the ceiling either.
  const deadline = Date.now() + ASSISTANT_TIMEOUT_MS;

  const generateOnce = (
    turnContents: Content[],
    model: string,
    withTools: boolean,
    thinking: { thinkingBudget: number } | undefined
  ) =>
    ai().models.generateContent({
      model,
      contents: turnContents,
      config: {
        systemInstruction,
        temperature: 0.7,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        // Thinking off on Flash: the desk needs a fast reply, not a chain of thought.
        // Only sent where it is supported (see `thinkingConfigFor`), and dropped
        // automatically if the model rejects it.
        ...(thinking ? { thinkingConfig: thinking } : {}),
        // Client-side abort for a stalled upstream call. The SDK cancels the
        // HTTP request; the catch below turns it into a clean fallback.
        abortSignal: AbortSignal.timeout(
          Math.max(500, deadline - Date.now())
        ),
        // Omit the key entirely when empty: passing `tools: []` is accepted
        // but some SDK versions send an empty declaration array that the
        // model rejects.
        ...(withTools && declarations.length > 0
          ? { tools: [{ functionDeclarations: declarations }] }
          : {}),
      },
    });

  /**
   * Calls the model and repairs the two *recoverable* upstream refusals — the
   * only ones where retrying can succeed:
   *
   *   1. `404 NOT_FOUND` — the configured model name is not usable for this
   *      API key (retired, renamed, or not enabled). Retry once with the next
   *      supported model and remember the switch, so this turn answers instead
   *      of degrading to "something went wrong on my side", and later turns go
   *      straight to the working model.
   *   2. `400 INVALID_ARGUMENT` on a request that carried `thinkingConfig` —
   *      retry the identical request without the optional thinking knob.
   *
   * Anything else is rethrown to the turn-level catch, which returns the
   * user-facing fallback.
   */
  const callModel = async (turnContents: Content[], withTools: boolean) => {
    let model = resolveAssistantModel();
    let thinking = thinkingUnsupported.has(model)
      ? undefined
      : thinkingConfigFor(model);
    let lastError: unknown = null;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await generateOnce(turnContents, model, withTools, thinking);
      } catch (error) {
        lastError = error;

        const fallbackModel = isNotFound(error) ? nextModelAfter404(model) : null;
        if (fallbackModel) {
          console.error("[/api/assistant] error:", error);
          console.error(
            `[/api/assistant] model ${model} is not available for this key; retrying with ${fallbackModel}`
          );
          retiredModels.add(model);
          model = fallbackModel;
          thinking = thinkingUnsupported.has(model)
            ? undefined
            : thinkingConfigFor(model);
          continue;
        }

        if (thinking && isInvalidArgument(error)) {
          console.error("[/api/assistant] error:", error);
          console.error(
            `[/api/assistant] model ${model} rejected thinkingConfig; retrying without it`
          );
          thinkingUnsupported.add(model);
          thinking = undefined;
          continue;
        }

        throw error;
      }
    }

    throw lastError ?? new Error("assistant model unavailable");
  };

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const response = await callModel(contents, true);

      /**
       * Round-2 compatibility: the function calls are read straight out of
       * `candidate.content.parts`, so the model turn we echo back is the one
       * Gemini produced — including any `thought` / `thoughtSignature` parts.
       * Rebuilding a "clean" turn from `response.functionCalls` (name + args
       * only) drops those signatures, and `gemini-3.5-flash-lite` then rejects
       * the following `functionResponse` with a 400, which is what broke
       * `lookup_agent_portfolio_report` / `lookup_tenant_invoice`.
       */
      const candidateContent = response.candidates?.[0]?.content;
      const candidateParts = candidateContent?.parts ?? [];
      const calls: FunctionCall[] =
        candidateParts.filter((part) => Boolean(part.functionCall)).length > 0
          ? candidateParts
              .map((part) => part.functionCall)
              .filter((call): call is FunctionCall => Boolean(call))
          : response.functionCalls ?? [];

      if (calls.length === 0) {
        const text = response.text?.trim();
        return {
          reply:
            text ||
            "I am here. Please tell me a little more so I can help you.",
          toolCalls,
          provider: "gemini",
        };
      }

      // Echo the model's own turn back verbatim, then answer each call. If the
      // SDK gave us calls but no raw content, synthesise the model turn from
      // the calls: a `functionResponse` with no preceding model turn is a 400.
      if (candidateContent && candidateParts.length > 0) {
        contents.push(candidateContent);
      } else {
        contents.push({
          role: "model",
          parts: calls.map((call) => ({ functionCall: call })),
        });
      }

      const responseParts: Part[] = [];
      for (const call of calls) {
        const name = call.name ?? "";
        const result = await runtime.execute(name, call.args ?? {});
        toolCalls.push({ name, summary: result.summary });
        responseParts.push({
          functionResponse: {
            name,
            response: result.data,
            // Echo the call id when the model supplied one, so the pairing of
            // call → response stays unambiguous across multi-tool rounds.
            ...(call.id ? { id: call.id } : {}),
          },
        });
      }
      contents.push({ role: "user", parts: responseParts });
    }

    // Tool budget exhausted: return an honest answer instead of looping.
    return {
      reply: `I have pulled what I could, but this needs a closer look from our team. Please ${deskContactPhrase(input.branding)}.`,
      toolCalls,
      provider: "gemini",
      error: "tool_round_budget_exhausted",
    };
  } catch (error) {
    console.error("[/api/assistant] error:", error);
    const message = error instanceof Error ? error.message : "unknown error";
    const timedOut =
      error instanceof Error &&
      (error.name === "AbortError" ||
        error.name === "TimeoutError" ||
        /abort|timed?\s*out|timeout/i.test(error.message));

    return {
      reply: timedOut
        ? `The desk is taking longer than usual. Please try again in a few seconds, or ${deskContactPhrase(input.branding)}.`
        : `Sorry, something went wrong on my side. Please try again in a moment, or ${deskContactPhrase(input.branding)}.`,
      toolCalls,
      provider: "fallback",
      error: message,
    };
  }
}
