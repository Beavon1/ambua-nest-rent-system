import { GoogleGenAI, type Content, type Part } from "@google/genai";
import { createToolRuntime } from "./tools";
import type { AssistantIdentity } from "./identity";
import { deskContactPhrase, type AssistantBranding } from "./branding";
import { buildSystemInstruction } from "./prompt";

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

function toContents(messages: AssistantChatMessage[]): Content[] {
  return messages.slice(-12).map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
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

  const runtime = createToolRuntime(input.identity, input.period, input.branding);
  const declarations = runtime.declarations;
  const contents = toContents(input.messages);
  const toolCalls: Array<{ name: string; summary: string }> = [];

  const systemInstruction = buildSystemInstruction({
    branding: input.branding,
    identity: input.identity,
    pathname: input.pathname,
    liveUnits: input.liveUnits,
  });

  try {
    // One deadline covers every tool round, so a multi-round tool flow cannot
    // stretch the turn past the ceiling either.
    const deadline = Date.now() + ASSISTANT_TIMEOUT_MS;

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const response = await ai().models.generateContent({
        model: ASSISTANT_MODEL,
        contents,
        config: {
          systemInstruction,
          temperature: 0.7,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          // Thinking off: the desk needs a fast reply, not a chain of thought.
          thinkingConfig: { thinkingBudget: 0 },
          // Client-side abort for a stalled upstream call. The SDK cancels the
          // HTTP request; the catch below turns it into a clean fallback.
          abortSignal: AbortSignal.timeout(
            Math.max(500, deadline - Date.now())
          ),
          // Omit the key entirely when empty: passing `tools: []` is accepted
          // but some SDK versions send an empty declaration array that the
          // model rejects.
          ...(declarations.length > 0
            ? { tools: [{ functionDeclarations: declarations }] }
            : {}),
        },
      });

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
