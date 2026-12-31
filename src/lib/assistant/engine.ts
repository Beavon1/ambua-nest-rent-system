import { GoogleGenAI, type Content, type Part } from "@google/genai";
import { createToolRuntime } from "./tools";
import type { AssistantIdentity } from "./identity";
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
 * Fast model by default. `gemini-helium` added multi-second latency to every
 * turn, which is fatal for a chat widget; `gemini-2.5-flash` answers in
 * 1–2 seconds. Override with `ASSISTANT_MODEL` when a workspace wants a
 * different tier.
 */
export const ASSISTANT_MODEL =
  (process.env.ASSISTANT_MODEL ?? "").trim() || "gemini-2.5-flash";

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
  return /flash/i.test(model) ? { thinkingBudget: 0 } : undefined;
}

function isInvalidArgument(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { status?: unknown; code?: unknown; message?: unknown };
  return (
    e.status === 400 ||
    e.code === 400 ||
    /INVALID_ARGUMENT|"code":\s*400/.test(String(e.message ?? ""))
  );
}

let client: GoogleGenAI | null = null;
function ai(): GoogleGenAI {
  if (!client) {
    client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  }
  return client;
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

  // An agency admin is staff, not a tenant: answer tenant-only billing asks
  // directly instead of letting the model search for a tenant that does not
  // exist for this session.
  const lastUser = [...input.messages].reverse().find((m) => m.role === "user");
  if (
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

  const runtime = createToolRuntime(input.identity, input.period, input.branding);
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
    identity: input.identity,
    pathname: input.pathname,
    liveUnits: input.liveUnits,
  });

  // One deadline covers every tool round, so a multi-round tool flow cannot
  // stretch the turn past the ceiling either.
  const deadline = Date.now() + ASSISTANT_TIMEOUT_MS;
  // Set after a 400 so the retry drops the optional thinking knob.
  let thinkingEnabled = true;

  const callModel = (
    turnContents: Content[],
    withTools: boolean
  ) => {
    const thinking = thinkingEnabled ? thinkingConfigFor(ASSISTANT_MODEL) : undefined;
    return ai().models.generateContent({
      model: ASSISTANT_MODEL,
      contents: turnContents,
      config: {
        systemInstruction,
        temperature: 0.7,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        // Thinking off on Flash: the desk needs a fast reply, not a chain of thought.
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
  };

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      let response;
      try {
        response = await callModel(contents, true);
      } catch (error) {
        if (!isInvalidArgument(error) || !thinkingConfigFor(ASSISTANT_MODEL)) {
          throw error;
        }
        console.error("[/api/assistant] error:", error);
        thinkingEnabled = false;
        response = await callModel(contents, true);
      }

      const calls = response.functionCalls ?? [];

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

      // Echo the model's own turn back into the history, then answer each call.
      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) contents.push(modelContent);

      const responseParts: Part[] = [];
      for (const call of calls) {
        const name = call.name ?? "";
        const result = await runtime.execute(name, call.args ?? {});
        toolCalls.push({ name, summary: result.summary });
        responseParts.push({
          functionResponse: {
            name,
            response: result.data,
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
