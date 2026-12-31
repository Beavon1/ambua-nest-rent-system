"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  time: string;
};

const QUICK_REPLIES = [
  "Natafuta bedsitter iko na maji poa",
  "1BR around West Indies ama Langas?",
  "How much is the viewing fee?",
];

/**
 * Portal visitors are already authenticated by the token in their URL, so the
 * assistant can be handed that same token and skip the OTP step entirely.
 * The path is the only source: a token is never taken from user input.
 */
const PORTAL_TOKEN_RE = /^\/portal\/(?:tenant|landlord)\/([A-Za-z0-9_-]{24,200})/;

function portalTokenFromPath(pathname: string | null): string {
  return PORTAL_TOKEN_RE.exec(pathname ?? "")?.[1] ?? "";
}

function nowTime() {
  return new Date().toLocaleTimeString("en-KE", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

// Turns "/houses/123" inside assistant messages into clickable Next.js links
function renderMessageWithLinks(text: string) {
  const parts = text.split(/(\/houses\/[a-zA-Z0-9_-]+)/g);
  return parts.map((part, i) =>
    part.startsWith("/houses/") ? (
      <Link
        key={i}
        href={part}
        className="font-semibold text-emerald-700 underline hover:text-emerald-900"
      >
        View House →
      </Link>
    ) : (
      <span key={i}>{part}</span>
    )
  );
}

export function PortalAiAssistant() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "assistant",
      content:
        "Habari! 👋 Welcome to Ambua Nest. Unatafuta keja around Eldoret ama unahitaji usaidizi na portal? Niambie tu.",
      time: nowTime(),
    },
  ]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading, open]);

  // Never render the floating widget on printable / signing surfaces:
  // `/print/*` (A4 + 80mm thermal receipts, E-sign, tick sheet) and
  // `/sign/*` (public agreement / document / notice signing). A fixed overlay
  // there would (a) print into the receipt itself and (b) sit on top of the
  // signature pad. The early return is placed after every hook so the hook
  // order stays stable across renders.
  //
  // `!pathname.startsWith("/signup")` — `/signup` is a distinct public,
  // indexable trial-signup route that only shares the `/sign` string prefix
  // (the edge middleware notes the same collision). Without this exclusion the
  // chat button would vanish from the primary conversion page; it should only
  // hide on the signing documents themselves.
  if (
    pathname?.startsWith("/print") ||
    (pathname?.startsWith("/sign") && !pathname.startsWith("/signup"))
  ) {
    return null;
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || loading) return;

    const nextMessages: ChatMessage[] = [
      ...messages,
      { role: "user", content: trimmed, time: nowTime() },
    ];
    setMessages(nextMessages);
    setInput("");
    setLoading(true);

    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: nextMessages.map(({ role, content }) => ({ role, content })),
          pathname,
          portalToken: portalTokenFromPath(pathname),
        }),
      });
      const data = await res.json();

      setMessages([
        ...nextMessages,
        {
          role: "assistant",
          content:
            data.reply ||
            data.error ||
            "Sorry, network dipped a bit. You can also WhatsApp our desk directly on 0722712935.",
          time: nowTime(),
        },
      ]);
    } catch {
      setMessages([
        ...nextMessages,
        {
          role: "assistant",
          content:
            "Connection hiccup—please try again or WhatsApp our Eldoret desk on 0722712935.",
          time: nowTime(),
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed bottom-5 right-5 z-[9999] font-sans">
      {open ? (
        <div className="flex h-[500px] w-[350px] flex-col overflow-hidden rounded-2xl border border-slate-300 bg-[#EFEAE2] shadow-2xl sm:w-[380px]">
          {/* WhatsApp-style top bar */}
          <div className="flex items-center justify-between bg-[#075E54] px-3.5 py-2.5 text-white">
            <div className="flex items-center gap-2.5">
              <div className="relative flex h-9 w-9 items-center justify-center rounded-full bg-[#25D366] text-xs font-bold text-slate-950">
                AN
                <span className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-[#075E54] bg-[#25D366]" />
              </div>
              <div>
                <p className="text-sm font-semibold leading-tight">
                  Ambua Nest Desk
                </p>
                <p className="text-[11px] text-emerald-100">
                  {loading ? "typing..." : "Online · Replies instantly"}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <a
                href="https://wa.me/254722712935"
                target="_blank"
                rel="noreferrer"
                title="Continue on WhatsApp"
                className="rounded-md bg-[#128C7E] px-2 py-1 text-[11px] font-medium hover:bg-[#25D366] hover:text-slate-950"
              >
                WhatsApp
              </a>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md px-2 py-1 text-xs font-medium hover:bg-[#128C7E]"
              >
                ✕
              </button>
            </div>
          </div>

          {/* Chat messages feed */}
          <div className="flex-1 space-y-2.5 overflow-y-auto px-3 py-3 text-[13px] leading-snug">
            {messages.map((m, idx) => {
              const isUser = m.role === "user";
              return (
                <div
                  key={idx}
                  className={`flex ${isUser ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[82%] rounded-xl px-3 py-2 shadow-sm whitespace-pre-line ${
                      isUser
                        ? "rounded-tr-none bg-[#D9FDD3] text-slate-900"
                        : "rounded-tl-none bg-white text-slate-900"
                    }`}
                  >
                    <div>
                      {isUser
                        ? m.content
                        : renderMessageWithLinks(m.content)}
                    </div>
                    <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500">
                      <span>{m.time}</span>
                      {isUser && (
                        <span className="font-bold text-[#53BDEB]">✓✓</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {loading && (
              <div className="flex justify-start">
                <div className="rounded-xl rounded-tl-none bg-white px-3.5 py-2 text-xs text-slate-500 shadow-sm">
                  <span className="animate-pulse">● ● ●</span>
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* Quick starter chips */}
          {messages.length <= 2 && (
            <div className="flex flex-wrap gap-1.5 bg-[#EFEAE2] px-3 pb-2">
              {QUICK_REPLIES.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => sendMessage(q)}
                  className="rounded-full border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-medium text-[#075E54] shadow-xs hover:bg-emerald-50"
                >
                  {q}
                </button>
              ))}
            </div>
          )}

          {/* WhatsApp-style pill input bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage(input);
            }}
            className="flex items-center gap-2 bg-[#F0F2F5] px-2.5 py-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Type a message..."
              className="flex-1 rounded-full bg-white px-4 py-2 text-xs text-slate-900 shadow-xs focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[#00A884] text-sm font-bold text-white shadow-xs hover:bg-[#008F6F] disabled:opacity-40"
              aria-label="Send message"
            >
              ➤
            </button>
          </form>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex items-center gap-2.5 rounded-full bg-[#25D366] px-4 py-3 text-xs font-bold text-slate-950 shadow-lg transition hover:scale-105 hover:bg-[#20BD5A]"
        >
          <span className="h-2.5 w-2.5 rounded-full bg-[#075E54]" />
          <span>Chat with Ambua Nest</span>
        </button>
      )}
    </div>
  );
}
