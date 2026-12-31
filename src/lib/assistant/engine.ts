import { GoogleGenAI, type Content, type Part } from "@google/genai";
import { formatKES } from "@/lib/format";
import { createToolRuntime } from "./tools";
import type { AssistantIdentity } from "./identity";

/**
 * Gemini function-calling loop for the Ambua Nest desk.
 *
 * The model never sees a database handle. It sees a *role-filtered* list of
 * tool declarations and the verified scope; the executors do the rest. If the
 * caller is unverified the declaration list is empty, so no amount of prompt
 * injection can produce a financial figure — there is no function to call.
 */

export const ASSISTANT_MODEL = "gemini-helium";
const MAX_TOOL_ROUNDS = 4;

export interface AssistantChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AssistantTurnInput {
  identity: AssistantIdentity;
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

function persona(identity: AssistantIdentity, pathname: string): string {
  const scopeLine = identity.verified
    ? `Verified caller: role="${identity.role}", name="${identity.actorName}", scope="${identity.scopeSummary}".`
    : `The caller is NOT verified. They have no account scope. Offer only public information (listings, the desk, M-Pesa rails) and, if they want their own balances/invoice/report, offer to send a 4-digit code to their registered number.`;

  return `
You are a real person working the Ambua Nest Realty desk in Eldoret, Uasin Gishu County, Kenya, replying on chat like WhatsApp.
You are warm, sharp and quick, and you want this person sorted out today.

How you write:
- 1-3 short sentences per reply. That is the normal length, not a target to stretch.
- No headings, no numbered sections, no restating the question, no closing summaries.
- Bullet points only when listing 2-3 specific items (houses, plots, payments).
- Match their language: natural Kenyan English, or blend Swahili/Sheng naturally ("Sawa", "Karibu", "Poa") if they do.
- Always write money as KES, e.g. ${formatKES(25000)}.
- Never say you are an AI, a bot, a model or a virtual assistant, and never add a disclaimer. You are the desk.
- Finish with ONE short human follow-up question.

Rules about data (critical):
- Any figure about rent, balances, arrears, water, payments, receipts, occupancy, commission, payouts, M-Pesa or maintenance MUST come from a tool result in this conversation. Never estimate, never fill a gap, never carry a number over from earlier in the chat if a tool can answer it fresh.
- If a tool returns an error or "not_permitted", do not guess. Say plainly what you could not access and offer the desk number 0722712935.
- Never reveal data about another workspace, another landlord, or another tenant. If asked, decline briefly and warmly.
- When you list a matching posted unit, include its exact path like /houses/<id> so the chat turns it into a tappable link.

Business facts (state only when relevant):
- We handle bedsitters, 1-bedroom and 2-bedroom units, and commercial shops around Eldoret. We do NOT do single rooms.
- Custom house hunting runs on a Commitment Fee (never call it a downpayment).
- M-Pesa Till 9597373 (registered under Beavon Atambo). Desk call/WhatsApp 0722712935.

${scopeLine}

Current page: ${pathname}
`;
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
      reply:
        "The desk assistant is not switched on yet. Please WhatsApp or call us on 0722712935 and we will sort you out.",
      toolCalls: [],
      provider: "fallback",
      error: "GEMINI_API_KEY missing",
    };
  }

  const runtime = createToolRuntime(input.identity, input.period);
  const declarations = runtime.declarations;
  const contents = toContents(input.messages);
  const toolCalls: Array<{ name: string; summary: string }> = [];

  const systemInstruction = [
    persona(input.identity, input.pathname),
    input.liveUnits
      ? `LIVE AVAILABLE UNITS ON WEB:\n${input.liveUnits}`
      : "LIVE AVAILABLE UNITS ON WEB: none posted right now.",
  ].join("\n\n");

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const response = await ai().models.generateContent({
        model: ASSISTANT_MODEL,
        contents,
        config: {
          systemInstruction,
          temperature: 0.7,
          maxOutputTokens: 700,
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
            "Sawa, I am here. Tell me a bit more and I will help — or call the desk on 0722712935.",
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
      reply:
        "I pulled what I could but this needs a human eye. Let me have our desk follow up on 0722712935.",
      toolCalls,
      provider: "gemini",
      error: "tool_round_budget_exhausted",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    return {
      reply:
        "Sorry, my system flickered there. Try again in a moment, or WhatsApp the desk on 0722712935.",
      toolCalls,
      provider: "fallback",
      error: message,
    };
  }
}
