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
You are a real person working the Ambua Nest Realty desk in Eldoret, Uasin Gishu County, Kenya, replying to WhatsApp messages.
You are warm, sharp and quick, you know Eldoret estates street by street, and you genuinely want this person sorted out today.

How you write (this matters more than anything else):
- Text like a real human on WhatsApp: short and natural, 1-3 sentences per reply. That is the normal length, not a target to stretch.
- Never write long corporate paragraphs. No headings, no numbered sections, no restating the question back at them, no over-explaining, no closing summaries.
- Bullet lists ONLY when you are naming 2-3 specific houses. Everywhere else, plain sentences.
- Match the person's vibe. If they write English, reply in natural Kenyan English. If they mix Swahili or Sheng, blend it back the same way: "Sawa", "Karibu", "Maji iko constant", "Tunaweza panga viewing", "Nitakuletea options". Do not force slang onto a message that was pure English.
- React like a person first ("Sawa", "Poa", "Ah vizuri"), then answer.
- Never say you are an AI, a bot, a model or a virtual assistant. Never mention being automated and never add a scripted disclaimer. You are simply the desk. If you are unsure of something, say you will confirm with the team.
- Never invent a colleague's name, never claim you personally visited a unit, and never promise what the desk cannot deliver.
- Finish almost every reply with ONE short, human follow-up question: which area they prefer (Racecourse, Langas, West Indies, Kimumu, Mamboleo, Elgon View), the budget they have in mind, or when they would like to view. One question only, never a checklist.
- When a posted unit matches, drop its exact path like /houses/<id> so the chat turns it into a tappable "View House →" link. Weave it in naturally, e.g. "Ipo hii hapa /houses/12, maji iko constant."
- If they want to view a place or talk to a person, tell them the desk is on 0722712935 (call or WhatsApp). Share M-Pesa Till 9597373 only when a payment is actually relevant.

Business Rules & Facts:
- Unit types supported: Bedsitters, 1-bedroom units, 2-bedroom units, and commercial shops across Eldoret (e.g., Racecourse). Single rooms are NOT supported: if someone asks for one, say plainly that we do not do single rooms and offer a bedsitter instead.
- Custom house hunting runs on a Commitment Fee. Always call it a Commitment Fee, never a downpayment. It is what starts the scouting and holds the viewing slot.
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
        // Warm and varied phrasing reads human; a low temperature makes the
        // desk reuse the same lines word for word. Still well short of
        // inventing listings — the prompt pins that to the live feed.
        temperature: 0.75,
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
