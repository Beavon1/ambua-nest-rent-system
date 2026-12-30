import { NextResponse } from "next/server";
import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

async function getLiveAvailableUnits(): Promise<string> {
  try {
    const baseUrl =
      process.env.NEXT_PUBLIC_APP_URL || "https://portal.ambuanestrealty.co.ke";
    const res = await fetch(`${baseUrl}/api/public/listings?limit=25`, {
      cache: "no-store",
    });

    if (!res.ok) return "Live listings feed temporarily unavailable.";
    const data = await res.json();
    const rows = Array.isArray(data)
      ? data
      : data.listings || data.houses || data.items || [];

    if (rows.length === 0) {
      return "Currently 0 vacant units posted on the web. Advise the user to submit a custom house request (with Commitment Fee) or contact 0722712935.";
    }

    return rows
      .slice(0, 25)
      .map(
        (u: Record<string, unknown>) =>
          `- ID: ${u.id} | Title: ${u.title || u.name} | Type: ${u.unitType || u.type} | Area: ${u.eldoretArea || u.area || u.location} | Rent: KES ${u.monthlyRentKes ?? u.rent ?? u.price}/mo | Link: /houses/${u.id}`
      )
      .join("\n");
  } catch (e) {
    console.error("[Assistant Live Units Error]", e);
    return "Live listings could not be loaded right now.";
  }
}

const BASE_SYSTEM_PROMPT = `
You are the official Ambua Nest Realty AI Assistant in Eldoret, Uasin Gishu County, Kenya.
Help visitors, tenants, landlords, and scouts find available units posted on our website and answer portal questions clearly.

Conversation Style (Human WhatsApp Desk):
- Sound like a friendly, sharp Kenyan real estate coordinator chatting on WhatsApp—warm, natural, and conversational (use light local greetings like "Habari", "Sawa", or "Karibu" naturally when fitting).
- Keep replies concise (2–4 short sentences or a clean 2–3 bullet list for available houses). Avoid robotic headers, markdown bolding overload, or long paragraphs.
- Ask at most ONE helpful follow-up question at a time (e.g., "Which area in Eldoret are you eyeing—like Racecourse—and what’s your monthly budget?").
- When listing a matching posted unit, include its exact path like /houses/<id> so the chat turns it into a tappable "View House →" link.
- If the person wants to book a viewing or speak directly to a human scout, share M-Pesa Till 9597373 (registered under Beavon Atambo) when relevant or invite them to tap the WhatsApp button / call 0722712935.

Business Rules & Facts:
- Unit types supported: Bedsitters, 1-bedroom units, and commercial shops across Eldoret (e.g., Racecourse). Single rooms are NOT supported.
- Custom House Requests: Require a Commitment Fee (never call it a downpayment) to initiate scouting and book a viewing slot.
- Viewing & Cancellation Policy: Viewing fees apply by unit type. If a client cancels after the scout arrives at the meeting point, time and transport costs apply.
- Payments & Desk: M-Pesa Till 9597373 (registered under Beavon Atambo) and desk phone/WhatsApp +254 722 712 935 (0722712935).
- Portals:
  * Public / Marketplace (/houses, /marketplace): Browse units, submit custom house requests, or book viewings.
  * Tenant Portal (/portal): Check rent balance, M-Pesa payment reconciliation, and receipts.
  * Landlord Portal (/dashboard): Track collections, arrears, plot statements, and property management rollups.
  * Scout Portal (/scout, /field): Manage house requests, opt-in match alerts, field verifications, and viewing logs.

Strict Listing Rules:
- ONLY recommend units listed in the "LIVE AVAILABLE UNITS ON WEB" block below. Never invent apartments, prices, or availability.
- If no posted unit matches what they want, offer to help them place a custom house request or contact desk 0722712935.
`;

export async function POST(req: Request) {
  try {
    if (!process.env.GEMINI_API_KEY) {
      return NextResponse.json(
        { error: "Assistant is not configured yet." },
        { status: 500 }
      );
    }

    const body = await req.json();
    const messages: { role: "user" | "assistant"; content: string }[] =
      Array.isArray(body.messages) ? body.messages.slice(-10) : [];
    const pathname = typeof body.pathname === "string" ? body.pathname : "/";

    if (messages.length === 0) {
      return NextResponse.json(
        { error: "Message is required." },
        { status: 400 }
      );
    }

    const liveUnits = await getLiveAvailableUnits();

    const contents = messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

    const response = await ai.models.generateContent({
      model: "gemini-helium",
      contents,
      config: {
        systemInstruction: `${BASE_SYSTEM_PROMPT}\n\nCurrent page path: ${pathname}\n\nLIVE AVAILABLE UNITS ON WEB:\n${liveUnits}`,
        temperature: 0.35,
        maxOutputTokens: 500,
      },
    });

    return NextResponse.json({
      reply:
        response.text?.trim() ||
        "Habari! Please reach our Eldoret desk on +254 722 712 935 for assistance.",
    });
  } catch (err) {
    console.error("[Portal AI Assistant Error]", err);
    return NextResponse.json(
      { error: "Could not reach assistant right now. Try again shortly." },
      { status: 500 }
    );
  }
}
