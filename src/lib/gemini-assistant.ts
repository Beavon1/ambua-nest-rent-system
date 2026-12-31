import { GoogleGenAI } from "@google/genai";
import {
  executeFinancialTool,
  type FinancialIdentity,
  type FinancialToolName,
} from "./assistant-financial-tools";

const FINANCIAL_TOOL_NAMES = new Set<FinancialToolName>([
  "lookup_tenant_invoice",
  "send_tenant_receipt_whatsapp",
  "lookup_landlord_report",
  "send_landlord_report_whatsapp",
  "lookup_agent_portfolio_report",
  "send_agent_report_whatsapp",
]);

const periodProperty = {
  type: "STRING",
  description: "Optional billing month in YYYY-MM format. Defaults to the current month.",
};

/** Google GenAI Function Calling declarations. Identity is intentionally not an argument. */
export const financialFunctionDeclarations = [
  {
    name: "lookup_tenant_invoice",
    description: "Look up the verified tenant's own live invoice, rent/water balance, M-Pesa payments and receipt/portal links. Never use for another person.",
    parameters: { type: "OBJECT", properties: { billing_period: periodProperty } },
  },
  {
    name: "send_tenant_receipt_whatsapp",
    description: "Send the verified tenant's official latest receipt or current invoice to their registered WhatsApp number. Set document_type from what they requested.",
    parameters: {
      type: "OBJECT",
      properties: {
        billing_period: periodProperty,
        document_type: {
          type: "STRING",
          enum: ["invoice", "receipt"],
          description: "Whether the user asked for an invoice/account statement or an official payment receipt.",
        },
      },
      required: ["document_type"],
    },
  },
  {
    name: "lookup_landlord_report",
    description: "Look up the verified landlord's live report strictly for plots owned by that landlord.",
    parameters: { type: "OBJECT", properties: { billing_period: periodProperty } },
  },
  {
    name: "send_landlord_report_whatsapp",
    description: "Send the verified landlord's scoped monthly report to their registered WhatsApp number.",
    parameters: { type: "OBJECT", properties: { billing_period: periodProperty } },
  },
  {
    name: "lookup_agent_portfolio_report",
    description: "Look up the verified agency owner or authorized team member's workspace-scoped portfolio report, respecting field-agent plot restrictions.",
    parameters: { type: "OBJECT", properties: { billing_period: periodProperty } },
  },
  {
    name: "send_agent_report_whatsapp",
    description: "Send the verified agency owner/team member's workspace-scoped portfolio report to their registered WhatsApp number.",
    parameters: { type: "OBJECT", properties: { billing_period: periodProperty } },
  },
];

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

function identityInstruction(identity: FinancialIdentity): string {
  if (!identity.verified) {
    return `The caller is UNVERIFIED. Never disclose any tenant, landlord, agency, payment, invoice, receipt, arrears, commission or payout data and never call a financial tool. ${identity.error ?? "Ask them to verify through the secure OTP flow or sign in."}`;
  }
  return `Server-verified identity: role=${identity.role}, name=${identity.actorName}, source=${identity.source}, workspace=${identity.agencyId}. Financial tools are already hard-scoped to this identity. Never ask for or pass a different phone, tenant, landlord, plot, workspace or agency. Use only tools allowed for this exact role.`;
}

/** Runs a bounded function-calling loop; tool results, not model guesses, supply every figure. */
export async function runGeminiAssistant(input: {
  messages: ChatMessage[];
  identity: FinancialIdentity;
  systemInstruction: string;
  model?: string;
}): Promise<{ text: string; toolsUsed: string[] }> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("Assistant is not configured yet.");
  const ai = new GoogleGenAI({ apiKey });
  const model = input.model || process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
  const contents: Array<Record<string, unknown>> = input.messages.slice(-12).map((message) => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{ text: message.content }],
  }));
  const toolsUsed: string[] = [];

  for (let turn = 0; turn < 5; turn += 1) {
    const response = await ai.models.generateContent({
      model,
      contents: contents as never,
      config: {
        systemInstruction: `${input.systemInstruction}\n\nSECURITY CONTEXT (server authoritative):\n${identityInstruction(input.identity)}`,
        tools: [{ functionDeclarations: financialFunctionDeclarations }] as never,
        temperature: 0.25,
        maxOutputTokens: 900,
      },
    });
    const content = response.candidates?.[0]?.content;
    const calls = (content?.parts ?? []).flatMap((part) => part.functionCall ? [part.functionCall] : []);
    if (!calls.length) {
      return { text: response.text?.trim() || "Sawa, please try that again shortly.", toolsUsed };
    }

    if (content) contents.push(content as unknown as Record<string, unknown>);
    const responseParts: Array<Record<string, unknown>> = [];
    for (const call of calls) {
      const name = call.name as FinancialToolName;
      let result: unknown;
      if (!FINANCIAL_TOOL_NAMES.has(name)) {
        result = { error: "Unknown or unauthorized tool." };
      } else {
        try {
          result = await executeFinancialTool(name, (call.args ?? {}) as Record<string, unknown>, input.identity);
          toolsUsed.push(name);
        } catch (error) {
          result = { error: error instanceof Error ? error.message : "Tool failed securely." };
        }
      }
      responseParts.push({ functionResponse: { name: call.name, id: call.id, response: { result } } });
    }
    contents.push({ role: "user", parts: responseParts });
  }

  return { text: "Pole, I couldn't complete that safely right now. Please try again or contact your agency desk.", toolsUsed };
}
